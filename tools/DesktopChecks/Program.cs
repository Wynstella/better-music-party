using MusicParty.Desktop;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();
        using var form = new Form { Text = "MusicParty tray verification", ShowInTaskbar = false,
            StartPosition = FormStartPosition.Manual, Location = new Point(-1600, -1600), Size = new Size(100, 100) };
        var restartRequested = false;
        using var tray = new TrayLifetime(form, "MusicParty tray check", () => { }, () => restartRequested = true);
        Check(tray.Menu.Items.Cast<ToolStripItem>().Any(item => item.Text == "重启音频助手"), "Tray offers an audio helper restart");
        tray.Menu.Items.Cast<ToolStripItem>().Single(item => item.Text == "重启音频助手").PerformClick();
        Check(restartRequested, "Tray restart command invokes restart action");
        var closed = false;
        form.FormClosed += (_, _) => closed = true;
        form.Show(); Application.DoEvents();
        form.WindowState = FormWindowState.Minimized; Application.DoEvents();
        Check(!form.Visible && !form.ShowInTaskbar && !closed, "Minimize hides window without shutting down");
        tray.Show(); Application.DoEvents();
        Check(form.Visible && form.WindowState == FormWindowState.Normal, "Tray restores normal window");
        form.Close(); Application.DoEvents();
        Check(!form.Visible && !closed && !form.IsDisposed, "Close button keeps app alive in tray");
        tray.Show(); tray.Exit(); Application.DoEvents();
        Check(closed && tray.ExitRequested, "Tray exit closes app");
        var name = "BetterMusicParty.DesktopCheck." + Guid.NewGuid().ToString("N");
        using var commands = new LocalCommands(name);
        var received = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        commands.Start(command => received.TrySetResult(command));
        Check(LocalCommands.SendAsync(name, "open-room").GetAwaiter().GetResult(), "Second launch reaches existing instance");
        Check(received.Task.Wait(TimeSpan.FromSeconds(2)) && received.Task.Result == "open-room", "Open-room command delivered");
        received = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        Check(LocalCommands.SendAsync(name, "restart").GetAwaiter().GetResult(), "Restart request reaches existing instance");
        Check(received.Task.Wait(TimeSpan.FromSeconds(2)) && received.Task.Result == "restart", "Restart command delivered");
        Console.WriteLine("All tray and local instance checks passed.");
    }
    private static void Check(bool result, string description)
    {
        if (!result) throw new Exception(description);
        Console.WriteLine("PASS " + description);
    }
}
