using System.Diagnostics;
using System.Globalization;
using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using MusicPartyLauncher;

namespace MusicParty.Audio;

internal sealed class MpvPlayer : IDisposable
{
    private Process? _process;
    private ServiceJob? _job;
    private NamedPipeClientStream? _pipe;
    private StreamReader? _reader;
    private StreamWriter? _writer;
    private int _request;
    private string? _configuration;
    private string? _track;
    private bool _fileLoaded;
    private string? _endReason;
    private string? _fileError;
    private readonly Queue<string> _errors = new();

    public bool Running => _process is { HasExited: false } && _pipe is { IsConnected: true };

    public async Task EnsureAsync(string path, string device, bool exclusive, CancellationToken cancellationToken)
    {
        var configuration = JsonSerializer.Serialize(new { path, device, exclusive });
        if (Running && _configuration == configuration) return;
        Stop();
        lock (_errors) _errors.Clear();
        var pipeName = "better-music-party-" + Guid.NewGuid().ToString("N");
        var info = new ProcessStartInfo(path) { UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardError = true, RedirectStandardOutput = true };
        foreach (var arg in new[] { "--no-config", "--load-scripts=no", "--ytdl=no", "--load-unsafe-playlists=no",
                     "--idle=yes", "--no-video", "--terminal=no", "--input-terminal=no", "--ao=wasapi",
                     "--audio-fallback-to-null=no", "--audio-exclusive=" + (exclusive ? "yes" : "no"),
                     "--audio-device=" + device, "--input-ipc-server=\\\\.\\pipe\\" + pipeName,
                     "--demuxer-lavf-o=protocol_whitelist=[http,https,tcp,tls]" }) info.ArgumentList.Add(arg);
        _process = new Process { StartInfo = info };
        _process.ErrorDataReceived += (_, e) => { if (e.Data is { } text) lock (_errors) { _errors.Enqueue(text); while (_errors.Count > 12) _errors.Dequeue(); } };
        _process.OutputDataReceived += (_, _) => { };
        _job = new ServiceJob();
        _process.Start();
        _job.Add(_process);
        _process.BeginErrorReadLine();
        _process.BeginOutputReadLine();
        _pipe = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous);
        try
        {
            await _pipe.ConnectAsync(10000, cancellationToken);
            _reader = new StreamReader(_pipe, new UTF8Encoding(false), false, 4096, true);
            _writer = new StreamWriter(_pipe, new UTF8Encoding(false), 4096, true) { AutoFlush = true };
            _configuration = configuration;
            await CommandAsync(["request_log_messages", "warn"], cancellationToken);
        }
        catch { Stop(); throw new InvalidOperationException("无法启动或连接 mpv，请确认所选文件是支持 WASAPI 的 mpv.exe。"); }
    }

    private async Task<JsonElement> CommandAsync(object[] command, CancellationToken cancellationToken, bool optional = false)
    {
        if (!Running) throw new InvalidOperationException("mpv 已退出，请检查播放器路径和输出设备。");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(8));
        var id = ++_request;
        await _writer!.WriteLineAsync(JsonSerializer.Serialize(new { command, request_id = id }).AsMemory(), timeout.Token);
        while (await _reader!.ReadLineAsync(timeout.Token) is { } line)
        {
            using var json = JsonDocument.Parse(line);
            var root = json.RootElement;
            if (root.TryGetProperty("event", out var ev))
            {
                if (ev.GetString() == "file-loaded") _fileLoaded = true;
                if (ev.GetString() == "end-file" && root.TryGetProperty("reason", out var reason)
                    && reason.GetString() is "eof" or "error")
                {
                    _endReason = reason.GetString();
                    _fileError = root.TryGetProperty("file_error", out var detail) ? detail.GetString() : null;
                }
                if (ev.GetString() == "log-message" && root.TryGetProperty("text", out var message))
                    lock (_errors) { _errors.Enqueue(message.GetString() ?? ""); while (_errors.Count > 12) _errors.Dequeue(); }
            }
            if (!root.TryGetProperty("request_id", out var reply) || reply.GetInt32() != id) continue;
            var error = root.GetProperty("error").GetString();
            if (error != "success" && !optional) throw new InvalidOperationException("mpv 操作失败：" + error);
            return root.TryGetProperty("data", out var data) ? data.Clone() : default;
        }
        throw new InvalidOperationException("mpv 连接中断。");
    }

    public async Task<object> DevicesAsync(CancellationToken cancellationToken)
    {
        var devices = await CommandAsync(["get_property", "audio-device-list"], cancellationToken);
        return devices.EnumerateArray().Where(d => (d.GetProperty("name").GetString() ?? "").StartsWith("wasapi/"))
            .Select(d => new { name = d.GetProperty("name").GetString(), description = d.GetProperty("description").GetString() }).ToArray();
    }

    public async Task<PlayerState> SyncAsync(PlaybackRequest request, CancellationToken cancellationToken)
    {
        var elapsed = Stopwatch.StartNew();
        if (string.IsNullOrEmpty(request.Url))
        {
            await CommandAsync(["stop"], cancellationToken);
            _track = null;
            return new PlayerState(0, 0, true, false);
        }
        var key = request.PlaybackId + "\n" + request.Url;
        await CommandAsync(["set_property", "volume", request.Volume], cancellationToken);
        await CommandAsync(["set_property", "pause", request.Paused], cancellationToken);
        if (_track != key)
        {
            _fileLoaded = false;
            _endReason = null; _fileError = null;
            lock (_errors) _errors.Clear();
            await CommandAsync(["loadfile", request.Url, "replace", -1,
                new Dictionary<string, string> { ["start"] = request.Position.ToString(CultureInfo.InvariantCulture) }], cancellationToken);
            _track = key;
        }
        JsonElement time = default, duration = default, output = default;
        // file-loaded and time-pos can precede WASAPI initialization. EOF releases the output normally.
        for (var i = 0; i < 250; i++)
        {
            var path = await CommandAsync(["get_property", "path"], cancellationToken, true);
            time = await CommandAsync(["get_property", "time-pos"], cancellationToken, true);
            duration = await CommandAsync(["get_property", "duration"], cancellationToken, true);
            output = await CommandAsync(["get_property", "audio-out-params"], cancellationToken, true);
            if (_endReason == "eof")
                return new PlayerState(duration.ValueKind == JsonValueKind.Number ? duration.GetDouble() : request.Position, 0, true, false);
            if (_endReason == "error") throw PlaybackError();
            if (_fileLoaded && path.ValueKind == JsonValueKind.String && path.GetString() == request.Url
                && time.ValueKind == JsonValueKind.Number && output.ValueKind == JsonValueKind.Object) break;
            await Task.Delay(100, cancellationToken);
        }
        if (!_fileLoaded) throw new InvalidOperationException("mpv 加载音源超时，请检查网络或切换音质。");
        if (output.ValueKind != JsonValueKind.Object) throw PlaybackError();
        var actual = time.ValueKind == JsonValueKind.Number ? time.GetDouble() : request.Position;
        var target = request.Position + (request.Paused ? 0 : elapsed.Elapsed.TotalSeconds);
        if (duration.ValueKind == JsonValueKind.Number) target = Math.Min(target, Math.Max(0, duration.GetDouble() - 0.1));
        if (!request.Paused && Math.Abs(actual - target) > 1.5)
        {
            await CommandAsync(["seek", target, "absolute+exact"], cancellationToken);
            actual = target;
        }
        return new PlayerState(actual, duration.ValueKind == JsonValueKind.Number ? duration.GetDouble() : 0, request.Paused, true);
    }

    private InvalidOperationException PlaybackError()
    {
        string details;
        lock (_errors) details = (_fileError + "\n" + string.Join("\n", _errors)).ToLowerInvariant();
        if (details.Contains("device in use") || details.Contains("device_in_use"))
            return new("DC04U 或所选设备正被其他程序独占，请释放设备后重试，或关闭独占输出。");
        if (details.Contains("audio output") || details.Contains("wasapi") || details.Contains("ao/"))
            return new("mpv 未能打开所选音频设备。请确认设备仍连接，并检查 Windows 独占权限，或关闭独占输出重试。");
        if (_endReason == "error")
            return new("mpv 无法读取或解码当前音源。请重新同步，或切换音质后重试。");
        return new("mpv 等待音频输出超时。请重新同步，或关闭独占输出后重试。");
    }

    public void Stop()
    {
        _configuration = null; _track = null;
        _job?.Dispose(); _job = null;
        _writer?.Dispose(); _writer = null;
        _reader?.Dispose(); _reader = null;
        _pipe?.Dispose(); _pipe = null;
        if (_process is { } process)
        {
            try { if (!process.HasExited) { process.Kill(true); process.WaitForExit(3000); } }
            catch (InvalidOperationException) { }
            process.Dispose(); _process = null;
        }
    }

    public void Dispose() => Stop();
}

internal sealed record PlaybackRequest(string Session, string PlaybackId, string? Url, double Position, bool Paused,
    double Volume = 100, string Device = "auto", bool Exclusive = true);
internal sealed record PlayerState(double Position, double Duration, bool Paused, bool Active);
