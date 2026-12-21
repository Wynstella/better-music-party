using System.IO.Pipes;
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using MusicParty.Audio;

if (args.Any(a => a.StartsWith("--input-ipc-server="))) { await FakeMpv(args); return; }
if (args.Contains("--transport-check"))
{
    var ok = false;
    var thread = new Thread(() =>
    {
        using var host = new Form { ShowInTaskbar = false };
        using var transport = new WindowsTransport(new TaskbarBridge());
        var frame = new MiniFrame(Guid.NewGuid().ToString("N"), "check", "音趴", "本机媒体测试", "",
            false, true, false, false, false, new byte[6912], ShowBar:false, SystemMedia:true, Position:3, Duration:50);
        transport.Refresh(host.Handle, frame);
        if (!transport.Enabled) return;
        for(var i=0;i<10;i++){Application.DoEvents();Thread.Sleep(18);}
        transport.Refresh(host.Handle, frame with { Track="new", Cover=null });
        if (!transport.Enabled) return;
        transport.Refresh(host.Handle, null);
        ok = !transport.Enabled;
    });
    thread.SetApartmentState(ApartmentState.STA);
    thread.Start();
    if (!thread.Join(6000) || !ok) throw new Exception("Transport did not enable and release.");
    Console.WriteLine("PASS Windows SMTC attached to hidden window, metadata updates and release");
    return;
}
if (args.Contains("--taskbar-probe")) { TaskbarChecks.Probe(); return; }
if (args.Contains("--endpoint-read"))
{
    var endpoint = EndpointVolume.Read(args.Last());
    Console.WriteLine(endpoint == null ? "not available" : JsonSerializer.Serialize(new
        { endpoint.Name, endpoint.Percent, endpoint.Hardware, endpoint.Steps, endpoint.Muted }));
    return;
}
if (args.Contains("--taskbar-live")) { TaskbarChecks.Live(); return; }
if (args.Contains("--taskbar")) { await TaskbarChecks.VerifyAsync(); return; }
if (args.Contains("--real-output-check"))
{
    using var player = new MpvPlayer();
    var mpv = args.Single(a => a.StartsWith("--mpv="))[6..];
    var device = args.Single(a => a.StartsWith("--device="))[9..];
    var source = Path.GetFullPath("artifacts/audio-diagnosis/silence.wav");
    foreach (var exclusive in new[] { true, false })
    {
        for (var n = 0; n < 4; n++)
        {
            await player.EnsureAsync(mpv, device, exclusive, CancellationToken.None);
            var state = await player.SyncAsync(new PlaybackRequest("check", n.ToString(), source, 0, n % 2 == 0, 0, device, exclusive), null, CancellationToken.None);
            Check(state.Active && state.Duration > 0, $"Real DC04U {(exclusive ? "exclusive" : "shared")} output opens (paused={n % 2 == 0})");
        }
    }
    return;
}
if (args.Contains("--download-mpv"))
{
    var destination = Path.Combine(Directory.GetCurrentDirectory(), "artifacts", "mpv-install-check");
    var mpv = MpvInstaller.Find(destination, null) ?? await MpvInstaller.InstallAsync(destination, Console.WriteLine, CancellationToken.None);
    using var player = new MpvPlayer();
    await player.EnsureAsync(mpv, "auto", false, CancellationToken.None);
    var available = await player.DevicesAsync(CancellationToken.None);
    Console.WriteLine("PASS Real mpv starts and returns WASAPI device list: " + JsonSerializer.Serialize(available));
    return;
}

