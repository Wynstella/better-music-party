using System.Diagnostics;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;

namespace MusicParty.Audio;

internal sealed class AudioHost : IDisposable
{
    private readonly string _directory;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly MpvPlayer _player = new();
    internal TaskbarBridge Taskbar { get; } = new();
    private readonly CancellationTokenSource _shutdown = new();
    private readonly Dictionary<string, string> _tokens;
    private readonly object _pairLock = new();
    private WebApplication? _app;
    private Task? _watchdog;
    private string? _session;
    private string? _sessionOrigin;
    private string _selectedEndpoint = "auto";
    private long _lastHardwareStep;
    private DateTime _lastSync;
    private DateTime _attemptWindow;
    private int _attempts;
    private string? _localTicket;
    private DateTime _localTicketExpires;
    internal const string LocalRoomOrigin = "http://127.0.0.1:5000";
    public event Action? LocalPairingCompleted;
    public string PairCode { get; private set; } = NewCode();
    public string Message { get; private set; } = "等待网页连接";
    public string? MpvPath { get; private set; }

    public AudioHost(string directory)
    {
        _directory = directory;
        Directory.CreateDirectory(directory);
        _tokens = ReadTokens();
        var settings = Path.Combine(directory, "mpv-path.txt");
        MpvPath = MpvInstaller.Find(directory, File.Exists(settings) ? File.ReadAllText(settings) : null);
    }

