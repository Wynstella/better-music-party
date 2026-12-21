using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.Mvc.ModelBinding;
using Microsoft.AspNetCore.SignalR;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Net.Http.Headers;
using System.Text;

namespace MusicParty.Controllers;

[ApiController]
[Route("api/local-tracks")]
public sealed class LocalTracksController : ControllerBase
{
    private const int MaxLyricsBytes = 128 * 1024;
    private const long MaxRequestBytes = LocalTracks.MaxUploadBytes + MaxLyricsBytes + 16 * 1024;
    private static readonly string AudioTooLarge = $"单首音频须大于 0 且不超过 {LocalTracks.MaxUploadMb} MB。";
    private readonly LocalTracks _tracks;
    private readonly MusicBroadcaster _room;
    private readonly ILogger<LocalTracksController> _logger;

    public LocalTracksController(LocalTracks tracks, MusicBroadcaster room, ILogger<LocalTracksController> logger)
    {
        _tracks = tracks;
        _room = room;
        _logger = logger;
    }

    [Authorize, HttpPost, RequestSizeLimit(MaxRequestBytes), SkipFormValueModelBinding]
    public async Task<IActionResult> Upload(CancellationToken cancellationToken)
    {
        if (!MediaTypeHeaderValue.TryParse(Request.ContentType, out var contentType))
            return BadRequest(new { message = "请从点歌栏上传音频文件。" });
        var multipart = contentType.MediaType.Equals("multipart/form-data", StringComparison.OrdinalIgnoreCase);
        if (!multipart && !contentType.MediaType.Equals("application/octet-stream", StringComparison.OrdinalIgnoreCase))
            return BadRequest(new { message = "请从点歌栏上传音频文件。" });
        if (Request.ContentLength == 0 || Request.ContentLength > (multipart ? MaxRequestBytes : LocalTracks.MaxUploadBytes))
            return StatusCode(413, new { message = AudioTooLarge });
        var encoded = Request.Headers["X-Track-Filename"].ToString();
        if (encoded.Length is 0 or > 3100)
            return BadRequest(new { message = "文件名无效。" });
        var filename = Uri.UnescapeDataString(encoded);
        if (filename.Length is 0 or > 255 || filename.Any(char.IsControl) || filename.Contains('/') || filename.Contains('\\'))
            return BadRequest(new { message = "文件名无效。" });

        try
        {
            var (audio, lyrics) = multipart
                ? await ReadMultipartAsync(contentType, cancellationToken)
                : (Request.Body, (string?)null);
            return await _tracks.TryEnqueueAsync(audio, filename, lyrics, User.Identity!.Name!, _room, cancellationToken)
                ? NoContent()
                : StatusCode(429, new { message = "房间正在接收其他歌曲，请稍后重试。" });
        }
        catch (InvalidDataException ex) { return BadRequest(new { message = ex.Message }); }
        catch (HubException ex) { return Conflict(new { message = ex.Message }); }
        catch (BadHttpRequestException ex) when (ex.StatusCode == 413)
        { return StatusCode(413, new { message = AudioTooLarge }); }
        catch (IOException) when (!cancellationToken.IsCancellationRequested)
        {
            _logger.LogWarning("Could not save a local audio upload.");
            return StatusCode(503, new { message = "暂时无法保存本地歌曲，请稍后重试。" });
        }
    }

