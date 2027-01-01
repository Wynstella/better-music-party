using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;
using MusicParty.MusicApi;
using MusicParty.MusicApi.NeteaseCloudMusic;
using MusicParty.Hub;
namespace MusicParty.Controllers;

[Authorize,ApiController,Route("api/studio")]
public sealed class StudioController : ControllerBase
{
    private readonly MusicBroadcaster room;
    private readonly UserManager users;
    private readonly LocalTracks local;
    private readonly NeteaseCloudMusicApi? api;
    private readonly IHubContext<MusicHub> hub;
    private Studio db=>room.Studio;
    private string actor=>User.Identity!.Name!;
    private string key=>users.ListeningIds(actor)[0];
    private bool owner=>users.IsRoomOwner(actor);
    private bool post=>Request.Headers["X-Party"]=="1";
    private LibraryIndex lib=>HttpContext.RequestServices.GetRequiredService<LibraryIndex>();
    public StudioController(MusicBroadcaster r,UserManager u,LocalTracks l,IEnumerable<IMusicApi> a,IHubContext<MusicHub> h)
    {room=r;users=u;local=l;api=a.OfType<NeteaseCloudMusicApi>().FirstOrDefault();hub=h;}
    [HttpGet("personal"),ResponseCache(NoStore=true)]
    public IActionResult Personal([FromServices]PrivateSync service)=>owner?Ok(service.Status()):Forbid();
    [HttpPost("personal/{op}")]
    public IActionResult PersonalAction(string op,PrivateSync.Options options,[FromServices]PrivateSync service)
    {
        if(!post||!owner)return Forbid();
        return service.Command(op,options)?Ok():Conflict();
    }
    [HttpGet("options")]public IActionResult Options()=>Ok(new {options=db.Options,reason=room.Reason,owner});
    [HttpPost("options")]public async Task<IActionResult> Change(Studio.Settings options)
    {
        if(!post||!owner)return Forbid();
        if(options.Limit is <0 or >100||options.Explore is <0 or >100)return BadRequest();
        await room.UpdateQueue(options,actor);return Ok();
    }
    [HttpPost("undo")]public async Task<IActionResult> Undo(string actionId)=>!post||db.Restricted(actor,"kick")?Forbid():await room.UpdateQueue(null,actor,actionId)?Ok():Conflict();
    [HttpGet("log")]public IActionResult Log()=>owner?Ok(db.Log):Forbid();
    [HttpPost("moderate/{user}/{actionName}")]public async Task<IActionResult> Moderate(string user,string actionName,bool enabled)
    {
        if(!owner||!post||users.IsRoomOwner(user))return Forbid();
        if(actionName is not ("chat" or "order" or "kick")||users.FindUserById(user) is not {} target)return BadRequest();
        db.Restrict(user,actionName,enabled);
        db.Record(users.FindUserById(actor)?.Name??"房主",(enabled?"限制 ":"解除 ")+target.Name+" · "+actionName);
        if(actionName=="kick"&&enabled){await hub.Clients.Clients(MusicHub.Connections(user)).SendAsync("RoomRemoved");MusicHub.RemoveMember(user);}
        return Ok();
    }
    [HttpGet("calendar")]public IActionResult Calendar(int year)=>year is >=2000 and <=9999?Ok(new{days=room.Calendar.Calendar(year)}):BadRequest();
    [HttpGet("day")]public IActionResult Day(string date)=>Ok(room.Calendar.Day(date));
    [HttpGet("affinity")]public IActionResult Affinity()=>dbAffinity();
    private IActionResult dbAffinity(){
        if(room.Reports is not {} r||!r.Choices(key).Compare)return Ok(Array.Empty<object>());
        return Ok(r.Affinity(users.ListeningIds(actor),MusicHub.Members().Where(id=>r.Choices(users.ListeningIds(id)[0]).Compare).Select(id=>(users.ListeningIds(id),users.FindUserById(id)?.Name??"访客"))));
    }
    [HttpGet("missing")]
    public IActionResult Missing([FromServices]DownloadLibrary downloads)
    {
        if(!owner)return Forbid();
        var found=lib.Tracks.Select(t=>Key(t.Name,t.Artists,t.Album)).ToHashSet();
        static string Key(string n,string[] a,string album)=>string.Join("|",n.Trim(),string.Join("/",a.Order()),album.Trim()).Normalize().ToLowerInvariant();
        return Ok(downloads.Known().Where(t=>!found.Contains(Key(t.Name,t.Artists,t.Album))).ToArray());
    }
    [HttpGet("library")]public IActionResult Library([FromServices]LibraryMetadata metadata)=>owner?Ok(new{lib.Scanning,lib.Tracks,lib.Error,metadata=metadata.Status}):Forbid();
    private bool CanBrowse => owner || (db.Options.ShareLibrary && !db.Restricted(actor,"kick")
        && MusicHub.Connections(actor).Length > 0);
    [HttpGet("shared-library")]
    public IActionResult SharedLibrary()
    {
        Response.Headers.CacheControl="private,no-store";
        if(!CanBrowse)return Forbid();
        return Ok(new { lib.Scanning, tracks=lib.Tracks.Select(t=>new {
            t.Id,t.Name,t.Artists,t.Album,t.Folder,t.Format,t.Bits,t.Rate,t.Kbps,t.Seconds,t.HasCover,t.CloudId
        }) });
    }
    [HttpGet("recordings")]
    public IActionResult Recordings([FromServices] LibraryAudit audit) =>
        owner ? Ok(audit.Status) : Forbid();

