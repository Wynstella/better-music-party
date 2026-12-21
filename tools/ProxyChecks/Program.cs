using System.Net;
using System.Net.Http.Headers;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using MusicParty;

var deadline = TimeSpan.FromSeconds(8);
var fixtures = new FakeOrigin();
await using var origin = BuildApp(app => app.Run(fixtures.RespondAsync));
await origin.StartAsync();
await using var proxy = BuildApp(app =>
{
    app.UseMusicProxy();
    app.Run(context =>
    {
        context.Response.StatusCode = StatusCodes.Status204NoContent;
        return Task.CompletedTask;
    });
});
await proxy.StartAsync();
using var client = new HttpClient(new SocketsHttpHandler { UseProxy = false, MaxResponseDrainSize = 0 })
{
    BaseAddress = AddressOf(proxy),
    Timeout = deadline
};
var originUri = AddressOf(origin);
var groups = 0;

MusicProxyRequest NewPlayback(string path) =>
    new(new Uri(originUri, path).AbsoluteUri, "audio/mp4", new Uri(originUri, "/referrer").AbsoluteUri, "ProxyChecks/1.0");

async Task<MusicProxyRequest> StartAsync(string path)
{
    var request = NewPlayback(path);
    await MusicProxyMiddleware.StartProxyAsync(request).WaitAsync(deadline);
    return request;
}

async Task<HttpResponseMessage> SendAsync(string path, string? range = null, HttpMethod? method = null)
{
    using var request = new HttpRequestMessage(method ?? HttpMethod.Get, path);
    if (range is not null)
        request.Headers.TryAddWithoutValidation("Range", range);
    return await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead);
}

async Task CheckAudioAsync(string path, string? range, HttpStatusCode status, string payload, string? contentRange = null)
{
    using var response = await SendAsync(path, range);
    Equal(status, response.StatusCode, range ?? path);
    Equal(contentRange, response.Content.Headers.ContentRange?.ToString(), "Content-Range");
    Equal(payload, await response.Content.ReadAsStringAsync().WaitAsync(deadline), "body");
    Equal("audio/mp4", response.Content.Headers.ContentType?.MediaType, "Content-Type");
    Equal(true, response.Headers.CacheControl?.NoStore, "Cache-Control");
    if (status == HttpStatusCode.PartialContent)
        Equal((long?)payload.Length, response.Content.Headers.ContentLength, "partial content length");
}

async Task CheckStatusAsync(string path, HttpStatusCode status, string? range = null, string? contentRange = null)
{
    using var response = await SendAsync(path, range);
    Equal(status, response.StatusCode, range ?? path);
    Equal(contentRange, response.Content.Headers.ContentRange?.ToString(), "error Content-Range");
    Equal("", await response.Content.ReadAsStringAsync().WaitAsync(deadline), "empty response");
}

async Task<(HttpResponseMessage Response, Stream Body)> ReadPrefixAsync(MusicProxyRequest playback)
{
    var response = await SendAsync(playback.ProxyUrl);
    try
    {
        Equal(HttpStatusCode.OK, response.StatusCode, "slow stream status");
        Equal((long?)FakeOrigin.LargeLength, response.Content.Headers.ContentLength, "large advertised length");
        var body = await response.Content.ReadAsStreamAsync();
        var buffer = new byte[1];
        using var timeout = new CancellationTokenSource(deadline);
        await body.ReadExactlyAsync(buffer, timeout.Token);
        Equal((byte)'a', buffer[0], "first byte before origin completes");
        return (response, body);
    }
    catch
    {
        response.Dispose();
        throw;
    }
}

async Task CheckTruncatedAsync(Stream body)
{
    using var timeout = new CancellationTokenSource(deadline);
    await ThrowsAsync<IOException>(() => body.CopyToAsync(Stream.Null, timeout.Token),
        "truncated body must fail");
}