    public async Task StartAsync(int port = 47836)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls($"http://127.0.0.1:{port}");
        builder.WebHost.ConfigureKestrel(options => options.Limits.MaxRequestBodySize = 16384);
        _app = builder.Build();
        _app.Use(async (context, next) =>
        {
            using var request = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted, _shutdown.Token);
            context.RequestAborted = request.Token;
            var origin = context.Request.Headers.Origin.ToString();
            if (context.Request.Host.Host != "127.0.0.1" || !ValidOrigin(origin)) { context.Response.StatusCode = 403; return; }
            context.Response.Headers.AccessControlAllowOrigin = origin;
            context.Response.Headers.Vary = "Origin";
            context.Response.Headers.CacheControl = "no-store";
            if (context.Request.Method == "OPTIONS")
            {
                context.Response.Headers.AccessControlAllowMethods = "GET, POST, OPTIONS";
                context.Response.Headers.AccessControlAllowHeaders = "Authorization, Content-Type";
                context.Response.Headers["Access-Control-Allow-Private-Network"] = "true";
                context.Response.StatusCode = 204; return;
            }
            if (context.Request.Path != "/v1/pair" && context.Request.Path != "/v1/health" && context.Request.Path != "/v1/local-pair")
            {
                if (!IsPaired(context)) { context.Response.StatusCode = 401; return; }
            }
            try { await next(context); }
            catch (OperationCanceledException) { if (!context.Response.HasStarted) context.Response.StatusCode = 408; }
            catch (Exception ex)
            {
                Message = ex is InvalidOperationException ? ex.Message : "音频助手操作失败，请检查网络、mpv 或输出设备。";
                if (!context.Response.HasStarted) { context.Response.StatusCode = 400; await context.Response.WriteAsJsonAsync(new { message = Message }); }
            }
        });
        _app.MapGet("/v1/health", () => new { protocol = 1, name = "BetterMusicParty.Audio", processId = Environment.ProcessId, taskbar = 2, mediaKeys = true, endpointVolume = true });
        _app.MapPost("/v1/endpoint", QueryEndpoint);
        _app.MapPost("/v1/taskbar/connect", async (HttpContext context, MiniFrame frame) =>
            await Taskbar.StreamAsync(context, frame, () => IsPaired(context)));
        _app.MapPost("/v1/taskbar/frame", (HttpContext context, MiniFrame frame) =>
        {
            if (!frame.Valid) return Results.BadRequest();
            return Taskbar.Publish(context.Request.Headers.Origin.ToString(), frame)
                ? Results.NoContent() : Results.Conflict();
        });
        _app.MapPost("/v1/local-pair", async (HttpContext context) =>
        {
            var request = await context.Request.ReadFromJsonAsync<LocalPairRequest>();
            lock (_pairLock)
            {
                if (context.Request.Headers.Origin.ToString() != LocalRoomOrigin || _localTicket is null
                    || DateTime.UtcNow > _localTicketExpires || request is null || !SecureEquals(request.Ticket, _localTicket))
                    return Results.BadRequest(new { message = "本机自动配对凭证已失效，请从托盘菜单重新打开房间。" });
                _localTicket = null;
                // Reuse the local token so reopening a second tab does not revoke an existing tab's session.
                if (!_tokens.TryGetValue(LocalRoomOrigin, out var token))
                {
                    token = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
                    _tokens[LocalRoomOrigin] = token; SaveTokens();
                }
                return Results.Ok(new { token });
            }
        });
        _app.MapPost("/v1/local-ready", (HttpContext context) =>
        {
            if (context.Request.Headers.Origin.ToString() != LocalRoomOrigin) return Results.StatusCode(403);
            Message = "本机网页已自动配对，助手正在托盘运行";
            LocalPairingCompleted?.Invoke();
            return Results.Ok(new { paired = true });
        });
        _app.MapPost("/v1/pair", async (HttpContext context) =>
        {
            var request = await context.Request.ReadFromJsonAsync<PairRequest>();
            lock (_pairLock)
            {
                if (DateTime.UtcNow - _attemptWindow > TimeSpan.FromMinutes(1)) { _attemptWindow = DateTime.UtcNow; _attempts = 0; }
                if (++_attempts > 6) return Results.Json(new { message = "配对尝试过多，请一分钟后再试。" }, statusCode: 429);
                if (request is null || !SecureEquals(request.Code, PairCode)) return Results.BadRequest(new { message = "配对码不正确，请查看本地音频助手窗口。" });
                var origin = context.Request.Headers.Origin.ToString();
                var token = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
                _tokens[origin] = token; SaveTokens(); PairCode = NewCode();
                Taskbar.Disconnect(origin);
                return Results.Ok(new { token });
            }
        });
        _app.MapGet("/v1/status", () => new { installed = MpvPath is not null, message = Message, running = _player.Running });
        _app.MapPost("/v1/install", async (HttpContext context) =>
        {
            await _gate.WaitAsync(context.RequestAborted);
            try
            {
                if (MpvPath is null) MpvPath = await MpvInstaller.InstallAsync(_directory, value => Message = value, _shutdown.Token);
                return Results.Ok(new { installed = true });
            }
            finally { _gate.Release(); }
        });
        _app.MapPost("/v1/devices", async (HttpContext context) =>
        {
            await _gate.WaitAsync(context.RequestAborted);
            try
            {
                // Query the active pipe without reconfiguring or releasing the DAC.
                if (_session is null)
                    await _player.EnsureAsync(RequireMpv(), "auto", false, context.RequestAborted);
                else if (!_player.Running)
                    throw new InvalidOperationException("mpv 已退出，请重新开启输出。");
                return Results.Ok(new { devices = await _player.DevicesAsync(context.RequestAborted) });
            }
            finally { if (_session is null) _player.Stop(); _gate.Release(); }
        });
        _app.MapPost("/v1/sync", async (HttpContext context) =>
        {
            var elapsed = Stopwatch.StartNew();
            var request = await context.Request.ReadFromJsonAsync<PlaybackRequest>() ?? throw new InvalidOperationException("播放请求为空。");
            var origin = context.Request.Headers.Origin.ToString();
            Validate(request, origin);
            await _gate.WaitAsync(context.RequestAborted);
            try
            {
                if (_session is not null && (_session != request.Session || _sessionOrigin != origin))
                    return Results.Json(new { message = "本机 mpv 已被另一个房间或标签页使用，请先在该页面关闭 mpv 输出。" }, statusCode: 409);
                _session = request.Session; _sessionOrigin = origin; _lastSync = DateTime.UtcNow;
                _selectedEndpoint = request.Device;
                await _player.EnsureAsync(RequireMpv(), request.Device, request.Exclusive, context.RequestAborted);
                var state = await _player.SyncAsync(request, elapsed, context.RequestAborted);
                _lastSync = DateTime.UtcNow;
                Message = state.Active ? "正在播放 · " + (request.Exclusive ? "WASAPI 独占" : "WASAPI 共享") : "已连接，等待下一首歌曲";
                return Results.Ok(state);
            }
            catch { _player.Stop(); _session = null; _sessionOrigin = null; throw; }
            finally { _gate.Release(); }
        });
        _app.MapPost("/v1/stop", async (HttpContext context) =>
        {
            var request = await context.Request.ReadFromJsonAsync<StopRequest>();
            await _gate.WaitAsync(context.RequestAborted);
            try
            {
                if (_session is not null && (_session != request?.Session || _sessionOrigin != context.Request.Headers.Origin.ToString()))
                    return Results.StatusCode(409);
                _player.Stop(); _session = null; _sessionOrigin = null; Message = "设备已释放，使用浏览器播放";
                return Results.Ok(new { stopped = true });
            }
            finally { _gate.Release(); }
        });
        await _app.StartAsync(_shutdown.Token);
        _watchdog = WatchdogAsync();
    }

    private async Task WatchdogAsync()
    {
        try
        {
            using var timer = new PeriodicTimer(TimeSpan.FromSeconds(5));
            while (await timer.WaitForNextTickAsync(_shutdown.Token).ConfigureAwait(false))
            {
                if (!await _gate.WaitAsync(0, _shutdown.Token)) continue;
                try
                {
                    if (_session is not null && DateTime.UtcNow - _lastSync > TimeSpan.FromMinutes(10))
                    { _player.Stop(); _session = null; _sessionOrigin = null; Message = "网页已断开，已释放音频设备"; }
                }
                finally { _gate.Release(); }
            }
        }
        catch (OperationCanceledException) { }
    }

    private sealed record EndpointRequest(string Device, int Direction = 0, string? Key = null, uint? Expected = null, string? Session = null);
    private async Task<IResult> QueryEndpoint(HttpContext context, EndpointRequest request)
    {
        // Only a paired local room may read endpoint details or send a relative step.
        if (context.Request.Headers.Origin.ToString() != LocalRoomOrigin) return Results.StatusCode(403);
        if (request.Device is not { Length: > 0 and <= 180 } || EndpointVolume.Normalize(request.Device) == null ||
            request.Direction is < -1 or > 1) return Results.BadRequest();
        await _gate.WaitAsync(context.RequestAborted);
        try
        {
            if (!IsPaired(context)) return Results.Unauthorized();
            if (_session == null ? request.Device != "auto" : _sessionOrigin != LocalRoomOrigin || request.Device != _selectedEndpoint)
                return Results.Conflict(new { message = "当前输出设备已变更，请刷新设备。" });
            if (request.Direction == 0) return Results.Ok(new { endpoint = EndpointVolume.Read(request.Device) });
            context.RequestAborted.ThrowIfCancellationRequested();
            if (!Taskbar.AllowsVolume(request.Session)) return Results.Conflict(new { message = "请在当前播放页开启音量联动。" });
            var now = Environment.TickCount64;
            if (now - _lastHardwareStep < 180) return Results.StatusCode(429);
            _lastHardwareStep = now;
            var endpoint = EndpointVolume.Step(request.Device, request.Key, request.Expected, request.Direction);
            return endpoint == null ? Results.Conflict(new { message = "设备或音量已变化，未执行调节。" }) : Results.Ok(new { endpoint });
        }
        finally { _gate.Release(); }
    }

    public async Task SelectMpvAsync(string path)
    {
        if (!File.Exists(path) || !Path.GetFileName(path).Equals("mpv.exe", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("请选择 mpv.exe。");
        await _gate.WaitAsync();
        try
        {
            _player.Stop(); _session = null; _sessionOrigin = null;
            MpvPath = Path.GetFullPath(path);
            File.WriteAllText(Path.Combine(_directory, "mpv-path.txt"), MpvPath);
            Message = "已选择 mpv，请回网页启用输出";
        }
        finally { _gate.Release(); }
    }

    public async Task ResetPairingAsync()
    {
        await _gate.WaitAsync();
        try
        {
            _player.Stop(); _session = null; _sessionOrigin = null;
            lock (_pairLock) { _tokens.Clear(); SaveTokens(); PairCode = NewCode(); _attempts = 0; _localTicket = null; }
            Taskbar.Disconnect();
            Message = "已断开所有网页，请重新配对";
        }
        finally { _gate.Release(); }
    }

    public string PrepareLocalPairing()
    {
        lock (_pairLock)
        {
            _localTicket = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
            _localTicketExpires = DateTime.UtcNow.AddMinutes(2);
            Message = "正在打开本机网页并自动配对…";
            return LocalRoomOrigin + "/#mp-local-pair=" + _localTicket;
        }
    }

    internal static bool ValidOrigin(string origin) => Uri.TryCreate(origin, UriKind.Absolute, out var uri)
        && uri.Scheme is "https" or "http" && uri.GetLeftPart(UriPartial.Authority) == origin && string.IsNullOrEmpty(uri.UserInfo);

    internal static void Validate(PlaybackRequest request, string origin)
    {
        if (string.IsNullOrEmpty(request.Session) || request.Session.Length > 80 || request.PlaybackId.Length > 200
            || !double.IsFinite(request.Position) || request.Position < 0 || request.Position > 86400
            || !double.IsFinite(request.Volume) || request.Volume < 0 || request.Volume > 100
            || request.Device.Length > 512 || (request.Device != "auto" && !request.Device.StartsWith("wasapi/")))
            throw new InvalidOperationException("播放参数无效。");
        if (!string.IsNullOrEmpty(request.Url)) ValidateSource(request.Url, request.PlaybackId, origin);
        if (request.Next is { } next)
        {
            if (string.IsNullOrEmpty(next.PlaybackId) || next.PlaybackId.Length > 200 || string.IsNullOrEmpty(next.Url))
                throw new InvalidOperationException("下一首的播放参数无效。");
            ValidateSource(next.Url, next.PlaybackId, origin);
        }
    }

    private static void ValidateSource(string source, string playbackId, string origin)
    {
        if (source.Length > 8192 || !Uri.TryCreate(source, UriKind.Absolute, out var url)
            || url.Scheme is not ("http" or "https") || !string.IsNullOrEmpty(url.UserInfo))
            throw new InvalidOperationException("仅支持 HTTP/HTTPS 音乐地址。");
        var host = url.DnsSafeHost;
        var sameRoom = url.GetLeftPart(UriPartial.Authority) == origin;
        var path = url.AbsolutePath.Split('/');
        var sameRoomProxy = sameRoom && (url.AbsolutePath == "/musicproxy"
            || (path.Length == 3 && path[1] == "musicproxy" && Guid.TryParseExact(path[2], "N", out _)));
        var roomTrack = sameRoom && url.Query.Length == 0 && url.Fragment.Length == 0 && path.Length == 6
            && path[1] == "api" && path[2] == "local-tracks" && Guid.TryParseExact(path[3], "N", out _)
            && path[4] == "audio" && Guid.TryParseExact(path[5], "N", out _) && path[5] == playbackId;
        var musicCdn = new[] { "music.126.net", "music.163.com", "qqmusic.qq.com", "bilivideo.com", "bilivideo.cn" }
            .Any(domain => host == domain || host.EndsWith("." + domain, StringComparison.OrdinalIgnoreCase));
        if (!sameRoomProxy && !roomTrack && !musicCdn) throw new InvalidOperationException("该音源暂不支持 mpv 输出，请使用浏览器播放。");
    }

    private bool IsPaired(HttpContext context)
    {
        lock (_pairLock) return _tokens.TryGetValue(context.Request.Headers.Origin.ToString(), out var token)
            && SecureEquals(context.Request.Headers.Authorization.ToString(), "Bearer " + token);
    }

    private string RequireMpv() => MpvPath ?? throw new InvalidOperationException("尚未安装 mpv，请先点击网页的安装按钮。");
    private static string NewCode() => RandomNumberGenerator.GetInt32(10000000, 100000000).ToString();
    private static bool SecureEquals(string left, string right) => CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(left), Encoding.UTF8.GetBytes(right));
    private Dictionary<string, string> ReadTokens()
    {
        try { return JsonSerializer.Deserialize<Dictionary<string, string>>(ProtectedData.Unprotect(File.ReadAllBytes(Path.Combine(_directory, "pairs.dat")), null, DataProtectionScope.CurrentUser)) ?? new(); }
        catch { return new(); }
    }
    private void SaveTokens()
    {
        var bytes = ProtectedData.Protect(JsonSerializer.SerializeToUtf8Bytes(_tokens), null, DataProtectionScope.CurrentUser);
        var path = Path.Combine(_directory, "pairs.dat"); File.WriteAllBytes(path + ".tmp", bytes); File.Move(path + ".tmp", path, true);
    }
    private readonly object _shutdownLock = new();
    private Task? _stopping;
    public Task ShutdownAsync()
    {
        lock (_shutdownLock) return _stopping ??= Task.Run(ShutdownCoreAsync);
    }

    private async Task ShutdownCoreAsync()
    {
        Taskbar.Disconnect();
        _shutdown.Cancel();
        try
        {
            if (_app is not null) await _app.StopAsync(TimeSpan.FromSeconds(1));
        }
        catch (OperationCanceledException) { }
        finally
        {
            await _gate.WaitAsync();
            try { _player.Dispose(); }
            finally { _gate.Release(); }
            if (_app is not null) await _app.DisposeAsync();
        }
    }

    public void Dispose() => ShutdownAsync().WaitAsync(TimeSpan.FromSeconds(5)).GetAwaiter().GetResult();
    private sealed record PairRequest(string Code);
    private sealed record LocalPairRequest(string Ticket);
    private sealed record StopRequest(string Session);
}