    private async Task<(Stream Audio, string? Lyrics)> ReadMultipartAsync(MediaTypeHeaderValue contentType,
        CancellationToken cancellationToken)
    {
        var boundary = HeaderUtilities.RemoveQuotes(contentType.Boundary).Value;
        if (string.IsNullOrEmpty(boundary) || boundary.Length > 128)
            throw new InvalidDataException("音频和歌词上传格式无效。");

        var reader = new MultipartReader(boundary, Request.Body) { BodyLengthLimit = MaxLyricsBytes };
        string lyrics;
        try
        {
            var section = await reader.ReadNextSectionAsync(cancellationToken);
            if (!IsField(section, "lyrics")) throw new InvalidDataException();
            using var textReader = new StreamReader(section!.Body, new UTF8Encoding(false, throwOnInvalidBytes: true),
                detectEncodingFromByteOrderMarks: false, leaveOpen: true);
            lyrics = (await textReader.ReadToEndAsync(cancellationToken)).TrimStart('\uFEFF');
        }
        catch (Exception ex) when (ex is InvalidDataException or DecoderFallbackException)
        { throw new InvalidDataException("无法读取歌词文件，或歌词文件超过 128 KB。"); }

        if (string.IsNullOrWhiteSpace(lyrics) || lyrics.Contains('\0') || lyrics.Length > LocalTracks.MaxLyricLength)
            throw new InvalidDataException("歌词文件为空、格式无效或超过 32000 个字符。");
        reader.BodyLengthLimit = null; // The audio stream has its own 300 MB limit, regardless of multipart overhead.
        var audio = await reader.ReadNextSectionAsync(cancellationToken);
        if (!IsField(audio, "audio")) throw new InvalidDataException("未找到与歌词一起上传的音频文件。");
        return (audio!.Body, lyrics);
    }

    private static bool IsField(MultipartSection? section, string name) =>
        ContentDispositionHeaderValue.TryParse(section?.ContentDisposition, out var disposition)
        && disposition.DispositionType.Equals("form-data", StringComparison.OrdinalIgnoreCase)
        && HeaderUtilities.RemoveQuotes(disposition.Name).Equals(name, StringComparison.Ordinal);

    // The temporary playback ID also lets the existing standalone audio helper read the stream without browser cookies.
    [AllowAnonymous, AcceptVerbs("GET", "HEAD", Route = "{id}/audio/{playbackId}")]
    public Task<IActionResult> Audio(string id, string playbackId, CancellationToken cancellationToken) {
        if(_room.CanStreamLocalTrack(id,playbackId))return Media(id,false,cancellationToken);
        if(_room.Studio.StreamId(id,playbackId) is {} track && _room.ForMatching(playbackId)!=null &&
           HttpContext.RequestServices.GetRequiredService<LibraryIndex>().Resolve(track) is {} path){
            Response.Headers.CacheControl="private,no-store";Response.Headers.XContentTypeOptions="nosniff";
            var type=Path.GetExtension(path).ToLowerInvariant() switch{".mp3"=>"audio/mpeg",".m4a"=>"audio/mp4",".ogg"=>"audio/ogg",".opus"=>"audio/ogg",".wav"=>"audio/wav",_=>"audio/flac"};
            return Task.FromResult<IActionResult>(PhysicalFile(path,type,enableRangeProcessing:true));
        }
        return Task.FromResult<IActionResult>(NotFound());
    }

    [Authorize, HttpGet("{id}/cover")]
    public Task<IActionResult> Cover(string id, CancellationToken cancellationToken) => Media(id, true, cancellationToken);

    private async Task<IActionResult> Media(string id, bool cover, CancellationToken cancellationToken)
    {
        try
        {
            var entry = await _tracks.ReadAsync(id, cancellationToken);
            var (stream, type) = _tracks.OpenMedia(entry, cover);
            Response.Headers.CacheControl = cover ? "private, max-age=3600" : "private, no-store";
            Response.Headers.XContentTypeOptions = "nosniff";
            return File(stream, type, enableRangeProcessing: !cover);
        }
        catch (FileNotFoundException) { return NotFound(); }
        catch (DirectoryNotFoundException) { return NotFound(); }
    }
}

// Keep MVC from buffering multipart data before the upload action can stream it.
[AttributeUsage(AttributeTargets.Method)]
internal sealed class SkipFormValueModelBindingAttribute : Attribute, IResourceFilter
{
    public void OnResourceExecuting(ResourceExecutingContext context)
    {
        context.ValueProviderFactories.RemoveType<FormValueProviderFactory>();
        context.ValueProviderFactories.RemoveType<FormFileValueProviderFactory>();
        context.ValueProviderFactories.RemoveType<JQueryFormValueProviderFactory>();
    }

    public void OnResourceExecuted(ResourceExecutedContext context) { }
}
