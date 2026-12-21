using System.Text.Json;
using System.Threading.Channels;

namespace MusicParty.Audio;

// A paired browser owns the display only while its response stream is alive.
// The helper never receives an audio URL, album URL, or credentials for the room.
internal sealed record MiniFrame(string Session, string Track, string Title, string Artist, string Lyric,
    bool Playing, bool CanPause, bool CanSkip, bool CanHeart, bool Liked, byte[]? Cover = null,
    bool ShowBar = true, bool SystemMedia = false, bool VolumeLink = false,
    double Position = 0, double Duration = 0, int? VolumePercent = null)
{
    public const int CoverSize = 48;
    public bool Valid => Session is { Length: 32 } && Session.All(char.IsAsciiHexDigit)
        && Track is { Length: <= 64 } && Title is { Length: <= 180 }
        && Artist is { Length: <= 160 } && Lyric is { Length: <= 240 }
        && (Cover == null || Cover.Length == CoverSize * CoverSize * 3)
        && (VolumePercent is null or >= 0 and <= 100)
        && double.IsFinite(Position) && Position is >= 0 and <= 86400
        && double.IsFinite(Duration) && Duration is >= 0 and <= 86400;
}

internal sealed class TaskbarBridge
{
    private sealed class Connection(string origin, string session)
    {
        internal readonly string Origin = origin;
        internal readonly string Session = session;
        internal readonly Channel<object> Events = Channel.CreateBounded<object>(new BoundedChannelOptions(8)
        {
            FullMode = BoundedChannelFullMode.DropOldest, SingleReader = true
        });
    }

    private readonly object _lock = new();
    private Connection? _current;
    private MiniFrame? _frame;
    private string? _placement;
    private long _lastClick;
    private bool? _mediaEnabled;
    public MiniFrame? Frame { get { lock (_lock) return _frame; } }

    public bool AllowsVolume(string? session)
    {
        lock (_lock)
            return _current?.Origin == AudioHost.LocalRoomOrigin && _frame is { VolumeLink: true }
                && _current.Session == session && _frame.Session == session;
    }

    public void Disconnect(string? origin = null)
    {
        lock (_lock)
        {
            if (origin != null && _current?.Origin != origin) return;
            _current?.Events.Writer.TryComplete();
            _current = null;
            _frame = null;
            _placement = null;
            _mediaEnabled = null;
        }
    }

    public bool Publish(string origin, MiniFrame frame)
    {
        lock (_lock)
        {
            if (!frame.Valid || _current == null || _current.Origin != origin || _current.Session != frame.Session) return false;
            _frame = frame.Cover == null && _frame?.Track == frame.Track
                ? frame with { Cover = _frame.Cover } : frame;
            return true;
        }
    }

    public void Placement(MiniFrame frame, bool visible)
    {
        lock (_lock)
        {
            var status = visible ? "shown" : "waiting";
            if (_current == null || !ReferenceEquals(frame, _frame) || _placement == status) return;
            _placement = status;
            _current.Events.Writer.TryWrite(new { status });
        }
    }

    public void MediaReady(bool ready)
    {
        lock (_lock)
        {
            if (_current == null || _mediaEnabled == ready) return;
            _mediaEnabled = ready;
            _current.Events.Writer.TryWrite(new { status = ready ? "mediaReady" : "mediaOff" });
        }
    }

    public bool Click(MiniFrame frame, string action)
    {
        lock (_lock)
        {
            // A lyric change during a click is harmless. A new player/track, rights
            // change or a play/pause transition must not receive an old click.
            if (_current == null || _frame == null || _frame.Session != frame.Session ||
                _frame.Track != frame.Track || _frame.Playing != frame.Playing || _frame.CanSkip != frame.CanSkip ||
                _frame.CanPause != frame.CanPause || _frame.CanHeart != frame.CanHeart || _frame.Liked != frame.Liked)
                return false;
            if (!(action switch
            {
                "pause" => frame.CanPause,
                "next" => frame.CanSkip,
                "heart" => frame.CanHeart && !frame.Liked,
                "volumeUp" or "volumeDown" => frame.VolumeLink && _frame.VolumeLink && _current.Origin == AudioHost.LocalRoomOrigin,
                "hide" => true,
                _ => false
            })) return false;
            var now = Environment.TickCount64;
            if (action != "hide" && now - _lastClick < (action is "volumeUp" or "volumeDown" ? 205 : 350)) return false;
            _lastClick = now;
            return _current.Events.Writer.TryWrite(new { action, track = frame.Track, at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() });
        }
    }

    public async Task StreamAsync(HttpContext context, MiniFrame frame, Func<bool> authorized)
    {
        var origin = context.Request.Headers.Origin.ToString();
        var connection = new Connection(origin, frame.Session);
        lock (_lock)
        {
            if (!frame.Valid) { context.Response.StatusCode = 400; return; }
            if (_current != null) { context.Response.StatusCode = 409; return; }
            _current = connection;
        }
        try
        {
            // A code reset can race the initial request's body read.
            if (!authorized() || !Publish(origin, frame)) { context.Response.StatusCode = 401; return; }
            var token = context.RequestAborted;
            context.Response.ContentType = "application/x-ndjson";
            context.Features.Get<Microsoft.AspNetCore.Http.Features.IHttpResponseBodyFeature>()?.DisableBuffering();
            await Send(new { status = "connected" });
            var reader = connection.Events.Reader;
            var next = reader.WaitToReadAsync(token).AsTask();
            using var timer = new PeriodicTimer(TimeSpan.FromSeconds(12));
            var heartbeat = timer.WaitForNextTickAsync(token).AsTask();
            while (!token.IsCancellationRequested)
            {
                if (await Task.WhenAny(next, heartbeat) == next)
                {
                    if (!await next) break;
                    while (reader.TryRead(out var item)) await Send(item);
                    next = reader.WaitToReadAsync(token).AsTask();
                }
                else
                {
                    if (!await heartbeat) break;
                    await Send(new { status = "ping" });
                    heartbeat = timer.WaitForNextTickAsync(token).AsTask();
                }
            }

            async Task Send(object value)
            {
                await context.Response.WriteAsync(JsonSerializer.Serialize(value) + "\n", token);
                await context.Response.Body.FlushAsync(token);
            }
        }
        catch (OperationCanceledException) { }
        catch (IOException) { }
        finally
        {
            lock (_lock)
                if (ReferenceEquals(_current, connection)) Disconnect();
        }
    }
}
