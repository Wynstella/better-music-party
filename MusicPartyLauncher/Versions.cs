namespace MusicPartyLauncher;

internal sealed partial class LauncherForm
{
    private Label? _versionSubtitle;
    private static string PreviousRoot => Path.Combine(AppContext.BaseDirectory, "previous");
    private static string Selection => Path.Combine(AppContext.BaseDirectory, "use-previous.flag");
    private static bool PreviousSelected => File.Exists(Selection);
    private static string ActiveLabel => PreviousSelected ? "Beta 2.7" : "Beta 3.0";
    private void RefreshVersion()
    {
        Text = $"Better Music Party · 更好的一起听 · {ActiveLabel}";
        var root = PreviousSelected ? PreviousRoot : AppContext.BaseDirectory;
        var manifest = Path.Combine(root,"web",".next","BUILD_ID");
        var date = File.Exists(manifest) ? File.GetLastWriteTime(manifest) : File.GetLastWriteTime(Application.ExecutablePath);
        if (_versionSubtitle != null) _versionSubtitle.Text = $"{ActiveLabel}    更新于 {date:yyyy-MM-dd HH:mm}";
    }

    private void ShowVersions()
    {
        var previous = PreviousSelected;
        var action = previous ? "切回 Beta 3.0" : "回退到 Beta 2.7";
        var ready = !_starting && !_services.Any(p=>!p.HasExited);
        var message = $"当前版本  {ActiveLabel}\n\nBeta 3.0   系统媒体与设备联动\n包含 2.5 的同步与延迟校准、2.6 的本地录音比对，以及 2.7 的任务栏播放器、媒体键和 DC04U 音量联动。\n\nBeta 2.7   上一版房间服务和网页\n切换保留账号与统计文件。两版共享播放快照。\n\n";
        if (!ready)
        {
            MessageBox.Show(this,message+"请先停止房间，再打开此窗口切换版本。","版本与更新记录");
            return;
        }
        if (MessageBox.Show(this,message+action+"？下次启动音乐房间时生效。","版本与更新记录",
            MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes) return;
        try
        {
            var target = previous ? AppContext.BaseDirectory : PreviousRoot;
            BackendBuildValidation.Validate(Path.Combine(target,"backend"));
            if (!File.Exists(Path.Combine(target,"web",".next","BUILD_ID")) ||
                !File.Exists(Path.Combine(target,"web","server.js")) ||
                !File.Exists(Path.Combine(target,"backend","MusicParty.exe")))
                throw new InvalidOperationException("目标版本不完整，未切换。");
            if (previous) File.Delete(Selection);
            else File.WriteAllText(Selection,"2.4");
            RefreshVersion();
            AppendLog($"已选择 {ActiveLabel}，请启动音乐房间。");
        }
        catch(Exception e) { MessageBox.Show(this,e.Message,"切换失败"); }
    }
}
