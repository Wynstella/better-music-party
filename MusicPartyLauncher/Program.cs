using MusicParty.Desktop;
namespace MusicPartyLauncher;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        var localDesktop = args.Contains("--local-desktop") || File.Exists(Path.Combine(AppContext.BaseDirectory, "local-desktop.json"));
        var created = true;
        using var mutex = localDesktop ? new Mutex(true, "Local\\BetterMusicParty.Desktop.v1", out created) : null;
        if (localDesktop && !created)
        {
            LocalCommands.SendAsync("BetterMusicParty.Desktop.v1", "show").GetAwaiter().GetResult();
            return;
        }
        using var form = new LauncherForm(args.Contains("--start") || localDesktop, localDesktop);
        using var commands = new LocalCommands("BetterMusicParty.Desktop.v1");
        if (localDesktop) form.Shown += (_, _) => commands.Start(command => form.BeginInvoke(new Action(form.ShowDesktopWindow)));
        Application.Run(form);
    }
}
