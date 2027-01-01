using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;
using Microsoft.AspNetCore.Mvc;
using MusicParty.MusicApi;
using MusicParty.MusicApi.NeteaseCloudMusic;
using MusicParty.Hub;

namespace MusicParty.Controllers;

[ApiController]
[Route("[controller]")]
public partial class ApiController : ControllerBase
{
    private readonly IEnumerable<IMusicApi> _musicApis;
    private readonly UserManager _userManager;
    private readonly ILogger<ApiController> _logger;
    private readonly RoomTimeline _timeline;
    private readonly MusicBroadcaster _broadcaster;
    private readonly IHubContext<MusicHub> _hub;
    private readonly IConfiguration _configuration;

    public ApiController(IEnumerable<IMusicApi> musicApis, UserManager userManager, ILogger<ApiController> logger,
        RoomTimeline timeline, MusicBroadcaster broadcaster, IHubContext<MusicHub> hub, IConfiguration configuration)
    {
        _musicApis = musicApis;
        _userManager = userManager;
        _logger = logger;
        _timeline = timeline;
        _broadcaster = broadcaster;
        _hub = hub;
        _configuration = configuration;
    }

    [HttpGet, Route("MusicServices")]
    public IActionResult MusicServices() => Ok(_musicApis.Select(a => a.ServiceName).ToList());

