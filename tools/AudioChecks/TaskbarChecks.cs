using System.Drawing.Imaging;
using System.Net;
using System.Net.Http.Json;
using System.Runtime.InteropServices;
using System.Text.Json;
using MusicParty.Audio;

internal static class TaskbarChecks
{
    private static void Check(bool value, string message)
    {
        if (!value) throw new InvalidOperationException(message);
        Console.WriteLine("PASS " + message);
    }

    private static MiniFrame Sample() => new(Guid.NewGuid().ToString("N"), "1", "夜航船  ·  Blue Hour",
        "音趴", "趁这场雨还没有停下来", true, true, true, true, false);

    public static void Probe()
    {
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        var space = TaskbarSpace.Read() ?? throw new InvalidOperationException("No standard taskbar buttons");
        var box = space.Available(0);
        Console.WriteLine($"Taskbar {space.Bounds} @ {space.Dpi} dpi, {space.Buttons.Length} buttons. Slot {box}.");
        Check(box != Rectangle.Empty && space.Bounds.Contains(box) && !space.Buttons.Any(box.IntersectsWith), "Safe visible taskbar slot");
        foreach (var light in new[] { true, false })
        foreach (var hover in new[] { false, true })
        {
            var buttons = new Dictionary<string, RectangleF>();
            using var b = TaskbarPlayer.Render(Sample(), box.Size, space.Dpi / 96f, light, hover, null, null, buttons);
            b.Save($"panel-{light}-{hover}.png", ImageFormat.Png);
            Check(buttons.Count == (hover ? 4 : 0), "Available controls");
        }
    }

    private static void Layout()
    {
        foreach (var dpi in new[] { 96, 120, 144, 192, 240 })
        {
            var bar = new Rectangle(-1920, 1080, 1920, dpi / 2);
            var occupied = new[] { new Rectangle(-1920, bar.Y, dpi, dpi / 2), new Rectangle(-980, bar.Y, 360, dpi / 2), new Rectangle(-320, bar.Y, 320, dpi / 2) };
            var slot = TaskbarSpace.Fit(bar, dpi, occupied);
            Check(slot.Width > 0 && bar.Contains(slot) && !occupied.Any(slot.IntersectsWith), $"Widget, apps and tray clear at {dpi} DPI");
            Check(TaskbarSpace.Fit(bar, dpi, [bar]).IsEmpty, "Hide on crowded bar");
        }
        Check(TaskbarSpace.Fit(new Rectangle(0, 0, 320, 48), 96, [new Rectangle(248,0,72,48)]).Width == 224, "Compact width before tray");
    }

