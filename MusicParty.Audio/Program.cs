using System.Diagnostics;
using MusicParty.Desktop;
namespace MusicParty.Audio;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        if (args.FirstOrDefault(a => a.StartsWith("--after-process=", StringComparison.Ordinal)) is { } waitArgument)
        {
            if (!int.TryParse(waitArgument["--after-process=".Length..], out var processId)) return;
            try
            {
                using var previous = Process.GetProcessById(processId);
                if (!previous.WaitForExit(8000))
                {
                    var previousPath = previous.MainModule?.FileName;
                    if (!string.Equals(previousPath, Application.ExecutablePath, StringComparison.OrdinalIgnoreCase)) return;
                    previous.Kill(entireProcessTree: true);
                    if (!previous.WaitForExit(10000)) return;
                }
            }
            catch (ArgumentException) { }
            var restart = new ProcessStartInfo(Application.ExecutablePath) { UseShellExecute = true };
            if (args.Contains("--local-room")) restart.ArgumentList.Add("--local-room");
            Process.Start(restart);
            return;
        }
        using var mutex = new Mutex(true, "Local\\BetterMusicParty.Audio.v1", out var created);
        if (!created)
        {
            if (args.Contains("--restart"))
            {
                var current = Process.GetCurrentProcess();
                var previous = Process.GetProcessesByName(Path.GetFileNameWithoutExtension(Application.ExecutablePath))
                    .FirstOrDefault(process => process.Id != current.Id && IsSameHelper(process));
                if (previous is null)
                {
                    MessageBox.Show("找不到当前音频助手进程，无法安全重启。", "Better Music Party");
                    return;
                }
                var waiter = new ProcessStartInfo(Application.ExecutablePath) { UseShellExecute = false, CreateNoWindow = true };
                waiter.ArgumentList.Add("--after-process=" + previous.Id);
                if (args.Contains("--local-room")) waiter.ArgumentList.Add("--local-room");
                Process.Start(waiter);
                _ = LocalCommands.SendAsync("BetterMusicParty.Audio.v1", "exit").GetAwaiter().GetResult();
                return;
            }
            var command = args.Contains("--local-room") ? "open-room" : "show";
            var delivered = LocalCommands.SendAsync("BetterMusicParty.Audio.v1", command).GetAwaiter().GetResult();
            if (!delivered) MessageBox.Show("已有音频助手进程没有响应。请在任务管理器中结束 BetterMusicParty.Audio 后重新打开，或从托盘菜单选择“重启音频助手”。", "Better Music Party");
            return;
        }
        ApplicationConfiguration.Initialize();
        var directory = Environment.GetEnvironmentVariable("MUSICPARTY_AUDIO_DATA")
            ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "BetterMusicParty", "Audio");
        using var form = new AudioForm(directory, args.Contains("--local-room"), args.Contains("--background"));
        using var commands = new LocalCommands("BetterMusicParty.Audio.v1");
        form.Shown += (_, _) => commands.Start(command => form.BeginInvoke(new Action(() =>
        {
            if (command == "open-room") form.OpenLocalRoom();
            else if (command == "restart-open-room") form.RestartFromCommand(openRoom: true);
            else if (command == "restart") form.RestartFromCommand();
            else if (command == "exit") form.ExitFromCommand();
            else form.ShowDesktopWindow();
        })));
        Application.Run(form);
    }

    private static bool IsSameHelper(Process process)
    {
        try { return string.Equals(process.MainModule?.FileName, Application.ExecutablePath, StringComparison.OrdinalIgnoreCase); }
        catch (InvalidOperationException) { return false; }
        catch (System.ComponentModel.Win32Exception) { return false; }
    }
}