    [HttpPost("recordings")]
    public IActionResult ScanRecordings([FromServices] LibraryAudit audit, bool cancel = false)
    {
        if (!post || !owner) return Forbid();
        if (cancel) { audit.Cancel(); return Ok(audit.Status); }
        return audit.Start() ? Accepted(audit.Status) : Conflict(audit.Status);
    }

    [HttpPost("enrich")]public IActionResult Enrich([FromServices]LibraryMetadata metadata)
    {
        if(!post||!owner)return Forbid();
        return metadata.Request()?Accepted():Conflict();
    }
    [HttpGet("versions/{id}")]
    public async Task<IActionResult> Versions(string id,CancellationToken ct)
    {
        if(!owner)return Forbid();
        if(api==null||lib.Tracks.FirstOrDefault(t=>t.Id==id) is not {} track)return NotFound();
        try { return Ok(await LibraryIndex.Candidates(track,api,ct)); }
        catch(Exception)when(!ct.IsCancellationRequested){return StatusCode(502);}
    }
    [HttpPost("enrich/{id}/{choice}")]
    public async Task<IActionResult> Choose(string id,string choice,CancellationToken ct)
    {
        if(!owner||!post)return Forbid();
        if(api==null||lib.Tracks.FirstOrDefault(t=>t.Id==id) is not {} track)return NotFound();
        try { return await lib.Enrich(track,api,ct,choice)?Ok(lib.Tracks.First(t=>t.Id==id)):Conflict(); }
        catch(Exception)when(!ct.IsCancellationRequested){return StatusCode(502);}
    }
    [HttpPost("scan")]public IActionResult Scan(){if(!post||!owner)return Forbid();lib.Scan();return Ok();}
    [HttpGet("local")]public IActionResult Local()=>owner?Ok(new{enabled=db.Options.Local}):Forbid();
    [HttpPost("local")]public IActionResult Local(bool enabled){if(!post||!owner)return Forbid();db.Local(enabled);return Ok(new{enabled});}
    [HttpGet("match/{playback}")]public IActionResult Match(string playback)
    {
        Response.Headers.CacheControl="private,no-store";
        if(!owner||!db.Options.Local||room.ForMatching(playback) is not {} song||lib.Match(song) is not {} hit||lib.Resolve(hit.Id)==null)return NoContent();
        return Ok(new{url=db.Grant(hit.Id,playback)});
    }
    [HttpGet("art/{id}")]public IActionResult Art(string id)
    {
        Response.Headers.CacheControl="private,no-store";
        if(!CanBrowse)return Forbid();
        if(lib.Art(id) is not {Length:>2} bytes)return NotFound();
        return File(bytes,bytes[0]==137?"image/png":"image/jpeg");
    }
    [HttpGet("metadata/{id}")]
    public async Task<IActionResult> Metadata(string id,CancellationToken ct,[FromServices]LibraryMetadata metadata)
    {
        Response.Headers.CacheControl="private,no-store";
        if(!CanBrowse)return Forbid();
        if(api==null||lib.Tracks.FirstOrDefault(t=>t.Id==id) is not {} track)return NotFound();
        if(track.CloudId is not { } cloudId || !Valid(cloudId))
        {
            if(track.Extra?.RetryAfter > DateTime.UtcNow)return NotFound();
            try
            {
                using var timeout=CancellationTokenSource.CreateLinkedTokenSource(ct);
                timeout.CancelAfter(TimeSpan.FromSeconds(9));
                await metadata.EnsureMatched(track,api,timeout.Token);
                track=lib.Tracks.FirstOrDefault(t=>t.Id==id) ?? track;
                cloudId=track.CloudId;
            }
            catch(Exception)when(!ct.IsCancellationRequested) { return StatusCode(502); }
        }
        if(cloudId is null || !Valid(cloudId))return NotFound();
        try
        {
            var song=await api.GetMusicByIdAsync(cloudId,ct);
            string? artistCoverUrl=null;
            var artistId=song.ArtistRefs.FirstOrDefault(x=>Valid(x.Id))?.Id;
            if(artistId is not null)
            {
                try { artistCoverUrl=(await api.GetArtistAsync(artistId,ct)).CoverUrl; }
                catch(Exception)when(!ct.IsCancellationRequested){}
            }
            return Ok(new { localId=id, song, artistCoverUrl });
        }
        catch(Exception)when(!ct.IsCancellationRequested){return StatusCode(502);}
    }
    [HttpGet("suggest/{id}")] public async Task<IActionResult> Suggest(string id,CancellationToken ct)
    {
        if(!owner)return Forbid();
        if(api==null||lib.Tracks.FirstOrDefault(x=>x.Id==id) is not {} track)return NotFound();
        try{
            var results=await api.SearchSongsAsync((track.Name+" "+track.Artists.FirstOrDefault()).Trim(),0,ct);
            var matches=results.Songs.Where(x=>Math.Abs(x.Duration/1000d-track.Seconds)<1.0 &&
                (x.Name.Equals(track.Name,StringComparison.OrdinalIgnoreCase)||track.Name.Contains(x.Name,StringComparison.OrdinalIgnoreCase)) &&
                (track.Artists.Length==0||track.Artists.Intersect(x.Artists,StringComparer.OrdinalIgnoreCase).Any())).ToArray();
            return matches.Length==1?Ok(matches[0]):NotFound();
        }catch(Exception)when(!ct.IsCancellationRequested){return StatusCode(502);}
    }
    public record Meta(string Name,string Artist,string Album);
    [HttpPost("tags/{id}")] public IActionResult Tags(string id,Meta meta)
    {
        if(!post||!owner)return Forbid();
        return meta.Name.Length+meta.Artist.Length+meta.Album.Length<=500 && lib.Tags(id,meta.Name,meta.Artist,meta.Album)?Ok():BadRequest();
    }
    [HttpPost("play/{id}")]public async Task<IActionResult> Play(string id,CancellationToken ct,[FromServices]LibraryMetadata metadata)
    {
        if(!post||!CanBrowse||(!owner&&db.Restricted(actor,"order")))return Forbid();
        if(lib.Tracks.FirstOrDefault(t=>t.Id==id) is not {} track || lib.Resolve(id) is not {} path)return NotFound();
        if(api!=null && track.CloudId is null && track.Extra?.RetryAfter <= DateTime.UtcNow)
        {
            try
            {
                using var timeout=CancellationTokenSource.CreateLinkedTokenSource(ct);
                timeout.CancelAfter(TimeSpan.FromSeconds(9));
                await metadata.EnsureMatched(track,api,timeout.Token);
                track=lib.Tracks.FirstOrDefault(t=>t.Id==id) ?? track;
            }
            catch(Exception)when(!ct.IsCancellationRequested) { }
        }
        try{
            await using var file=System.IO.File.OpenRead(path);

            var text=lib.Sidecar(id);
            var rich=lib.DetailedLyrics(id,text);
            Music? matchedSong=null;
            if(api!=null&&track.CloudId is { } cloudId&&Valid(cloudId))
            {
                try
                {
                    using var metadataTimeout=CancellationTokenSource.CreateLinkedTokenSource(ct);
                    metadataTimeout.CancelAfter(TimeSpan.FromSeconds(4));
                    matchedSong=await api.GetMusicByIdAsync(cloudId,metadataTimeout.Token);
                }
                catch(Exception)when(!ct.IsCancellationRequested){}
                try
                {
                    using var lyricsTimeout=CancellationTokenSource.CreateLinkedTokenSource(ct);
                    lyricsTimeout.CancelAfter(TimeSpan.FromSeconds(4));
                    var lyrics=await api.GetLyricsAsync(cloudId,lyricsTimeout.Token);
                    if(LibraryIndex.HasContent(lyrics))
                        rich=new LyricCare.Candidate(new FileInfo(path).Length,cloudId,lyrics.Original,lyrics.Translated,lyrics.Roman,lyrics.WordByWord);
                }
                catch(Exception)when(!ct.IsCancellationRequested){}
            }
            return await local.TryEnqueueAsync(file,Path.GetFileName(path),text,actor,room,ct,track,rich,matchedSong)?Ok():Conflict();
        }catch(Exception e)when(e is IOException or InvalidDataException or HubException){return BadRequest(new{message="无法加入待播，请检查文件与队列容量"});}
    }
    private static bool Valid(string id)=>id.Length is >0 and <=20 && id.All(char.IsAsciiDigit);
    public record NoteText(string Note);
    [HttpPost("note/{id}")]public IActionResult Note(string id,NoteText text)
    {
        if(!post||!Valid(id)||text.Note.Length>2000)return BadRequest();
        db.Edit(key,id,note:text.Note);return Ok(new{note=text.Note});
    }
    [HttpPost("block/{id}")]public IActionResult Block(string id,bool enabled)
    {
        if(!post||!Valid(id))return BadRequest();
        db.Edit(key,id,blocked:enabled);return Ok(new{blocked=enabled});
    }
    [HttpGet("song/{id}")]public async Task<IActionResult> Song(string id,CancellationToken ct)
    {
        if(!Valid(id)||api==null)return BadRequest();
        try{
            var song=await api.GetMusicByIdAsync(id,ct);
            Music[] similar=Array.Empty<Music>();string[] credits=Array.Empty<string>();
            try{similar=await api.Similar(id,ct);}catch(Exception)when(!ct.IsCancellationRequested){}
            try{var lyric=await api.GetLyricsAsync(id,ct);
                credits=lyric.Original.Split('\n').Select(x=>x[(x.LastIndexOf(']')+1)..].Trim()).Where(x=>System.Text.RegularExpressions.Regex.IsMatch(x,@"^(作词|作曲|编曲|制作人|作曲者|作詞|作曲・編曲|Lyricist|Composer|Producer)\s*[:：]")).Distinct().Take(10).ToArray();
            }catch(Exception)when(!ct.IsCancellationRequested){}
            string? albumDescription=null;
            if(song.AlbumId is {} album && Valid(album)){
                try{
                    var release=await api.GetAlbumAsync(album,ct);
                    albumDescription=release.Description;
                    var info=release.Album;
                    if(info.PublishedAt>0)credits=credits.Append("发行日期 · "+DateTimeOffset.FromUnixTimeMilliseconds(info.PublishedAt).ToOffset(TimeSpan.FromHours(8)).ToString("yyyy-MM-dd")).ToArray();
                }catch(Exception)when(!ct.IsCancellationRequested){}
            }
            var history=room.Calendar.ForSong(id).ToArray();
            var memo=db.Read(key,id);
            var versions=owner?lib.Tracks.Where(x=>x.Name.Equals(song.Name,StringComparison.OrdinalIgnoreCase)&&x.Artists.Intersect(song.Artists,StringComparer.OrdinalIgnoreCase).Any()).Select(x=>$"{x.Album} · {x.Format} {x.Bits} bit / {x.Rate} Hz").ToArray():Array.Empty<string>();
            return Ok(new{song,albumDescription,similar,credits,versions,count=history.Length,first=history.Min(x=>(DateTimeOffset?)x.PlayedAt),memo.Note,memo.Blocked});
        }catch(Exception)when(!ct.IsCancellationRequested){return StatusCode(502);}
    }
}