var directory = Path.Combine(Path.GetTempPath(), "musicparty-audio-checks-" + Guid.NewGuid().ToString("N"));
Directory.CreateDirectory(directory);
var fake = Path.Combine(AppContext.BaseDirectory, "mpv.exe");
File.Copy(Environment.ProcessPath!, fake, true);
var log = Path.Combine(directory, "arguments.json");
Environment.SetEnvironmentVariable("MUSICPARTY_FAKE_MPV_LOG", log);
const int checkPort = 57836;
using var http = new HttpClient { BaseAddress = new Uri($"http://127.0.0.1:{checkPort}/v1/"), Timeout = TimeSpan.FromSeconds(20) };
http.DefaultRequestHeaders.Add("Origin", "https://music.example");
string token;
try
{
    using (var host = new AudioHost(directory))
    {
        await host.StartAsync(checkPort);
        Check((await http.GetAsync("status")).StatusCode == HttpStatusCode.Unauthorized, "Unpaired access rejected");
        using var preflight = new HttpRequestMessage(HttpMethod.Options, "sync");
        preflight.Headers.Add("Access-Control-Request-Private-Network", "true");
        using var preflightReply = await http.SendAsync(preflight);
        Check(preflightReply.StatusCode == HttpStatusCode.NoContent && preflightReply.Headers.GetValues("Access-Control-Allow-Private-Network").Single() == "true", "Local network preflight supported");
        Check((await http.PostAsJsonAsync("pair", new { code = "wrong" })).StatusCode == HttpStatusCode.BadRequest, "Incorrect pairing rejected");
        var paired = await Read(await http.PostAsJsonAsync("pair", new { code = host.PairCode }));
        token = paired.GetProperty("token").GetString()!;
        http.DefaultRequestHeaders.Authorization = new("Bearer", token);
        var status = await Read(await http.GetAsync("status"));
        Check(!status.GetProperty("installed").GetBoolean(), "Missing mpv detected");
        await host.SelectMpvAsync(fake);
        var devices = await Read(await http.PostAsJsonAsync("devices", new { }));
        Check(devices.GetProperty("devices").GetArrayLength() == 1 && !host.Message.Contains("error"), "WASAPI devices enumerated through real named pipe");
        var request = new PlaybackRequest("tab-one", "song-one", "https://m801.music.126.net/test.flac", 32.5, false, 71, "wasapi/test-dac", true);
        var candidate = new PlaybackCandidate("song-two", $"https://music.example/musicproxy/{Guid.NewGuid():N}");
        var played = await Read(await http.PostAsJsonAsync("sync", request with { Next = candidate }));
        Check(played.GetProperty("active").GetBoolean() && Math.Abs(played.GetProperty("position").GetDouble() - 32.5) < 1,
            "Track loads and synchronizes within the output readiness window");
        Check(played.GetProperty("active").GetBoolean(), "Waits for audio output after file-loaded before reporting success");
        var launchArguments = JsonSerializer.Deserialize<string[]>(await File.ReadAllTextAsync(log))!;
        Check(launchArguments.Contains("--audio-exclusive=yes") && launchArguments.Contains("--audio-device=wasapi/test-dac"), "Selected DAC and exclusive mode reach mpv");
        var liveDevices = await Read(await http.PostAsJsonAsync("devices", new { }));
        Check(liveDevices.GetProperty("devices").GetArrayLength() == 1, "Refresh devices during exclusive playback");
        var departing = request with { Next = candidate with { Url = "http://127.0.0.1:1234/private" } };
        Check((await http.PostAsJsonAsync("sync", departing)).StatusCode == HttpStatusCode.BadRequest, "Invalid next-track source rejected");
        var successor = request with { PlaybackId = candidate.PlaybackId, Url = candidate.Url, Position = 1.1, PreserveIntro = true };
        var switched = await Read(await http.PostAsJsonAsync("sync", successor));
        Check(switched.GetProperty("usedPrepared").GetBoolean() && switched.GetProperty("position").GetDouble() == 0,
            "Prepared proxied audio transfers from zero despite delayed room clock");
        var automatic = await Read(await http.PostAsJsonAsync("sync", successor with { Position = 4.1 }));
        Check(automatic.GetProperty("position").GetDouble() == 0, "Intro protection survives a heartbeat");
        var explicitSeek = await Read(await http.PostAsJsonAsync("sync", successor with { Position = 8.0, ForceSeek = true }));
        Check(explicitSeek.GetProperty("position").GetDouble() >= 8.0, "Intro protection permits an explicit seek");
        Check((await http.PostAsJsonAsync("sync", request with { Session = "tab-two" })).StatusCode == HttpStatusCode.Conflict, "Second tab cannot take over");
        Check((await http.PostAsJsonAsync("stop", new { session = "tab-two" })).StatusCode == HttpStatusCode.Conflict, "Second tab cannot stop owner");
        Check((await Read(await http.GetAsync("status"))).GetProperty("running").GetBoolean(), "Conflict leaves owner's player running");
        Check((await http.PostAsJsonAsync("sync", request with { Url = "file:///C:/Windows/win.ini" })).StatusCode == HttpStatusCode.BadRequest, "Local file playback rejected");
        Check((await http.PostAsJsonAsync("sync", request with { Url = "http://127.0.0.1:1234/private" })).StatusCode == HttpStatusCode.BadRequest, "Unrelated local service rejected");
        var trackId = Guid.NewGuid().ToString("N");
        var playbackId = Guid.NewGuid().ToString("N");
        var localAudio = request with { PlaybackId = playbackId, Url = $"https://music.example/api/local-tracks/{trackId}/audio/{playbackId}" };
        Check((await Read(await http.PostAsJsonAsync("sync", localAudio))).GetProperty("active").GetBoolean(), "Paired room may stream its local track through mpv");
        Check((await http.PostAsJsonAsync("sync", localAudio with { PlaybackId = trackId })).StatusCode == HttpStatusCode.BadRequest, "Local track URL must match its playback ID");
        Check((await http.PostAsJsonAsync("sync", localAudio with { Url = localAudio.Url!.Replace("music.example", "other.example") })).StatusCode
            == HttpStatusCode.BadRequest, "Local track must originate from the paired room");
        await Read(await http.PostAsJsonAsync("sync", request));
        Check((await http.PostAsJsonAsync("sync", request with { Volume = 999 })).StatusCode == HttpStatusCode.BadRequest, "Invalid volume rejected");
        var paused = await Read(await http.PostAsJsonAsync("sync", request with { Paused = true }));
        Check(paused.GetProperty("paused").GetBoolean(), "Personal pause supported");
        await Read(await http.PostAsJsonAsync("sync", request with { Exclusive = false }));
        launchArguments = JsonSerializer.Deserialize<string[]>(await File.ReadAllTextAsync(log))!;
        Check(launchArguments.Contains("--audio-exclusive=no"), "Shared mode restarts mpv with correct option");
        var ended = await Read(await http.PostAsJsonAsync("sync", request with { Url = "https://m801.music.126.net/eof.flac" }));
        Check(!ended.GetProperty("active").GetBoolean() && !host.Message.Contains("失败"), "Natural EOF does not report a device failure");
        var failed = await http.PostAsJsonAsync("sync", request with { Url = "https://m801.music.126.net/broken.flac" });
        var failure = await failed.Content.ReadAsStringAsync();
        Check(failed.StatusCode == HttpStatusCode.BadRequest && failure.Contains("音源"), "Source errors are distinguished from device errors");
        await Read(await http.PostAsJsonAsync("sync", request));
        if (args.Contains("--lease-check"))
        {
            Console.WriteLine("Checking the disconnected-browser timeout (about 51 seconds)…");
            await Task.Delay(TimeSpan.FromSeconds(51));
            Check(!(await Read(await http.GetAsync("status"))).GetProperty("running").GetBoolean(), "Disconnected browser releases mpv automatically");
        }
        await Read(await http.PostAsJsonAsync("stop", new { session = request.Session }));
        Check(!(await Read(await http.GetAsync("status"))).GetProperty("running").GetBoolean(), "Stop releases mpv process and device");
        http.DefaultRequestHeaders.Remove("Origin"); http.DefaultRequestHeaders.Add("Origin", "https://unpaired.example");
        Check((await http.GetAsync("status")).StatusCode == HttpStatusCode.Unauthorized, "Pair token bound to website origin");
        http.DefaultRequestHeaders.Remove("Origin"); http.DefaultRequestHeaders.Add("Origin", "null");
        Check((await http.GetAsync("health")).StatusCode == HttpStatusCode.Forbidden, "Opaque origins rejected");

        http.DefaultRequestHeaders.Remove("Origin"); http.DefaultRequestHeaders.Add("Origin", "https://music.example");
        var stalled = http.PostAsJsonAsync("sync", request with { Url = "https://m801.music.126.net/stall.flac" });
        for (int i = 0; i < 100 && !File.Exists(log + ".stall"); i++) await Task.Delay(40);
        Check(File.Exists(log + ".stall"), "Fake mpv holds an active sync request");
        var shutdown = host.ShutdownAsync();
        Check(ReferenceEquals(shutdown, host.ShutdownAsync()), "Repeated exit requests share one shutdown");
        await shutdown.WaitAsync(TimeSpan.FromSeconds(3));
        try { using var response = await stalled; Check(!response.IsSuccessStatusCode, "Exit cancels pending mpv I/O"); }
        catch (HttpRequestException) { /* Kestrel may close the socket before sending the cancellation response. */ }
    }
    using (var restored = new AudioHost(directory))
    {
        await restored.StartAsync(checkPort);
        http.DefaultRequestHeaders.Remove("Origin"); http.DefaultRequestHeaders.Add("Origin", "https://music.example");
        Check((await http.GetAsync("status")).IsSuccessStatusCode, "Pairing persists across helper restarts");
        var localUrl = restored.PrepareLocalPairing();
        var ticket = new Uri(localUrl).Fragment.Split('=')[1];
        Check((await http.PostAsJsonAsync("local-pair", new { ticket })).StatusCode == HttpStatusCode.BadRequest, "Remote origin cannot use desktop pairing ticket");
        using var local = new HttpClient { BaseAddress = http.BaseAddress };
        local.DefaultRequestHeaders.Add("Origin", AudioHost.LocalRoomOrigin);
        Check((await local.PostAsJsonAsync("local-pair", new { ticket = "invalid" })).StatusCode == HttpStatusCode.BadRequest, "Invalid desktop ticket rejected");
        var localPair = await Read(await local.PostAsJsonAsync("local-pair", new { ticket }));
        Check(localPair.GetProperty("token").GetString()!.Length == 64, "Desktop ticket exchanges for local token");
        Check((await local.PostAsJsonAsync("local-pair", new { ticket })).StatusCode == HttpStatusCode.BadRequest, "Desktop ticket is single-use");
        var acknowledged = false;
        restored.LocalPairingCompleted += () => acknowledged = true;
        Check((await local.PostAsJsonAsync("local-ready", new { })).StatusCode == HttpStatusCode.Unauthorized, "Tray acknowledgement requires authentication");
        local.DefaultRequestHeaders.Authorization = new("Bearer", localPair.GetProperty("token").GetString());
        await Read(await local.PostAsJsonAsync("local-ready", new { }));
        Check(acknowledged, "Browser acknowledgement signals helper to minimize");
        Check((await local.PostAsJsonAsync("endpoint", new {device="auto",direction=1,key="not-a-device",expected=123}))
              .StatusCode == HttpStatusCode.Conflict, "Unlinked endpoint write rejected before hardware access");
        Check((await local.PostAsJsonAsync("endpoint", new {device="auto",direction=7}))
              .StatusCode == HttpStatusCode.BadRequest, "Absolute volume forbidden");
        if(args.Contains("--read-local-device"))
        {
            var snap = (await Read(await local.PostAsJsonAsync("endpoint", new { device="auto" }))).GetProperty("endpoint");
            Check(snap.ValueKind == JsonValueKind.Object && snap.TryGetProperty("steps", out _) &&
                !snap.TryGetProperty("device", out _), "Read-only local endpoint info excludes hardware identifier");
        }
        var nextTicket = new Uri(restored.PrepareLocalPairing()).Fragment.Split('=')[1];
        var repeated = await Read(await local.PostAsJsonAsync("local-pair", new { ticket = nextTicket }));
        Check(repeated.GetProperty("token").GetString() == localPair.GetProperty("token").GetString(), "Reopening room preserves active local session token");
        Check((await http.GetAsync("status")).IsSuccessStatusCode, "Desktop pairing leaves remote pairing unchanged");
        await restored.ResetPairingAsync();
        Check((await http.GetAsync("status")).StatusCode == HttpStatusCode.Unauthorized, "Reset revokes saved token");
    }
    Console.WriteLine("All local audio integration checks passed. No audio hardware was used.");
}
finally
{
    for (var attempt = 0; ; attempt++)
    {
        try { File.Delete(fake); break; }
        catch (IOException) when (attempt < 9) { await Task.Delay(100); }
        catch (UnauthorizedAccessException) when (attempt < 9) { await Task.Delay(100); }
    }
    Directory.Delete(directory, true);
}