    public static async Task VerifyAsync()
    {
        Layout();
        var sample = Sample();
        var dac = new EndpointState("mock", "DC04U", 40, false, true, 20, 51);
        Check(EndpointVolume.CanStep(dac, dac.Key, 20, 1) && EndpointVolume.CanStep(dac, dac.Key, 20, -1),
            "DC04U matching hardware relative steps");
        Check(!EndpointVolume.CanStep(dac with { Hardware = false }, dac.Key, 20, 1)
            && !EndpointVolume.CanStep(dac with { Name = "Headset" }, dac.Key, 20, 1)
            && !EndpointVolume.CanStep(dac with { Step = 0 }, dac.Key, 0, -1)
            && !EndpointVolume.CanStep(dac with { Step = 50 }, dac.Key, 50, 1)
            && !EndpointVolume.CanStep(dac with { Muted = true }, dac.Key, 20, -1)
            && !EndpointVolume.CanStep(dac, "other", 20, -1)
            && !EndpointVolume.CanStep(dac, dac.Key, 19, 1)
            && !EndpointVolume.CanStep(dac, dac.Key, 20, 2), "Volume guard rejects stale, muted, invalid and boundary commands");
        Check(WindowsTransport.ActionFor(sample, Windows.Media.SystemMediaTransportControlsButton.Pause) == "pause"
            && WindowsTransport.ActionFor(sample, Windows.Media.SystemMediaTransportControlsButton.Play) == null
            && WindowsTransport.ActionFor(sample with { Playing = false }, Windows.Media.SystemMediaTransportControlsButton.Play) == "pause"
            && WindowsTransport.ActionFor(sample with { CanPause = false }, Windows.Media.SystemMediaTransportControlsButton.Pause) == null
            && WindowsTransport.ActionFor(sample with { CanSkip = false }, Windows.Media.SystemMediaTransportControlsButton.Next) == null
            && WindowsTransport.ActionFor(sample, Windows.Media.SystemMediaTransportControlsButton.Next) == "next",
            "System buttons respect current playback and room rights");
        Check(!(sample with { Position = double.NaN }).Valid && !(sample with { VolumePercent = 101 }).Valid,
            "Reject invalid time and volume frames");
        var directory = Directory.CreateTempSubdirectory("mp-taskbar-check-");
        try
        {
            using var host = new AudioHost(directory.FullName);
            await host.StartAsync(57837);
            using var client = new HttpClient { BaseAddress = new Uri("http://127.0.0.1:57837/v1/"), Timeout = TimeSpan.FromSeconds(6) };
            const string origin = "https://example.test";
            client.DefaultRequestHeaders.Add("Origin", origin);
            var frame = Sample();
            Check((await client.PostAsJsonAsync("taskbar/frame", frame)).StatusCode == HttpStatusCode.Unauthorized, "Unpaired display blocked");
            Check((await client.PostAsJsonAsync("taskbar/connect", frame)).StatusCode == HttpStatusCode.Unauthorized, "Unpaired stream blocked");
            var login = await client.PostAsJsonAsync("pair", new { code = host.PairCode });
            client.DefaultRequestHeaders.Authorization = new("Bearer", (await login.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("token").GetString());
            using var request = new HttpRequestMessage(HttpMethod.Post, "taskbar/connect") { Content = JsonContent.Create(frame) };
            using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead);
            response.EnsureSuccessStatusCode();
            using var reader = new StreamReader(await response.Content.ReadAsStreamAsync());
            Check((await reader.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(2)))?.Contains("connected") == true, "Control stream ready");
            Check((await client.PostAsJsonAsync("taskbar/connect", Sample())).StatusCode == HttpStatusCode.Conflict, "Second stream cannot steal output");
            Check((await client.PostAsJsonAsync("taskbar/frame", Sample())).StatusCode == HttpStatusCode.Conflict, "Other session blocked");
            Check((await client.PostAsJsonAsync("taskbar/frame", frame with { Cover = new byte[9] })).StatusCode == HttpStatusCode.BadRequest, "Arbitrary image rejected");
            Check(!host.Taskbar.Publish("https://other.test", frame), "Other origin blocked");
            Check((await client.PostAsJsonAsync("endpoint", new { device="auto" })).StatusCode == HttpStatusCode.Forbidden,
                "Remote paired member cannot inspect local device");
            Check(!host.Taskbar.AllowsVolume(frame.Session), "No implicit hardware write authority");
            var old = host.Taskbar.Frame!;
            Check((await client.PostAsJsonAsync("taskbar/frame", frame with { Cover = new byte[48*48*3] })).IsSuccessStatusCode, "Raw thumbnail accepted");
            Check((await client.PostAsJsonAsync("taskbar/frame", frame with { Lyric = "第二句", CanSkip = false })).IsSuccessStatusCode, "Lyric update");
            var latest = host.Taskbar.Frame!;
            Check(latest.Cover?.Length == 48*48*3 && latest.Lyric == "第二句", "Keep cover within track");
            Check(!host.Taskbar.Click(old, "pause") && !host.Taskbar.Click(latest, "next") && !host.Taskbar.Click(latest, "other"), "Stale and unauthorized controls ignored");
            Check(host.Taskbar.Click(latest, "pause"), "Pause action");
            Check((await reader.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(2)))?.Contains("pause") == true, "Browser receives click");
            Check(host.Taskbar.Publish(origin, frame with { Track = "2" }) && host.Taskbar.Frame?.Cover == null, "New track clears old cover");
            await host.ResetPairingAsync();
            Check(await reader.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(2)) == null && host.Taskbar.Frame == null, "Reset closes display and revokes stream");
        }
        finally { directory.Delete(true); }
    }

    [DllImport("user32")] private static extern nint GetForegroundWindow();
    [DllImport("user32")] private static extern nint WindowFromPoint(Point point);
    [DllImport("user32")] private static extern int GetWindowLong(nint hwnd, int index);
    [DllImport("user32", CharSet = CharSet.Unicode)] private static extern int GetClassName(nint hwnd, System.Text.StringBuilder name, int capacity);
    [DllImport("user32")] private static extern nint GetAncestor(nint hwnd, uint flags);
    [DllImport("user32")] private static extern bool GetWindowRect(nint hwnd, out Rectangle rect);
    [DllImport("user32")] private static extern bool SetWindowPos(nint hwnd, nint after, int x, int y, int w, int h, uint flags);
    [DllImport("user32")] private static extern nint GetWindow(nint hwnd, uint cmd);
    [DllImport("user32")] private static extern nint GetDC(nint hwnd);
    [DllImport("user32")] private static extern int ReleaseDC(nint hwnd, nint dc);
    [DllImport("gdi32")] private static extern bool BitBlt(nint dc, int x, int y, int w, int h, nint src, int sx, int sy, uint operation);
    [DllImport("user32")] private static extern nint SendMessage(nint hwnd, int msg, nint wp, nint lp);

    private sealed class TestWidget : Form
    {
        protected override bool ShowWithoutActivation => true;
        public TestWidget()
        {
            ShowInTaskbar = false;
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            TopMost = true;
            Opacity = 0;
        }
    }

    // Only for the companion Playwright test, in a fresh directory on a test-only port.
    public static void Live()
    {
        if (!Console.IsInputRedirected || !Console.IsOutputRedirected) throw new InvalidOperationException("Use the taskbar browser test");
        var directory = Directory.CreateTempSubdirectory("mp-taskbar-live-");
        try
        {
            using var host = new AudioHost(directory.FullName);
            host.StartAsync(57837).GetAwaiter().GetResult();
            var thread = new Thread(() =>
            {
                Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
                using var window = new TaskbarPlayer(host.Taskbar);
                using var widget = new TestWidget();
                _ = window.Handle;
                _ = Task.Run(async () =>
                {
                    Console.WriteLine(JsonSerializer.Serialize(new { code = host.PairCode }));
                    while (await Console.In.ReadLineAsync() is { } line && line != "end")
                    {
                        window.Invoke(() =>
                        {
                            var frame = host.Taskbar.Frame;
                            GetWindowRect(window.Handle, out var edges);
                            var box = Rectangle.FromLTRB(edges.X, edges.Y, edges.Width, edges.Height);
                            var scale = window.DeviceDpi / 96f;
                            var foreground = GetForegroundWindow();
                            if (line == "obstruct" && window.Visible)
                            {
                                widget.Bounds = box;
                                widget.Show();
                                SetWindowPos(widget.Handle, -1, 0, 0, 0, 0, 0x13);
                            }
                            if (line == "clear") widget.Hide();
                            if (window.Visible && frame != null)
                            {
                                var x = box.Width - (int)((5 + 14.5f) * scale);
                                if (line == "hover" || line.StartsWith("click-"))
                                {
                                    var point = x | ((box.Height / 2) << 16);
                                    SendMessage(window.Handle, 0x200, 0, point);
                                    if (line.StartsWith("click-"))
                                    {
                                        var buttons = new Dictionary<string, RectangleF>();
                                        using var draw = TaskbarPlayer.Render(frame, box.Size, scale, true, true, null, null, buttons);
                                        if (buttons.TryGetValue(line[6..], out var r))
                                        {
                                            point = (int)((r.X + r.Width / 2) * scale) | ((box.Height / 2) << 16);
                                            SendMessage(window.Handle, 0x200, 0, point);
                                            SendMessage(window.Handle, 0x201, 1, point);
                                            SendMessage(window.Handle, 0x202, 0, point);
                                        }
                                    }
                                }
                                if (line == "capture" || line == "hover")
                                {
                                    using var bmp = new Bitmap(box.Width, box.Height);
                                    using var g = Graphics.FromImage(bmp);
                                    var src = GetDC(0);
                                    var dest = g.GetHdc();
                                    try { BitBlt(dest, 0, 0, box.Width, box.Height, src, box.X, box.Y, 0x40cc0020); }
                                    finally { g.ReleaseHdc(dest); ReleaseDC(0, src); }
                                    bmp.Save("actual-" + line + ".png", ImageFormat.Png);
                                }
                            }
                            var hit = WindowFromPoint(new Point(box.Left + box.Width / 2, box.Top + box.Height / 2));
                            var hitName = new System.Text.StringBuilder(100);
                            GetClassName(GetAncestor(hit, 2), hitName, hitName.Capacity);
                            var behind = false;
                            for(var n = GetWindow(window.Handle, 3); n != 0; n = GetWindow(n,3))
                                if(n == GetAncestor(hit,2)) { behind = true; break; }
                            Console.WriteLine(JsonSerializer.Serialize(new { shown = window.Visible, width = box.Width, height = box.Height, x = box.X, y = box.Y,
                                hit = hitName.ToString(), behind, ex = GetWindowLong(window.Handle, -20).ToString("X"), cached = window.Bounds.X,
                                onTop = window.Visible && WindowFromPoint(new Point(box.Left + box.Width / 2, box.Top + box.Height / 2)) == window.Handle,
                                connected = frame != null, cover = frame?.Cover?.Length, playing = frame?.Playing,
                                lyric = !string.IsNullOrWhiteSpace(frame?.Lyric), liked = frame?.Liked, skip = frame?.CanSkip, focus = GetForegroundWindow() == foreground }));
                        });
                    }
                    window.BeginInvoke(Application.ExitThread);
                });
                Application.Run();
            });
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
            thread.Join();
        }
        finally { directory.Delete(true); }
    }
}
