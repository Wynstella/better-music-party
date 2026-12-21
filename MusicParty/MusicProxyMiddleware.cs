using System.Buffers;
using System.Net;
using System.Net.Http.Headers;
using Microsoft.Extensions.Hosting;

namespace MusicParty;

public class MusicProxyMiddleware
{
    private const string ProxyPath = "/musicproxy";
    private const int BufferSize = 64 * 1024;
    private static readonly TimeSpan ReadTimeout = TimeSpan.FromSeconds(30);
    private static readonly HttpClient Http = new(new SocketsHttpHandler
    {
        UseCookies = false,
        MaxResponseDrainSize = 0
    })
    {
        Timeout = TimeSpan.FromSeconds(15)
    };
    private static readonly SemaphoreSlim StreamSlots = new(64);
    private static readonly object SessionGate = new();
    private static ProxySession? _current;
    private static ProxySession? _prepared;
    private readonly RequestDelegate _next;

    public MusicProxyMiddleware(RequestDelegate next)
    {
        _next = next;
    }

    public async Task InvokeAsync(HttpContext context)
    {
        var request = context.Request;
        if (!request.Path.StartsWithSegments(ProxyPath))
        {
            await _next(context);
            return;
        }

        var response = context.Response;
        response.Headers.CacheControl = "no-store";
        ProxySession session;
        CancellationTokenSource cancellation;
        lock (SessionGate)
        {
            var selected = _current?.Request.ProxyUrl == request.Path.Value ? _current
                : _prepared?.Request.ProxyUrl == request.Path.Value ? _prepared : null;
            if (selected is not { Ready: true })
            {
                response.StatusCode = StatusCodes.Status404NotFound;
                return;
            }

            session = selected;
            cancellation = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted, session.Lifetime.Token);
        }

        using var requestCancellation = cancellation;
        var isHead = HttpMethods.IsHead(request.Method);
        if (!HttpMethods.IsGet(request.Method) && !isHead)
        {
            response.StatusCode = StatusCodes.Status405MethodNotAllowed;
            response.Headers.Allow = "GET, HEAD";
            return;
        }

        RangeHeaderValue? range = null;
        if (!isHead && request.Headers.TryGetValue("Range", out var ranges))
        {
            if (ranges.Count != 1 || ranges[0] is not { } value || value.Contains(',') ||
                !RangeHeaderValue.TryParse(value, out range) ||
                !range.Unit.Equals("bytes", StringComparison.OrdinalIgnoreCase) ||
                range.Ranges.Count != 1 || range.Ranges.Single() is { From: null, To: 0 })
            {
                WriteUnsatisfiable(response, session.Length);
                return;
            }
        }

        if (!StreamSlots.Wait(0))
        {
            response.StatusCode = StatusCodes.Status503ServiceUnavailable;
            return;
        }

