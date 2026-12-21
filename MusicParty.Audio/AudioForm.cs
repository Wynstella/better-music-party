using System.Diagnostics;
using MusicParty.Desktop;
namespace MusicParty.Audio;

internal sealed class AudioForm : Form
{
    private readonly AudioHost _host;
    private readonly Label _code = new();
    private readonly Label _status = new();
    private readonly Label _path = new();
    private readonly System.Windows.Forms.Timer _timer = new() { Interval = 1000 };
    private readonly TrayLifetime _tray;
    private bool _ready;
    private bool _closing;
    private bool _stopped;

    public AudioForm(string directory, bool localRoom = false, bool background = false)
    {
        Text = "Better Music Party · 本地音频助手";
        ClientSize = new Size(620, 380);
        MinimumSize = new Size(600, 410);
        Font = new Font("Microsoft YaHei UI", 10);
        BackColor = Color.FromArgb(246, 248, 247);
        _tray = new TrayLifetime(this, "音趴 · 本地音频", OpenLocalRoom, () => RestartApplication());
        _host = new AudioHost(directory);
        var taskbar = new TaskbarPlayer(_host.Taskbar);
        _host.LocalPairingCompleted += () => BeginInvoke(new Action(() => { RefreshState(); _tray.Hide(); }));
        var layout = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown,
            WrapContents = false, Padding = new Padding(24), AutoScroll = true };
        layout.Controls.Add(new Label { Text = "把音乐交给你的 USB DAC", AutoSize = true, Font = new Font(Font.FontFamily, 18, FontStyle.Bold) });
        layout.Controls.Add(new Label { Text = "本机房间可自动配对；其他网页在音频输出中输入配对码。关闭或最小化窗口后驻留托盘；在托盘菜单中退出。", AutoSize = true, MaximumSize = new Size(560, 0), Margin = new Padding(0, 14, 0, 8) });
        _code.Font = new Font(Font.FontFamily, 26, FontStyle.Bold);
        _code.AutoSize = true;
        layout.Controls.Add(_code);
        var reset = new Button { Text = "更换配对码并断开已配对网页", AutoSize = true };
        reset.Click += async (_, _) => { await _host.ResetPairingAsync(); RefreshState(); };
        layout.Controls.Add(reset);
        _status.AutoSize = true;
        _status.MaximumSize = new Size(560, 0);
        _status.Margin = new Padding(0, 16, 0, 8);
        layout.Controls.Add(_status);
        _path.AutoSize = true;
        _path.MaximumSize = new Size(560, 0);
        layout.Controls.Add(_path);
        var browse = new Button { Text = "选择已有 mpv.exe…", AutoSize = true, Margin = new Padding(0, 12, 0, 0) };
        browse.Click += async (_, _) =>
        {
            using var dialog = new OpenFileDialog { Filter = "mpv 播放器 (mpv.exe)|mpv.exe", CheckFileExists = true };
            if (dialog.ShowDialog(this) != DialogResult.OK) return;
            try { await _host.SelectMpvAsync(dialog.FileName); RefreshState(); }
            catch (Exception ex) { MessageBox.Show(this, ex.Message, "无法使用 mpv"); }
        };
        layout.Controls.Add(browse);
        Controls.Add(layout);
        _timer.Tick += (_, _) => RefreshState();
        Shown += async (_, _) =>
        {
            try
            {
                await _host.StartAsync();
                if (_closing) return;
                _ready = true; _timer.Start(); RefreshState();
                if (localRoom) OpenLocalRoom();
                else if (background) _tray.Hide();
            }
            catch (Exception) when (_closing) { }
            catch (Exception ex) { MessageBox.Show(this, "音频助手启动失败：" + ex.Message); _tray.Exit(); }
        };
        // TrayLifetime handles ordinary minimize-to-tray first. Keep the message pump
        // alive while Kestrel and pending mpv commands drain on a worker thread.
        FormClosing += async (_, e) =>
        {
            if (e.Cancel || _stopped) return;
            e.Cancel = true;
            if (_closing) return;
            _closing = true;
            taskbar.Dispose();
            _timer.Stop();
            Hide();
            await Task.Yield();
            try { await _host.ShutdownAsync().WaitAsync(TimeSpan.FromSeconds(3)); }
            catch (Exception ex) { Debug.WriteLine(ex); }
            _stopped = true;
            Close();
        };
        FormClosed += (_, _) => { taskbar.Dispose(); _timer.Dispose(); _tray.Dispose(); };
        RefreshState();
    }

    public void ShowDesktopWindow() => _tray.Show();
    public void RestartFromCommand(bool openRoom = false) => RestartApplication(openRoom);
    public void ExitFromCommand() => _tray.Exit();

    private void RestartApplication(bool openRoom = false)
    {
        try
        {
            var start = new ProcessStartInfo(Application.ExecutablePath) { UseShellExecute = false, CreateNoWindow = true };
            start.ArgumentList.Add("--after-process=" + Environment.ProcessId);
            if (openRoom) start.ArgumentList.Add("--local-room");
            Process.Start(start);
            _tray.Exit();
        }
        catch (Exception ex) { MessageBox.Show(this, "无法重启音频助手：" + ex.Message, "Better Music Party"); }
    }

    public void OpenLocalRoom()
    {
        if (!_ready) { _tray.Show(); return; }
        try
        {
            var url = _host.PrepareLocalPairing();
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
        }
        catch (Exception ex) { _tray.Show(); MessageBox.Show(this, "无法打开本机房间：" + ex.Message); }
    }

    private void RefreshState()
    {
        _code.Text = _host.PairCode;
        _status.Text = _host.Message;
        _path.Text = _host.MpvPath is { } path ? "mpv：" + path : "尚未找到 mpv；在网页启用时会自动下载安装，也可在这里选择已有版本。";
    }
}
