using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;
using Microsoft.AspNetCore.Mvc;
using MusicParty.MusicApi;
using MusicParty.MusicApi.NeteaseCloudMusic;
using MusicParty.Hub;

namespace MusicParty.Controllers;

[ApiController]
[Route("[controller]")]
public class ApiController : ControllerBase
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

    private bool IsDownloadOwner()
    {
        var owner = _configuration["RoomOwnerNeteaseUserId"];
        var user = _userManager.FindUserById(User.Identity!.Name!);
        return !string.IsNullOrEmpty(owner) && user != null && user.MusicApiServiceBindings.TryGetValue("NeteaseCloudMusic", out var account) && account == owner;
    }

    [Authorize, HttpGet("NeteaseCloudMusic/downloads")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public IActionResult DownloadHistory([FromServices] DownloadLibrary library) => IsDownloadOwner() ? Ok(library.Read()) : Forbid();

    [HttpPost, Route("NeteaseCloudMusic/download"), Authorize]
    public async Task<IActionResult> DownloadNeteaseSongs([FromServices] DownloadLibrary library, [FromBody] string[] ids, CancellationToken cancellationToken)
    {
        if (!IsDownloadOwner())
            return Forbid();
        if (ids.Length is < 1 or > 20 || ids.Any(id => string.IsNullOrEmpty(id) || !System.Text.RegularExpressions.Regex.IsMatch(id, @"^[1-9][0-9]{0,18}$") || !long.TryParse(id, out _)))
            return BadRequest(new { message = "一次最多下载 20 首有效歌曲。" });
        if (!_musicApis.TryGetMusicApi("NeteaseCloudMusic", out var api) || api is not NeteaseCloudMusicApi netease)
            return BadRequest(new { message = "网易云音乐未启用。" });
        var destination = _configuration["MusicDownloadPath"] ?? @"E:\Music";
        var directory = Path.Combine(Path.GetTempPath(), "MusicParty-download-" + Guid.NewGuid().ToString("N"));
        await library.DownloadGate.WaitAsync(cancellationToken);
        try
        {
            var files = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            var musicFlow = ResolveMusicFlowPath(_configuration["MusicFlowPath"]);
            foreach (var id in ids.Distinct())
            {
                if (library.Contains(id)) continue;
                var song = await netease.GetMusicByIdAsync(id);
                if (library.Matches(song)) { library.Remember(new[] { id }); continue; }
                if (musicFlow is null) return StatusCode(503, new { message = "本机 MusicFlow 未安装或未配置。" });
                var source = await netease.DownloadAuthorizedSongAsync(id, directory, cancellationToken, song);
                files.Add(source, id);
            }
            if (files.Count == 0) return Ok(new { count = 0, path = destination });
            var start = new System.Diagnostics.ProcessStartInfo(musicFlow!) { UseShellExecute = false, CreateNoWindow = true };
            start.ArgumentList.Add("--process"); start.ArgumentList.Add(directory); start.ArgumentList.Add(destination);
            using var process = System.Diagnostics.Process.Start(start);
            if (process is null) return StatusCode(500, new { message = "无法启动 MusicFlow。" });
            await process.WaitForExitAsync();
            var completed = new HashSet<string>();
            using var report = System.Text.Json.JsonDocument.Parse(await System.IO.File.ReadAllTextAsync(Path.Combine(destination, "_musicflow-report.json")));
            foreach (var row in report.RootElement.GetProperty("records").EnumerateArray())
            {
                if (row.GetProperty("status").GetString() == "success" && files.TryGetValue(row.GetProperty("source").GetString()!, out var id)
                    && System.IO.File.Exists(row.GetProperty("target").GetString())) completed.Add(id);
            }
            library.Remember(completed);
            if (completed.Count != files.Count || process.ExitCode != 0) return StatusCode(502, new { message = $"已保存 {completed.Count} 首，其余歌曲请检查 MusicFlow 日志后重试。" });
            return Ok(new { count = completed.Count, path = destination });
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch (Exception)
        {
            return StatusCode(502, new { message = "下载或整理失败；请确认歌曲具备账号下载权限并检查磁盘空间。" });
        }
        finally { library.DownloadGate.Release(); try { if (Directory.Exists(directory)) Directory.Delete(directory, true); } catch { } }
    }

    private static string? ResolveMusicFlowPath(string? configuredPath)
    {
        if (!string.IsNullOrWhiteSpace(configuredPath) && System.IO.File.Exists(configuredPath)) return configuredPath;
        for (var directory = new DirectoryInfo(AppContext.BaseDirectory); directory is not null; directory = directory.Parent)
        {
            var candidates = new[]
            {
                Path.Combine(directory.FullName, "MusicFlow", "MusicFlow.exe"),
                Path.Combine(directory.FullName, "音乐整理器", "publish", "MusicFlow.exe")
            };
            var match = candidates.FirstOrDefault(System.IO.File.Exists);
            if (match is not null) return match;
        }
        return null;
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

    [HttpGet, Route("Profile"), Authorize]
    public IActionResult Profile()
    {
        var name = _userManager.FindUserById(HttpContext.User.Identity!.Name!)!.Name;
        return Ok(new { Name = name, Id = HttpContext.User.Identity!.Name! });
    }

    [HttpGet, Route("Rename/{newName}"), Authorize]
    public IActionResult Rename(string newName)
    {
        _userManager.RenameUserById(HttpContext.User.Identity!.Name!, newName);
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
    public IActionResult Bind(string apiName, string identifier)
    {
        if (!_musicApis.TryGetMusicApi(apiName, out _))
            return BadRequest($"Unknown api provider {apiName}.".BuildResponseMessageWithCode(1));
        _userManager.BindMusicApiService(HttpContext.User.Identity!.Name!, apiName, identifier);
        return Ok();
    }

    [HttpGet, Route("bindinfo"), Authorize]
    public IActionResult BindInfo()
    {
        var user = _userManager.FindUserById(HttpContext.User.Identity!.Name!)!;
        return Ok(user.MusicApiServiceBindings.ToArray());
    }

    [HttpGet, Route("{apiName}/myplaylists"), Authorize]
    public async Task<IActionResult> MyPlaylists(string apiName)
    {
        var user = _userManager.FindUserById(HttpContext.User.Identity!.Name!)!;
        if (!user.TryGetMusicApiServiceBinding(apiName, out var identifier))
            return BadRequest($"You should bind your {apiName} Account first.".BuildResponseMessageWithCode(2));

        if (!_musicApis.TryGetMusicApi(apiName, out var ma))
            return BadRequest($"Unknown api provider {apiName}.".BuildResponseMessageWithCode(1));

        var playlists = await ma!.GetUserPlayListAsync(identifier!);

        return Ok(playlists);
    }

    [HttpGet, Route("{apiName}/playlistmusics/{id}"), Authorize]
    public async Task<IActionResult> PlaylistMusics(string apiName, string id, [FromQuery] int page = 1)
    {
        if (!_musicApis.TryGetMusicApi(apiName, out var ma))
            return BadRequest($"Unknown api provider {apiName}.".BuildResponseMessageWithCode(1));
        if (string.IsNullOrEmpty(id))
            return BadRequest("Id cannot be null".BuildResponseMessageWithCode(3));
        if (page <= 0)
            return BadRequest("You need to set page with a number in N*.".BuildResponseMessageWithCode(4));
        var musics = await ma!.GetMusicsByPlaylistAsync(id, (page - 1) * 10);
        return Ok(musics);
    }

    [HttpPost, Route("setcredential/{apiName}")]
    public async Task<IActionResult> SetCred(string apiName, [FromBody] string? cred)
    {
        if (!_musicApis.TryGetMusicApi(apiName, out var ma))
            return BadRequest($"Unknown api provider {apiName}.".BuildResponseMessageWithCode(1));
        if (string.IsNullOrEmpty(cred))
            return BadRequest("You need to set your credential in request body.".BuildResponseMessageWithCode(3));
        if (await ma!.TrySetCredentialAsync(cred))
            return Ok();
        else
            return
                StatusCode(502, $"Check your credential.".BuildResponseMessageWithCode(4));
    }

    [HttpPost, Route("NeteaseCloudMusic/qr")]
    [Authorize]
    public async Task<IActionResult> StartNeteaseQrLogin()
    {
        if (!_musicApis.TryGetMusicApi("NeteaseCloudMusic", out var musicApi) || musicApi is not NeteaseCloudMusicApi netease)
            return BadRequest("NetEase Music is not enabled.");

        var userId = HttpContext.User.Identity!.Name!;
        var image = await netease.StartVisitorQrLoginAsync(userId);
        return Ok(new { image });
    }

    [HttpGet, Route("NeteaseCloudMusic/visitor")]
    [Authorize]
    public IActionResult NeteaseVisitorLoginStatus()
    {
        var userId = HttpContext.User.Identity!.Name!;
        return Ok(new { authenticated = _userManager.TryGetMusicApiCredential(userId, "NeteaseCloudMusic", out _) });
    }

    [HttpGet, Route("NeteaseCloudMusic/qr")]
    [Authorize]
    public async Task<IActionResult> PollNeteaseQrLogin()
    {
        if (!_musicApis.TryGetMusicApi("NeteaseCloudMusic", out var musicApi) || musicApi is not NeteaseCloudMusicApi netease)
            return BadRequest("NetEase Music is not enabled.");

        var userId = HttpContext.User.Identity!.Name!;
        var result = await netease.PollVisitorQrLoginAsync(userId);
        if (result.State == "authenticated" && result.Cookie is not null && result.Identifier is not null)
        {
            _userManager.SetMusicApiCredential(userId, "NeteaseCloudMusic", result.Cookie);
            _userManager.BindMusicApiService(userId, "NeteaseCloudMusic", result.Identifier);
            if (!string.IsNullOrWhiteSpace(result.Name))
            {
                _userManager.RenameUserById(userId, result.Name);
                await _hub.Clients.All.SendAsync("OnlineUserRename", userId, result.Name);
            }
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
        if (!_userManager.TryGetMusicApiCredential(userId, "NeteaseCloudMusic", out var credential) || credential is null)
            return Conflict(new { message = "请先扫码登录自己的网易云账号。", requiresLogin = true });
        try { return Ok(await action(netease, credential, userId)); }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch (NeteaseCloudMusicApi.HistoryAccessException)
        { return StatusCode(403, new { message = "网易云未向此账号开放这份历史日推。" }); }
        catch (NeteaseCloudMusicApi.VisitorSessionExpiredException)
        { return Conflict(new { message = "网易云登录已失效，请重新扫码登录。", requiresLogin = true }); }
        catch { return StatusCode(502, new { message = "网易云暂时无法完成操作，请稍后重试。" }); }
    }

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
                await _timeline.Publish("favorite", userId, song: song);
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
