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
    private string? _telemetryTrack;
    private TrackTelemetry? _telemetry;
    private Dictionary<string, string>? _deviceDescriptions;
    private PlaybackCandidate? _prepared;
    private double? _lastVolume;
    private bool? _lastPaused;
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
                     "--idle=yes", "--no-video", "--terminal=no", "--input-terminal=no", "--input-media-keys=no", "--ao=wasapi",
                     "--audio-fallback-to-null=no", "--audio-exclusive=" + (exclusive ? "yes" : "no"),
                     "--gapless-audio=weak", "--prefetch-playlist=yes", "--keep-open=always", "--keep-open-pause=no",
                     "--cache-pause-initial=yes",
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
                if (ev.GetString() == "start-file") { _fileLoaded = false; _endReason = null; _fileError = null; }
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

    public async Task<PlayerState> SyncAsync(PlaybackRequest request, Stopwatch? elapsed, CancellationToken cancellationToken)
    {
        elapsed ??= Stopwatch.StartNew();
        if (string.IsNullOrEmpty(request.Url))
        {
            await CommandAsync(["stop"], cancellationToken);
            _track = null;
            _telemetryTrack = null;
            _telemetry = null;
            _prepared = null;
            _lastPaused = true;
            return new PlayerState(0, 0, true, false);
        }
        var key = request.PlaybackId + "\n" + request.Url;
        var isNewTrack = _track != key;
        var preserveIntro = request.PreserveIntro && !request.ForceSeek;
        var wasPaused = _lastPaused == true && !request.Paused;
        Stopwatch? opening = null;
        var usingPrepared = false;
        if (_lastVolume != request.Volume)
        {
            await CommandAsync(["set_property", "volume", request.Volume], cancellationToken);
            _lastVolume = request.Volume;
        }
        if (isNewTrack || _lastPaused != request.Paused)
        {
            await CommandAsync(["set_property", "pause", request.Paused], cancellationToken);
            _lastPaused = request.Paused;
        }
        if (isNewTrack)
        {
            opening = Stopwatch.StartNew();
            _fileLoaded = false;
            _endReason = null; _fileError = null;
            lock (_errors) _errors.Clear();
            var start = preserveIntro ? 0 : request.Position;
            usingPrepared = start <= .05 && _prepared?.PlaybackId == request.PlaybackId && _prepared.Url == request.Url;
            if (usingPrepared)
                await CommandAsync(["playlist-play-index", 1], cancellationToken);
            else
                await CommandAsync(["loadfile", request.Url, "replace", -1,
                    new Dictionary<string, string> { ["start"] = start.ToString(CultureInfo.InvariantCulture) }], cancellationToken);
            _prepared = null;
            _track = key;
            _telemetryTrack = null;
            _telemetry = null;
        }
        JsonElement time = default, duration = default, output = default;
        // file-loaded and time-pos can precede WASAPI initialization. EOF releases the output normally.
        for (var i = 0; i < 250; i++)
        {
            var path = await CommandAsync(["get_property", "path"], cancellationToken, true);
            duration = await CommandAsync(["get_property", "duration"], cancellationToken, true);
            output = await CommandAsync(["get_property", "audio-out-params"], cancellationToken, true);
            time = await CommandAsync(["get_property", "time-pos"], cancellationToken, true);
            if (_endReason == "eof" && (!isNewTrack || _fileLoaded))
                return new PlayerState(duration.ValueKind == JsonValueKind.Number ? duration.GetDouble() : request.Position, 0, true, false);
            if (_endReason == "error") throw PlaybackError();
            if (_fileLoaded && path.ValueKind == JsonValueKind.String && path.GetString() == request.Url
                && time.ValueKind == JsonValueKind.Number && output.ValueKind == JsonValueKind.Object)
            {
                var eof = await CommandAsync(["get_property", "eof-reached"], cancellationToken, true);
                if (eof.ValueKind == JsonValueKind.True && !request.ForceSeek)
                {
                    await PrepareNextAsync(request.Next, request.PlaybackId, cancellationToken);
                    return new PlayerState(time.GetDouble(), duration.ValueKind == JsonValueKind.Number ? duration.GetDouble() : 0, true, false);
                }
                var caching = await CommandAsync(["get_property", "paused-for-cache"], cancellationToken, true);
                if (request.Paused || caching.ValueKind != JsonValueKind.True || !isNewTrack) break;
            }
            await Task.Delay(35, cancellationToken);
        }
        if (!_fileLoaded) throw new InvalidOperationException("mpv 加载音源超时，请检查网络或切换音质。");
        if (output.ValueKind != JsonValueKind.Object) throw PlaybackError();
        var actual = time.ValueKind == JsonValueKind.Number ? time.GetDouble() : request.Position;
        var protectingHead = preserveIntro && (isNewTrack || actual < 2);
        var target = request.Position + (request.Paused ? 0 : elapsed.Elapsed.TotalSeconds);
        if (duration.ValueKind == JsonValueKind.Number) target = Math.Min(target, Math.Max(0, duration.GetDouble() - 0.1));
        var threshold = request.ForceSeek ? 0.035 : (isNewTrack || wasPaused) ? 0.35 : 3.0;
        if (!protectingHead && ((!request.Paused && Math.Abs(actual - target) > threshold)
            || (request.Paused && (isNewTrack || request.ForceSeek) && Math.Abs(actual - target) > 0.35)))
        {
            await CommandAsync(["seek", target, "absolute+exact"], cancellationToken);
            actual = target;
        }
        opening?.Stop();
        if (usingPrepared) await CommandAsync(["playlist-clear"], cancellationToken);
        await PrepareNextAsync(request.Next, request.PlaybackId, cancellationToken);
        var sampleRate = output.TryGetProperty("samplerate", out var sample) && sample.TryGetInt32(out var hz) && hz > 0 ? hz : (int?)null;
        var sampleFormat = output.TryGetProperty("format", out var outFormat) && outFormat.ValueKind == JsonValueKind.String
            ? outFormat.GetString() : null;
        if (string.IsNullOrWhiteSpace(sampleFormat)) sampleFormat = null;
        var bitDepth = ParseBitDepth(sampleFormat);
        // Avoid extra IPC during a track handoff. The next regular sync fills the details.
        var telemetry = isNewTrack ? null : await ReadTrackTelemetryAsync(key, request, cancellationToken);
        return new PlayerState(actual, duration.ValueKind == JsonValueKind.Number ? duration.GetDouble() : 0,
            request.Paused, true, opening?.ElapsedMilliseconds, sampleRate, usingPrepared,
            telemetry?.Format, telemetry?.Codec, bitDepth, telemetry?.Bitrate,
            telemetry?.Device, telemetry?.ExclusiveRequested, telemetry?.ExclusiveVerified, sampleFormat);
    }

    private static int? ParseBitDepth(string? sampleFormat) => sampleFormat switch
    {
        "u8" or "u8p" => 8,
        "s16" or "s16p" => 16,
        "s24" or "s24p" => 24,
        "s32" or "s32p" => 32,
        _ => null
    };

    private async Task<TrackTelemetry?> ReadTrackTelemetryAsync(string trackKey, PlaybackRequest request, CancellationToken cancellationToken)
    {
        if (_telemetryTrack == trackKey && _telemetry is not null) return _telemetry;
        try
        {
            var fileFormatEl = await CommandAsync(["get_property", "file-format"], cancellationToken, true);
            var format = fileFormatEl.ValueKind == JsonValueKind.String ? fileFormatEl.GetString() : null;
            if (string.IsNullOrWhiteSpace(format)) format = null;

            var codecEl = await CommandAsync(["get_property", "audio-codec-name"], cancellationToken, true);
            var codec = codecEl.ValueKind == JsonValueKind.String ? codecEl.GetString() : null;
            if (string.IsNullOrWhiteSpace(codec)) codec = null;

            var bitrateEl = await CommandAsync(["get_property", "audio-bitrate"], cancellationToken, true);
            long? bitrate = bitrateEl.ValueKind == JsonValueKind.Number && bitrateEl.TryGetDouble(out var bps)
                && double.IsFinite(bps) && bps > 0 ? (long)Math.Round(bps) : null;

            if (_deviceDescriptions is null)
            {
                var devicesEl = await CommandAsync(["get_property", "audio-device-list"], cancellationToken, true);
                if (devicesEl.ValueKind == JsonValueKind.Array)
                {
                    _deviceDescriptions = new Dictionary<string, string>(StringComparer.Ordinal);
                    foreach (var item in devicesEl.EnumerateArray())
                    {
                        if (item.ValueKind != JsonValueKind.Object) continue;
                        var name = item.TryGetProperty("name", out var n) && n.ValueKind == JsonValueKind.String ? n.GetString() : null;
                        var desc = item.TryGetProperty("description", out var d) && d.ValueKind == JsonValueKind.String ? d.GetString() : null;
                        if (!string.IsNullOrWhiteSpace(name) && !string.IsNullOrWhiteSpace(desc))
                            _deviceDescriptions[name] = desc;
                    }
                }
            }

            var activeDeviceEl = await CommandAsync(["get_property", "audio-device"], cancellationToken, true);
            var rawDevice = activeDeviceEl.ValueKind == JsonValueKind.String ? activeDeviceEl.GetString() : null;
            if (string.IsNullOrWhiteSpace(rawDevice)) rawDevice = string.IsNullOrWhiteSpace(request.Device) ? null : request.Device;
            string? device = null;
            if (rawDevice is not null)
            {
                device = rawDevice == "auto"
                    ? "auto"
                    : (_deviceDescriptions is not null && _deviceDescriptions.TryGetValue(rawDevice, out var description) ? description : rawDevice);
            }

            var exclusiveEl = await CommandAsync(["get_property", "audio-exclusive"], cancellationToken, true);
            bool? exclusiveRequested = exclusiveEl.ValueKind switch
            {
                JsonValueKind.True => true,
                JsonValueKind.False => false,
                _ => request.Exclusive
            };
            // mpv IPC exposes only the configured audio-exclusive option, not an OS/WASAPI verification status.
            bool? exclusiveVerified = null;

            _telemetry = new TrackTelemetry(format, codec, bitrate, device, exclusiveRequested, exclusiveVerified);
            _telemetryTrack = trackKey;
            return _telemetry;
        }
        catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
        {
            return null;
        }
    }

    private async Task PrepareNextAsync(PlaybackCandidate? next, string currentPlaybackId, CancellationToken token)
    {
        if (next?.PlaybackId == currentPlaybackId) next = null;
        if (next == _prepared) return;
        if (_prepared is not null) await CommandAsync(["playlist-clear"], token);
        _prepared = null;
        if (next is null) return;
        await CommandAsync(["loadfile", next.Url, "append", -1, new Dictionary<string, string> { ["start"] = "0" }], token);
        _prepared = next;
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
        _configuration = null; _track = null; _telemetryTrack = null; _telemetry = null; _deviceDescriptions = null;
        _prepared = null; _lastVolume = null; _lastPaused = null;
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
    private sealed record TrackTelemetry(string? Format, string? Codec, long? Bitrate,
        string? Device, bool? ExclusiveRequested, bool? ExclusiveVerified);
}

internal sealed record PlaybackRequest(string Session, string PlaybackId, string? Url, double Position, bool Paused,
    double Volume = 100, string Device = "auto", bool Exclusive = true, bool ForceSeek = false,
    bool PreserveIntro = false, PlaybackCandidate? Next = null);
internal sealed record PlaybackCandidate(string PlaybackId, string Url);
internal sealed record PlayerState(double Position, double Duration, bool Paused, bool Active,
    long? OpenMilliseconds = null, int? SampleRate = null, bool UsedPrepared = false,
    string? Format = null, string? Codec = null, int? BitDepth = null, long? Bitrate = null,
    string? Device = null, bool? ExclusiveRequested = null, bool? ExclusiveVerified = null,
    string? SampleFormat = null);