await CheckStatusAsync("/unrelated", HttpStatusCode.NoContent);
await CheckStatusAsync("/musicproxy?timestamp=0", HttpStatusCode.NotFound);
var original = await StartAsync("/known");
await CheckAudioAsync(original.ProxyUrl, null, HttpStatusCode.OK, "abcdefghij");
await CheckAudioAsync(original.ProxyUrl, "bytes=2-4", HttpStatusCode.PartialContent, "cde", "bytes 2-4/10");
await CheckAudioAsync(original.ProxyUrl, "bytes=6-", HttpStatusCode.PartialContent, "ghij", "bytes 6-9/10");
await CheckAudioAsync(original.ProxyUrl, "bytes=-3", HttpStatusCode.PartialContent, "hij", "bytes 7-9/10");
await CheckAudioAsync(original.ProxyUrl, "bytes=-99", HttpStatusCode.PartialContent, "abcdefghij", "bytes 0-9/10");
await CheckAudioAsync(original.ProxyUrl, "bytes=8-99", HttpStatusCode.PartialContent, "ij", "bytes 8-9/10");
Equal("ProxyChecks/1.0", fixtures.LastAgent, "upstream user agent");
Equal(original.Referer, fixtures.LastReferer, "upstream referer");
using (var head = await SendAsync(original.ProxyUrl, "bytes=2-3", HttpMethod.Head))
{
    Equal(HttpStatusCode.OK, head.StatusCode, "HEAD status");
    Equal((long?)10, head.Content.Headers.ContentLength, "HEAD length");
    Equal(null, head.Content.Headers.ContentRange, "HEAD ignores Range");
    Equal("", await head.Content.ReadAsStringAsync(), "HEAD body");
}
using (var post = await SendAsync(original.ProxyUrl, method: HttpMethod.Post))
    Equal(HttpStatusCode.MethodNotAllowed, post.StatusCode, "POST status");
groups++;

var beforeInvalid = fixtures.RequestCount;
foreach (var invalid in new[] { "items=1-3", "bytes=bad", "bytes=5-2", "bytes=-0",
    "bytes=0-1,4-5", "bytes=1-2,", "bytes=9223372036854775808-" })
    await CheckStatusAsync(original.ProxyUrl, HttpStatusCode.RequestedRangeNotSatisfiable, invalid, "bytes */10");
Equal(beforeInvalid, fixtures.RequestCount, "invalid ranges never reach the origin");
await CheckStatusAsync(original.ProxyUrl, HttpStatusCode.RequestedRangeNotSatisfiable, "bytes=10-", "bytes */10");
await CheckStatusAsync(original.ProxyUrl, HttpStatusCode.RequestedRangeNotSatisfiable, "bytes=9223372036854775807-", "bytes */10");
var empty = await StartAsync("/empty");
await CheckAudioAsync(empty.ProxyUrl, null, HttpStatusCode.OK, "");
await CheckStatusAsync(empty.ProxyUrl, HttpStatusCode.RequestedRangeNotSatisfiable, "bytes=-1", "bytes */0");
groups++;

var ignored = await StartAsync("/ignore");
await CheckAudioAsync(ignored.ProxyUrl, "bytes=2-4", HttpStatusCode.PartialContent, "cde", "bytes 2-4/10");
await CheckAudioAsync(ignored.ProxyUrl, "bytes=-2", HttpStatusCode.PartialContent, "ij", "bytes 8-9/10");
await CheckStatusAsync(ignored.ProxyUrl, HttpStatusCode.RequestedRangeNotSatisfiable, "bytes=20-", "bytes */10");
var chunked = await StartAsync("/chunked");
await CheckAudioAsync(chunked.ProxyUrl, null, HttpStatusCode.OK, "abcdefghij");
await CheckAudioAsync(chunked.ProxyUrl, "bytes=2-4", HttpStatusCode.OK, "abcdefghij");
groups++;

var failedStartup = NewPlayback("/failed-start");
await ThrowsAsync<HttpRequestException>(() => MusicProxyMiddleware.StartProxyAsync(failedStartup).WaitAsync(deadline),
    "startup failure");
await CheckStatusAsync(failedStartup.ProxyUrl, HttpStatusCode.NotFound);
var originError = await StartAsync("/error");
await CheckStatusAsync(originError.ProxyUrl, HttpStatusCode.BadGateway);
var wrongPartial = await StartAsync("/wrong-partial");
await CheckStatusAsync(wrongPartial.ProxyUrl, HttpStatusCode.BadGateway, "bytes=2-3");
var truncated = await StartAsync("/truncated");
var interrupted = await ReadPrefixAsync(truncated);
using (interrupted.Response)
{
    fixtures.Truncated.Release.TrySetResult();
    await CheckTruncatedAsync(interrupted.Body);
}
groups++;