    [Authorize, HttpGet("reports/{period}")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public IActionResult Report(string period, [FromServices] ListeningReports reports) =>
        System.Text.RegularExpressions.Regex.IsMatch(period, @"^[0-9]{4}(-(0[1-9]|1[0-2]))?$")
            ? Ok(reports.Read(User.Identity!.Name!,period,_userManager.ListeningIds(User.Identity!.Name!))) : BadRequest();

    [Authorize, HttpGet("visuals/{playbackId}/{kind}")]
    [ResponseCache(NoStore=true,Location=ResponseCacheLocation.None)]
    public async Task<IActionResult> Visuals(string playbackId,string kind,[FromServices] TrackVisuals visuals)
    {
        var track=_broadcaster.NowPlaying?.music;
        if(track==null || track.PlaybackId!=playbackId || kind is not ("cover" or "audio")) return NotFound();
        if(track.ServiceName == "NeteaseCloudMusic" && !ValidNeteaseId(track.Id)) return NotFound();
        if(track.ServiceName == LocalTracks.Name && !Guid.TryParseExact(track.Id, "N", out _)) return NotFound();
        if(track.ServiceName is not ("NeteaseCloudMusic" or LocalTracks.Name)) return NotFound();
        return Ok(await visuals.Get(track,kind,_musicApis.OfType<NeteaseCloudMusicApi>().FirstOrDefault()));
    }

    [Authorize, HttpGet("autoplay")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public IActionResult AutoPlay() => Ok(new { enabled = _broadcaster.Autoplay, radio = _broadcaster.Radio, fade=_broadcaster.CrossfadeSeconds });

    [Authorize, HttpPost("autoplay")]
    public IActionResult AutoPlay([FromBody] bool enabled, [FromQuery] bool? radio=null, [FromQuery] int? fade=null)
    {
        if (!IsDownloadOwner()) return Forbid();
        if (fade is <0 or >8) return BadRequest();
        if (fade.HasValue) _broadcaster.CrossfadeSeconds=fade.Value;
        if(radio.HasValue) _broadcaster.Radio=radio.Value;
        _broadcaster.Autoplay = enabled;
        return Ok(new { enabled, radio=_broadcaster.Radio, fade=_broadcaster.CrossfadeSeconds });
    }

    private async Task NotifyPermissions(string userId)
    {
        var connections = MusicHub.Connections(userId);
        if (connections.Length == 0) return;
        try { await _hub.Clients.Clients(connections).SendAsync("RoomOwnerChanged", _userManager.IsRoomOwner(userId)); }
        catch (Exception) { _logger.LogWarning("Room permission notification failed"); }
    }

    private bool IsDownloadOwner() => _userManager.IsRoomOwner(User.Identity?.Name);

    [Authorize, HttpGet("NeteaseCloudMusic/downloads")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public IActionResult DownloadHistory([FromServices] DownloadLibrary library) => IsDownloadOwner() ? Ok(library.Read()) : Forbid();

    [Authorize, HttpGet("NeteaseCloudMusic/jobs")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public IActionResult Jobs([FromServices] DownloadJobs jobs) =>
        IsDownloadOwner() ? Ok(jobs.Read(User.Identity!.Name!)) : Forbid();

    [Authorize, HttpPost("NeteaseCloudMusic/download")]
    public IActionResult DownloadNeteaseSongs([FromServices] DownloadJobs jobs, [FromBody] string[] ids)
    {
        if (!IsDownloadOwner()) return Forbid();
        if (ids.Length is < 1 or > 2000 || ids.Any(id => string.IsNullOrEmpty(id) || !ValidNeteaseId(id)))
            return BadRequest(new {message="请选择 1–2000 首有效歌曲。"});
        var count = jobs.Enqueue(User.Identity!.Name!, ids);
        if (count == -2) return StatusCode(503,new {message="下载队列无法保存，请检查磁盘空间。"});
        if (count < 0) return StatusCode(429,new {message="下载队列已满，请稍后再试。"});
        return Accepted(new {count});
    }

    [HttpGet, Route("NeteaseCloudMusic/search"), Authorize]
    public async Task<IActionResult> SearchNeteaseSongs([FromQuery] string keyword = "",
        [FromQuery] int offset = 0, CancellationToken cancellationToken = default)
    {
        keyword = keyword.Trim();
        if (keyword.Length is 0 or > 100 || offset < 0 || offset > 10000)
            return BadRequest(new { message = "请输入 1–100 个字的歌曲名或歌手名。" });
        if (!_musicApis.TryGetMusicApi("NeteaseCloudMusic", out var api) || api is not NeteaseCloudMusicApi netease)
            return BadRequest(new { message = "房间暂未启用网易云音乐。" });
        try
        {
            return Ok(await netease.SearchSongsAsync(keyword, offset, cancellationToken));
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch
        {
            return StatusCode(502, new { message = "网易云搜索暂时不可用，请稍后重试。" });
        }
    }

    [HttpGet, Route("NeteaseCloudMusic/artist/{id}"), Authorize]
    public Task<IActionResult> NeteaseArtist(string id, CancellationToken cancellationToken) =>
        NeteaseCatalog(id, api => api.GetArtistAsync(id, cancellationToken), cancellationToken);

    [HttpGet, Route("NeteaseCloudMusic/artist/{id}/albums"), Authorize]
    public Task<IActionResult> NeteaseArtistAlbums(string id, [FromQuery] int offset = 0,
        CancellationToken cancellationToken = default)
    {
        if (offset < 0 || offset > 10000)
            return Task.FromResult<IActionResult>(BadRequest(new { message = "专辑加载位置无效。" }));
        return NeteaseCatalog(id, api => api.GetArtistAlbumsAsync(id, offset, cancellationToken), cancellationToken);
    }

    [HttpGet, Route("NeteaseCloudMusic/album/{id}"), Authorize]
    public Task<IActionResult> NeteaseAlbum(string id, CancellationToken cancellationToken) =>
        NeteaseCatalog(id, api => api.GetAlbumAsync(id, cancellationToken), cancellationToken);

    private async Task<IActionResult> NeteaseCatalog<T>(string id, Func<NeteaseCloudMusicApi, Task<T>> fetch,
        CancellationToken cancellationToken)
    {
        if (id.Length > 20 || !id.All(c => c >= '0' && c <= '9') || !long.TryParse(id, out var number) || number <= 0)
            return BadRequest(new { message = "歌手或专辑 ID 无效。" });
        if (!_musicApis.TryGetMusicApi("NeteaseCloudMusic", out var api) || api is not NeteaseCloudMusicApi netease)
            return BadRequest(new { message = "房间暂未启用网易云音乐。" });
        try { return Ok(await fetch(netease)); }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch { return StatusCode(502, new { message = "暂时无法读取网易云歌手或专辑信息，请稍后重试。" }); }
    }

    [HttpGet, Route("Profile"), Authorize, IssueGuestIdentity]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public IActionResult Profile()
    {
        var name = _userManager.FindUserById(HttpContext.User.Identity!.Name!)!.Name;
        return Ok(new { Name = name, Id = HttpContext.User.Identity!.Name! });
    }

    [HttpGet, Route("Rename/{newName}"), Authorize]
    public async Task<IActionResult> Rename(string newName)
    {
        await _userManager.RenameUserByIdAsync(HttpContext.User.Identity!.Name!, newName);
        return Ok();
    }

    [HttpGet, Route("{apiName}/SearchUser/{keyword}"), Authorize]
    public async Task<IActionResult> SearchUser(string apiName, string keyword)
    {
        if (!_musicApis.TryGetMusicApi(apiName, out var ma))
            return BadRequest($"Unknown api provider {apiName}.".BuildResponseMessageWithCode(1));
        return Ok(await ma!.SearchUserAsync(keyword));
    }

    [HttpGet, Route("{apiName}/bind/{identifier}"), Authorize]
    public async Task<IActionResult> Bind(string apiName, string identifier)
    {
        if (!_musicApis.TryGetMusicApi(apiName, out _))
            return BadRequest($"Unknown api provider {apiName}.".BuildResponseMessageWithCode(1));
        await _userManager.BindMusicApiServiceAsync(HttpContext.User.Identity!.Name!, apiName, identifier);
        return Ok();
    }

    [HttpGet, Route("bindinfo"), Authorize]
    public IActionResult BindInfo()
    {
        var user = _userManager.FindUserById(HttpContext.User.Identity!.Name!)!;
        return Ok(user.MusicApiServiceBindings.ToArray());
    }

    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    [HttpGet, Route("{apiName}/myplaylists"), Authorize]
    public async Task<IActionResult> MyPlaylists(string apiName)
    {
        var ct = HttpContext.RequestAborted;
        if (apiName == "NeteaseCloudMusic" && _userManager.GetNeteaseCredential(HttpContext.User.Identity!.Name!) != null)
            return await VisitorAction(null, (provider, cookie, _) => provider.VisitorPlaylists(cookie, ct), ct);
        var user = _userManager.FindUserById(HttpContext.User.Identity!.Name!)!;
        if (!user.TryGetMusicApiServiceBinding(apiName, out var identifier))
            return BadRequest($"You should bind your {apiName} Account first.".BuildResponseMessageWithCode(2));

        if (!_musicApis.TryGetMusicApi(apiName, out var ma))
            return BadRequest($"Unknown api provider {apiName}.".BuildResponseMessageWithCode(1));

        var playlists = await ma!.GetUserPlayListAsync(identifier!);

        return Ok(playlists);
    }

    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    [HttpGet, Route("{apiName}/playlistmusics/{id}"), Authorize]
    public async Task<IActionResult> PlaylistMusics(string apiName, string id, [FromQuery] int page = 1)
    {
        if (!_musicApis.TryGetMusicApi(apiName, out var ma))
            return BadRequest($"Unknown api provider {apiName}.".BuildResponseMessageWithCode(1));
        if (string.IsNullOrEmpty(id))
            return BadRequest("Id cannot be null".BuildResponseMessageWithCode(3));
        if (page <= 0)
            return BadRequest("You need to set page with a number in N*.".BuildResponseMessageWithCode(4));
        if (page > int.MaxValue / 10 || ma is NeteaseCloudMusicApi && !ValidNeteaseId(id)) return BadRequest();
        if (ma is NeteaseCloudMusicApi && _userManager.GetNeteaseCredential(HttpContext.User.Identity!.Name!) != null)
        {
            var ct = HttpContext.RequestAborted;
            return await VisitorAction(id, (provider, cookie, _) => provider.PlaylistPage(id, (page-1)*10, cookie, ct), ct);
        }
        var musics = await ma!.GetMusicsByPlaylistAsync(id, (page - 1) * 10);
        return Ok(musics);
    }

    [HttpPost, Route("NeteaseCloudMusic/qr")]
    [Authorize]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> StartNeteaseQrLogin(CancellationToken cancellationToken)
    {
        if (!_musicApis.TryGetMusicApi("NeteaseCloudMusic", out var musicApi) || musicApi is not NeteaseCloudMusicApi netease)
            return BadRequest("NetEase Music is not enabled.");

        var userId = HttpContext.User.Identity!.Name!;
        var image = await netease.StartVisitorQrLoginAsync(userId, cancellationToken);
        return Ok(new { image });
    }

    [HttpGet, Route("NeteaseCloudMusic/visitor")]
    [Authorize]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public IActionResult NeteaseVisitorLoginStatus()
    {
        var userId = HttpContext.User.Identity!.Name!;
        var login = _userManager.ListeningLogin(userId);
        return Ok(new { authenticated = login.Cookie is not null, account = login.Account, syncEnabled = login.Consent.HasValue });
    }

    public record ListeningPreference(string Account, bool Enabled);

    [HttpPost, Route("NeteaseCloudMusic/listening-sync"), Authorize]
    public async Task<IActionResult> SetListeningPreference([FromBody] ListeningPreference preference)
    {
        if (!await _userManager.SetListeningSyncAsync(HttpContext.User.Identity!.Name!, preference.Account, preference.Enabled))
            return Conflict(new { message = "保存失败，请重新打开设置确认登录状态。" });
        return Ok(new { syncEnabled = preference.Enabled });
    }

    [HttpGet, Route("NeteaseCloudMusic/qr")]
    [Authorize]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> PollNeteaseQrLogin(CancellationToken cancellationToken)
    {
        if (!_musicApis.TryGetMusicApi("NeteaseCloudMusic", out var musicApi) || musicApi is not NeteaseCloudMusicApi netease)
            return BadRequest("NetEase Music is not enabled.");

        var userId = HttpContext.User.Identity!.Name!;
        var result = await netease.PollVisitorQrLoginAsync(userId, cancellationToken);
        if (result.State == "authenticated" && result.Cookie is not null && result.Identifier is not null)
        {
            if (!await _userManager.SaveNeteaseLoginAsync(userId, result.Cookie, result.Identifier, result.Name, result.Generation))
                return Ok(new { state = "expired" });
            await NotifyPermissions(userId);
            if (!string.IsNullOrWhiteSpace(result.Name))
                await _hub.Clients.All.SendAsync("OnlineUserRename", userId, result.Name);
            return Ok(new { state = result.State, name = result.Name });
        }
        return Ok(new { state = result.State });
    }

    private static bool ValidNeteaseId(string id) => id.Length <= 20 && id.All(c => c >= '0' && c <= '9')
        && long.TryParse(id, out var value) && value > 0;

    [HttpGet, Route("NeteaseCloudMusic/daily"), Authorize]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public Task<IActionResult> NeteaseDailyRecommendations(CancellationToken cancellationToken) =>
        VisitorAction(null, (api, cookie, _) => api.GetDailyRecommendationsForVisitorAsync(cookie, cancellationToken), cancellationToken);

    [HttpGet, Route("NeteaseCloudMusic/radar"), Authorize]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public Task<IActionResult> NeteasePrivateRadar(CancellationToken cancellationToken) =>
        VisitorAction(null, (api, cookie, _) => api.GetPrivateRadarForVisitorAsync(cookie, cancellationToken), cancellationToken);

    [HttpGet, Route("NeteaseCloudMusic/daily/history"), Authorize]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public Task<IActionResult> HistoryDates(CancellationToken cancellationToken) =>
        VisitorAction(null, (api, cookie, _) => api.HistoryDates(cookie, cancellationToken), cancellationToken);

    [HttpGet, Route("NeteaseCloudMusic/daily/history/{date}"), Authorize]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public Task<IActionResult> HistorySongs(string date, CancellationToken cancellationToken) =>
        !NeteaseCloudMusicApi.ValidHistoryDate(date) ? Task.FromResult<IActionResult>(BadRequest()) :
        VisitorAction(null, (api, cookie, _) => api.HistorySongs(cookie, date, cancellationToken), cancellationToken);

    private async Task<IActionResult> VisitorAction<T>(string? id,
        Func<NeteaseCloudMusicApi, string, string, Task<T>> action, CancellationToken cancellationToken)
    {
        if (id is not null && !ValidNeteaseId(id)) return BadRequest(new { message = "歌曲或歌手 ID 无效。" });
        if (!_musicApis.TryGetMusicApi("NeteaseCloudMusic", out var api) || api is not NeteaseCloudMusicApi netease)
            return BadRequest(new { message = "房间暂未启用网易云音乐。" });
        var userId = HttpContext.User.Identity!.Name!;
        var credential = _userManager.GetNeteaseCredential(userId);
        if (credential is null)
            return Conflict(new { message = "请先扫码登录自己的网易云账号。", requiresLogin = true });
        try { return Ok(await action(netease, credential, userId)); }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch (NeteaseCloudMusicApi.HistoryAccessException)
        { return StatusCode(403, new { message = "网易云未向此账号开放这份历史日推。" }); }
        catch (NeteaseCloudMusicApi.VisitorSessionExpiredException)
        {
            await _userManager.ExpireNeteaseLoginAsync(userId, credential);
            await NotifyPermissions(userId);
            return Conflict(new { message = "网易云登录已失效，请重新扫码登录。", requiresLogin = true });
        }
        catch { return StatusCode(502, new { message = "网易云暂时无法完成操作，请稍后重试。" }); }
    }

    [Authorize, HttpGet("NeteaseCloudMusic/album/{id}/subscription")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public Task<IActionResult> AlbumStatus(string id, CancellationToken ct) =>
        VisitorAction(id, (provider, cookie, _) => provider.AlbumSubscription(cookie, id, false, ct), ct);

    [Authorize, HttpPost("NeteaseCloudMusic/album/{id}/subscription")]
    public Task<IActionResult> SubscribeAlbum(string id, CancellationToken ct) =>
        VisitorAction(id, (provider, cookie, _) => provider.AlbumSubscription(cookie, id, true, ct), ct);

    [HttpGet, Route("NeteaseCloudMusic/artist/{id}/follow"), Authorize]
    public Task<IActionResult> ArtistFollowStatus(string id, CancellationToken cancellationToken) =>
        VisitorAction(id, async (api, cookie, _) => new { followed = await api.IsArtistFollowedForVisitorAsync(cookie, id, cancellationToken) }, cancellationToken);

    [HttpPost, Route("NeteaseCloudMusic/artist/{id}/follow"), Authorize]
    public Task<IActionResult> FollowArtist(string id, CancellationToken cancellationToken) =>
        VisitorAction(id, async (api, cookie, _) =>
        {
            await api.FollowArtistForVisitorAsync(cookie, id, cancellationToken);
            return new { followed = true };
        }, cancellationToken);

    [HttpGet, Route("NeteaseCloudMusic/like/{id}"), Authorize]
    public Task<IActionResult> NeteaseFavoriteStatus(string id, CancellationToken cancellationToken) =>
        VisitorAction(id, async (api, cookie, _) => new { liked = await api.IsLikedForVisitorAsync(cookie, id, cancellationToken) }, cancellationToken);

    [HttpGet, Route("NeteaseCloudMusic/favorites"), Authorize]
    public Task<IActionResult> NeteaseFavorites(CancellationToken cancellationToken) =>
        VisitorAction("1", async (api, cookie, _) => new { ids = await api.GetVisitorFavoriteIdsAsync(cookie, cancellationToken) }, cancellationToken);

    [HttpPost, Route("NeteaseCloudMusic/like/{id}"), Authorize]
    public Task<IActionResult> LikeNeteaseSong(string id, CancellationToken cancellationToken) =>
        VisitorAction(id, async (api, cookie, userId) =>
        {
            var current = _broadcaster.NowPlaying?.music;
            Music song = current?.Id == id && current.ServiceName == "NeteaseCloudMusic" ? current : await api.GetMusicByIdAsync(id);
            if (await api.LikeForVisitorAsync(cookie, id, cancellationToken))
                {
                    _broadcaster.Reports?.Heart(_userManager.ListeningIds(userId)[0],id);
                    await _timeline.Publish("favorite", userId, song: song);
                }
            return new { liked = true };
        }, cancellationToken);

    [HttpGet, Route("{apiName}/playable/{id}"), Authorize]
    public async Task<IActionResult> Playable(string apiName, string id, [FromQuery] string quality = "lossless")
    {
        if (string.IsNullOrWhiteSpace(id))
            return BadRequest(new { message = "歌曲 ID 不能为空。" });
        if (!_musicApis.TryGetMusicApi(apiName, out var musicApi))
            return BadRequest(new { message = "未知音乐平台。" });
        if (musicApi is not NeteaseCloudMusicApi netease)
            return BadRequest(new { message = "当前平台暂不支持切换音质。" });

        var music = await netease.GetMusicByIdAsync(id);
        var playable = await netease.GetPlayableMusicAsync(music, quality);
        return Ok(new { url = playable.Url, quality = playable.Quality });
    }
}