        try
        {
            await ServeAsync(context, session.Request, isHead, range, cancellation.Token);
        }
        catch (Exception ex) when (ex is HttpRequestException or IOException or OperationCanceledException)
        {
            if (cancellation.IsCancellationRequested || response.HasStarted)
                context.Abort();
            else
            {
                response.ContentType = null;
                response.ContentLength = 0;
                response.Headers.Remove("Content-Range");
                response.Headers.Remove("Content-Encoding");
                response.StatusCode = StatusCodes.Status502BadGateway;
            }
        }
        finally
        {
            StreamSlots.Release();
        }
    }

    public static Task StartProxyAsync(MusicProxyRequest req) => OpenProxyAsync(req, false, CancellationToken.None);

    internal static Task PrepareProxyAsync(MusicProxyRequest req, CancellationToken token) => OpenProxyAsync(req, true, token);

    private static async Task OpenProxyAsync(MusicProxyRequest req, bool prepared, CancellationToken token)
    {
        var session = new ProxySession(req);
        ProxySession? previous;
        CancellationTokenSource startup;
        lock (SessionGate)
        {
            if (prepared) { previous = _prepared; _prepared = session; }
            else { previous = _current; _current = session; }
            startup = CancellationTokenSource.CreateLinkedTokenSource(session.Lifetime.Token, token);
        }

        using var startupCancellation = startup;
        try
        {
            Retire(previous);
            using var message = CreateUpstreamRequest(req, HttpMethod.Get, new RangeHeaderValue(0, 0));
            using var upstream = await Http.SendAsync(message, HttpCompletionOption.ResponseHeadersRead, startup.Token);
            var length = upstream.StatusCode switch
            {
                HttpStatusCode.OK => upstream.Content.Headers.ContentLength,
                HttpStatusCode.PartialContent => ReadPartialRange(upstream, message.Headers.Range!.Ranges.Single()).Length,
                HttpStatusCode.RequestedRangeNotSatisfiable when UnsatisfiableLength(upstream) == 0 => 0,
                _ => throw new HttpRequestException("The audio origin rejected the playback probe.")
            };

            lock (SessionGate)
            {
                if ((prepared ? _prepared : _current) != session || startup.IsCancellationRequested)
                    throw new OperationCanceledException("The proxy playback ended during startup.");

                session.Length = length;
                session.Ready = true;
            }
        }
        catch
        {
            StopSession(req.ProxyUrl, session, prepared);
            throw;
        }
    }

    public static void StopProxy(string proxyUrl) => StopSession(proxyUrl);

    internal static void StopPreparedProxy(string proxyUrl) => StopSession(proxyUrl, prepared: true);

    internal static bool PromoteProxy(string proxyUrl)
    {
        ProxySession? previous;
        lock (SessionGate)
        {
            if (_prepared is not { Ready: true } candidate || candidate.Request.ProxyUrl != proxyUrl) return false;
            previous = _current;
            _current = candidate;
            _prepared = null;
        }
        Retire(previous);
        return true;
    }

    internal static void StopAll()
    {
        StopSession(null, prepared: true);
        StopSession(null);
    }

    private static void StopSession(string? proxyUrl, ProxySession? expected = null, bool prepared = false)
    {
        ProxySession? session;
        lock (SessionGate)
        {
            session = prepared ? _prepared : _current;
            if (session is null || (proxyUrl is not null && session.Request.ProxyUrl != proxyUrl) ||
                (expected is not null && session != expected))
                return;

            if (prepared) _prepared = null;
            else _current = null;
        }

        Retire(session);
    }

    private static void Retire(ProxySession? session)
    {
        if (session is null)
            return;

        using var lifetime = session.Lifetime;
        lifetime.Cancel();
    }

    private static HttpRequestMessage CreateUpstreamRequest(MusicProxyRequest request, HttpMethod method, RangeHeaderValue? range)
    {
        if (!Uri.TryCreate(request.Url, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
            throw new HttpRequestException("The audio origin URL is invalid.");

        var message = new HttpRequestMessage(method, uri);
        message.Headers.Range = range;
        message.Headers.AcceptEncoding.ParseAdd("identity");
        message.Headers.UserAgent.TryParseAdd(request.UserAgent ?? "Mozilla/5.0");
        if (Uri.TryCreate(request.Referer, UriKind.Absolute, out var referer))
            message.Headers.Referrer = referer;

        return message;
    }

    private static async Task ServeAsync(HttpContext context, MusicProxyRequest request, bool isHead,
        RangeHeaderValue? range, CancellationToken cancellationToken)
    {
        using var message = CreateUpstreamRequest(request, isHead ? HttpMethod.Head : HttpMethod.Get, range);
        using var upstream = await Http.SendAsync(message, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
        var response = context.Response;
        var requestedRange = range?.Ranges.Single();
        if (upstream.StatusCode == HttpStatusCode.RequestedRangeNotSatisfiable && requestedRange is not null)
        {
            WriteUnsatisfiable(response, UnsatisfiableLength(upstream));
            return;
        }

        var length = upstream.Content.Headers.ContentLength;
        long skip = 0;
        ContentRangeHeaderValue? partial = null;
        switch (upstream.StatusCode)
        {
            case HttpStatusCode.PartialContent when requestedRange is not null:
                partial = ReadPartialRange(upstream, requestedRange);
                length = partial.To!.Value - partial.From!.Value + 1;
                break;
            case HttpStatusCode.OK:
                // An origin may ignore Range. A known complete length lets us serve it ourselves.
                if (requestedRange is not null && length is { } total)
                {
                    if (!TryResolveRange(requestedRange, total, out var start, out var end))
                    {
                        WriteUnsatisfiable(response, total);
                        return;
                    }

                    partial = new ContentRangeHeaderValue(start, end, total);
                    skip = start;
                    length = end - start + 1;
                }
                break;
            default:
                throw new HttpRequestException("The audio origin returned an unexpected status.");
        }

        cancellationToken.ThrowIfCancellationRequested();
        if (partial is not null || length.HasValue || upstream.Headers.AcceptRanges.Contains("bytes", StringComparer.OrdinalIgnoreCase))
            response.Headers.AcceptRanges = "bytes";

        if (partial is not null)
        {
            response.StatusCode = StatusCodes.Status206PartialContent;
            response.Headers.ContentRange = partial.ToString();
        }

        response.ContentLength = length;
        response.ContentType = request.MimeType;
        if (upstream.Content.Headers.ContentEncoding.Count > 0)
            response.Headers.ContentEncoding = upstream.Content.Headers.ContentEncoding.ToArray();

        if (!isHead && length != 0)
        {
            await using var body = await upstream.Content.ReadAsStreamAsync(cancellationToken);
            await CopyAsync(body, response.Body, skip, length, cancellationToken);
        }
    }

    private static ContentRangeHeaderValue ReadPartialRange(HttpResponseMessage response, RangeItemHeaderValue request)
    {
        var range = response.Content.Headers.ContentRange;
        if (range is null || !range.Unit.Equals("bytes", StringComparison.OrdinalIgnoreCase) ||
            range.From is not { } start || range.To is not { } end || start < 0 || end < start ||
            end - start == long.MaxValue)
            throw new HttpRequestException("The audio origin returned an invalid Content-Range.");

        var count = end - start + 1;
        var matchesRequest = range.Length is { } total
            ? TryResolveRange(request, total, out var first, out var last) && start == first && end <= last
            : request.From is { } from
                ? start == from && end <= (request.To ?? long.MaxValue)
                : count <= request.To!.Value;
        if (!matchesRequest || (response.Content.Headers.ContentLength is { } length && length != count))
            throw new HttpRequestException("The audio origin returned a mismatched range.");

        return range;
    }

    private static bool TryResolveRange(RangeItemHeaderValue range, long total, out long start, out long end)
    {
        start = range.From ?? Math.Max(0, total - range.To!.Value);
        end = Math.Min(total - 1, range.From is null ? total - 1 : range.To ?? total - 1);
        return start <= end;
    }

    private static long? UnsatisfiableLength(HttpResponseMessage upstream)
    {
        var range = upstream.Content.Headers.ContentRange;
        return range is { HasRange: false } && range.Unit.Equals("bytes", StringComparison.OrdinalIgnoreCase)
            ? range.Length
            : null;
    }

    private static void WriteUnsatisfiable(HttpResponse response, long? length)
    {
        response.StatusCode = StatusCodes.Status416RangeNotSatisfiable;
        response.ContentLength = 0;
        response.Headers.AcceptRanges = "bytes";
        if (length.HasValue)
            response.Headers.ContentRange = FormattableString.Invariant($"bytes */{length.Value}");
    }

    private static async Task CopyAsync(Stream upstream, Stream downstream, long skip, long? remaining,
        CancellationToken cancellationToken)
    {
        var buffer = ArrayPool<byte>.Shared.Rent(BufferSize);
        using var readDeadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        try
        {
            while (skip > 0 || remaining != 0)
            {
                var available = skip > 0 ? skip : remaining ?? BufferSize;
                readDeadline.CancelAfter(ReadTimeout);
                var read = await upstream.ReadAsync(buffer.AsMemory(0, (int)Math.Min(BufferSize, available)),
                    readDeadline.Token);
                readDeadline.CancelAfter(Timeout.InfiniteTimeSpan);
                if (read == 0)
                {
                    if (skip > 0 || remaining.HasValue)
                        throw new EndOfStreamException("The audio origin disconnected before the expected length.");

                    return;
                }

                if (skip > 0)
                    skip -= read;
                else
                {
                    await downstream.WriteAsync(buffer.AsMemory(0, read), cancellationToken);
                    remaining -= read;
                }
            }
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(buffer);
        }
    }

    private sealed class ProxySession
    {
        public ProxySession(MusicProxyRequest request) => Request = request;

        public MusicProxyRequest Request { get; }
        public CancellationTokenSource Lifetime { get; } = new();
        public bool Ready { get; set; }
        public long? Length { get; set; }
    }
}

public record MusicProxyRequest(string Url, string MimeType, string? Referer, string? UserAgent)
{
    public string ProxyUrl { get; } = $"/musicproxy/{Guid.NewGuid():N}";
}

public static class MusicProxyMiddlewareExtension
{
    public static IApplicationBuilder UseMusicProxy(this IApplicationBuilder builder)
    {
        builder.ApplicationServices.GetRequiredService<IHostApplicationLifetime>()
            .ApplicationStopping.Register(MusicProxyMiddleware.StopAll);
        return builder.UseMiddleware<MusicProxyMiddleware>();
    }
}