var slow = await StartAsync("/replace");
var oldStream = await ReadPrefixAsync(slow);
using (oldStream.Response)
{
    var replacement = await StartAsync("/known");
    await fixtures.Replaced.Cancelled.Task.WaitAsync(deadline);
    await CheckTruncatedAsync(oldStream.Body);
    await CheckStatusAsync(slow.ProxyUrl, HttpStatusCode.NotFound);
    MusicProxyMiddleware.StopProxy(slow.ProxyUrl);
    await CheckAudioAsync(replacement.ProxyUrl, null, HttpStatusCode.OK, "abcdefghij");
}
groups++;

var playing = await StartAsync("/known");
var prepared = NewPlayback("/known");
await MusicProxyMiddleware.PrepareProxyAsync(prepared, CancellationToken.None);
await CheckAudioAsync(playing.ProxyUrl, "bytes=0-1", HttpStatusCode.PartialContent, "ab", "bytes 0-1/10");
await CheckAudioAsync(prepared.ProxyUrl, "bytes=2-4", HttpStatusCode.PartialContent, "cde", "bytes 2-4/10");
var discarded = NewPlayback("/known");
await MusicProxyMiddleware.PrepareProxyAsync(discarded, CancellationToken.None);
await CheckStatusAsync(prepared.ProxyUrl, HttpStatusCode.NotFound);
Equal(true, MusicProxyMiddleware.PromoteProxy(discarded.ProxyUrl), "promote prepared audio");
MusicProxyMiddleware.StopPreparedProxy(discarded.ProxyUrl);
await CheckStatusAsync(playing.ProxyUrl, HttpStatusCode.NotFound);
await CheckAudioAsync(discarded.ProxyUrl, null, HttpStatusCode.OK, "abcdefghij");
groups++;

var disconnect = await StartAsync("/disconnect");
var disconnected = await ReadPrefixAsync(disconnect);
disconnected.Response.Dispose();
await fixtures.Disconnected.Cancelled.Task.WaitAsync(deadline);
await CheckAudioAsync(disconnect.ProxyUrl, "bytes=2-3", HttpStatusCode.PartialContent, "cd", "bytes 2-3/10");
var stopped = await StartAsync("/stop");
var stoppedStream = await ReadPrefixAsync(stopped);
using (stoppedStream.Response)
{
    MusicProxyMiddleware.StopProxy(stopped.ProxyUrl);
    await fixtures.Stopped.Cancelled.Task.WaitAsync(deadline);
    await CheckTruncatedAsync(stoppedStream.Body);
}
await CheckStatusAsync(stopped.ProxyUrl, HttpStatusCode.NotFound);
groups++;

var pending = NewPlayback("/pending-start");
var startup = MusicProxyMiddleware.StartProxyAsync(pending);
await fixtures.Pending.Entered.Task.WaitAsync(deadline);
var shutdown = await StartAsync("/shutdown");
await ThrowsAsync<OperationCanceledException>(() => startup.WaitAsync(deadline), "superseded startup");
await fixtures.Pending.Cancelled.Task.WaitAsync(deadline);
await CheckStatusAsync(pending.ProxyUrl, HttpStatusCode.NotFound);
var shutdownStream = await ReadPrefixAsync(shutdown);
using (shutdownStream.Response)
{
    await proxy.StopAsync().WaitAsync(deadline);
    await fixtures.Shutdown.Cancelled.Task.WaitAsync(deadline);
    await CheckTruncatedAsync(shutdownStream.Body);
}
await origin.StopAsync().WaitAsync(deadline);
groups++;

Console.WriteLine($"Proxy checks passed ({groups} groups, loopback HTTP only).");

static WebApplication BuildApp(Action<WebApplication> configure)
{
    var builder = WebApplication.CreateSlimBuilder();
    builder.Logging.ClearProviders();
    builder.WebHost.ConfigureKestrel(kestrel => kestrel.Listen(IPAddress.Loopback, 0));
    var app = builder.Build();
    configure(app);
    return app;
}

static Uri AddressOf(WebApplication app) =>
    new(app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single());

static void Equal<T>(T expected, T actual, string check)
{
    if (!EqualityComparer<T>.Default.Equals(expected, actual))
        throw new InvalidOperationException($"{check}: expected {expected}, got {actual}");
}