static void Check(bool condition, string description)
{
    if (!condition) throw new Exception(description);
    Console.WriteLine("PASS " + description);
}
static async Task<JsonElement> Read(HttpResponseMessage response)
{
    using (response)
    {
        var text = await response.Content.ReadAsStringAsync();
        if (!response.IsSuccessStatusCode) throw new Exception($"HTTP {(int)response.StatusCode}: {text}");
        using var json = JsonDocument.Parse(text);
        return json.RootElement.Clone();
    }
}
static async Task FakeMpv(string[] options)
{
    var name = options.Single(a => a.StartsWith("--input-ipc-server="))["--input-ipc-server=\\\\.\\pipe\\".Length..];
    await File.WriteAllTextAsync(Environment.GetEnvironmentVariable("MUSICPARTY_FAKE_MPV_LOG")!, JsonSerializer.Serialize(options));
    await using var pipe = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
    await pipe.WaitForConnectionAsync();
    using var reader = new StreamReader(pipe, new UTF8Encoding(false), false, 4096, true);
    await using var writer = new StreamWriter(pipe, new UTF8Encoding(false), 4096, true) { AutoFlush = true };
    string? path = null;
    string? queued = null;
    double position = 0;
    int outputReads = 0;
    while (await reader.ReadLineAsync() is { } line)
    {
        using var json = JsonDocument.Parse(line);
        var command = json.RootElement.GetProperty("command");
        object? data = null;
        switch (command[0].GetString())
        {
            case "loadfile" when command[2].GetString() == "append":
                queued = command[1].GetString();
                break;
            case "loadfile":
                queued = null;
                path = command[1].GetString();
                if (path!.EndsWith("/stall.flac"))
                {
                    await File.WriteAllTextAsync(Environment.GetEnvironmentVariable("MUSICPARTY_FAKE_MPV_LOG")! + ".stall", "");
                    await Task.Delay(Timeout.Infinite);
                }
                position = double.Parse(command[4].GetProperty("start").GetString()!, System.Globalization.CultureInfo.InvariantCulture);
                outputReads = 0;
                await writer.WriteLineAsync("{\"event\":\"file-loaded\"}");
                if (path!.Contains("eof.flac")) await writer.WriteLineAsync("{\"event\":\"end-file\",\"reason\":\"eof\"}");
                if (path.Contains("broken.flac")) await writer.WriteLineAsync("{\"event\":\"end-file\",\"reason\":\"error\",\"file_error\":\"loading failed\"}");
                break;
            case "playlist-play-index":
                path = queued ?? throw new InvalidOperationException("No prepared source to adopt");
                position = 0;
                outputReads = 0;
                await writer.WriteLineAsync("{\"event\":\"start-file\"}");
                await writer.WriteLineAsync("{\"event\":\"file-loaded\"}");
                break;
            case "playlist-clear": queued = null; break;
            case "seek": position = command[1].GetDouble(); break;
            case "stop": path = null; break;
            case "get_property": data = command[1].GetString() switch
            {
                "audio-device-list" => new[] { new { name = "auto", description = "Default" }, new { name = "wasapi/test-dac", description = "Test USB DAC" } },
                "time-pos" => path is null ? null : position,
                "path" => path,
                "duration" => 240,
                "audio-out-params" => path is null || ++outputReads < 4 ? null : new { samplerate = 44100 },
                _ => null
            }; break;
        }
        await writer.WriteLineAsync(JsonSerializer.Serialize(new { request_id = json.RootElement.GetProperty("request_id").GetInt32(), error = "success", data }));
    }
}