static async Task ThrowsAsync<T>(Func<Task> action, string check) where T : Exception
{
    try
    {
        await action();
    }
    catch (T)
    {
        return;
    }

    throw new InvalidOperationException($"{check}: expected {typeof(T).Name}");
}

internal sealed class FakeOrigin
{
    public const long LargeLength = 5L * 1024 * 1024 * 1024;
    private static readonly byte[] Audio = "abcdefghij"u8.ToArray();
    private int _requestCount;

    public string? LastAgent { get; private set; }
    public string? LastReferer { get; private set; }
    public int RequestCount => Volatile.Read(ref _requestCount);
    public Stall Replaced { get; } = new();
    public Stall Disconnected { get; } = new();
    public Stall Stopped { get; } = new();
    public Stall Pending { get; } = new();
    public Stall Truncated { get; } = new();
    public Stall Shutdown { get; } = new();

    public async Task RespondAsync(HttpContext context)
    {
        Interlocked.Increment(ref _requestCount);
        LastAgent = context.Request.Headers.UserAgent;
        LastReferer = context.Request.Headers.Referer;
        var response = context.Response;
        var route = context.Request.Path.Value;
        var rangeValue = context.Request.Headers.Range.ToString();
        var isProbe = rangeValue == "bytes=0-0";
        var slow = route switch
        {
            "/replace" => Replaced,
            "/disconnect" => Disconnected,
            "/stop" => Stopped,
            "/shutdown" => Shutdown,
            "/truncated" => Truncated,
            _ => null
        };

        if (route == "/pending-start")
        {
            await Pending.WaitAsync(context);
            return;
        }

        if (route == "/failed-start" || (route == "/error" && !isProbe))
        {
            response.StatusCode = StatusCodes.Status503ServiceUnavailable;
            return;
        }

        if (route == "/empty")
        {
            if (rangeValue.Length > 0)
                Unsatisfiable(response, 0);
            else
                response.ContentLength = 0;
            return;
        }

        if (route == "/chunked")
        {
            await response.StartAsync();
            await response.Body.WriteAsync(Audio);
            return;
        }

        if (HttpMethods.IsHead(context.Request.Method))
        {
            response.ContentLength = Audio.Length;
            return;
        }

        if (slow is not null && rangeValue.Length == 0)
        {
            response.ContentLength = LargeLength;
            await response.Body.WriteAsync(Audio.AsMemory(0, 1));
            await response.Body.FlushAsync();
            await slow.WaitAsync(context);
            return;
        }

        if (route == "/wrong-partial" && !isProbe)
        {
            await PartialAsync(response, 3, 4, Audio.Length);
            return;
        }

        if (route != "/ignore" && RangeHeaderValue.TryParse(rangeValue, out var range))
        {
            var length = slow is not null && isProbe ? LargeLength : Audio.Length;
            var item = range.Ranges.Single();
            var start = item.From ?? Math.Max(0, length - item.To!.Value);
            var end = Math.Min(length - 1, item.From is null ? length - 1 : item.To ?? length - 1);
            if (start > end)
                Unsatisfiable(response, length);
            else
                await PartialAsync(response, (int)start, (int)end, length);
            return;
        }

        response.ContentLength = Audio.Length;
        await response.Body.WriteAsync(Audio);
    }

    private static void Unsatisfiable(HttpResponse response, long length)
    {
        response.StatusCode = StatusCodes.Status416RangeNotSatisfiable;
        response.Headers.ContentRange = FormattableString.Invariant($"bytes */{length}");
        response.ContentLength = 0;
    }

    private static async Task PartialAsync(HttpResponse response, int start, int end, long length)
    {
        response.StatusCode = StatusCodes.Status206PartialContent;
        response.Headers.ContentRange = FormattableString.Invariant($"bytes {start}-{end}/{length}");
        response.ContentLength = end - start + 1;
        await response.Body.WriteAsync(Audio.AsMemory(start, end - start + 1));
    }

    internal sealed class Stall
    {
        public TaskCompletionSource Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Cancelled { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public async Task WaitAsync(HttpContext context)
        {
            Entered.TrySetResult();
            try
            {
                await Release.Task.WaitAsync(context.RequestAborted);
                context.Abort();
            }
            catch (OperationCanceledException)
            {
                Cancelled.TrySetResult();
            }
        }
    }
}
