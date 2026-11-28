namespace MusicParty.Desktop;

// Used only by the local desktop entry point; closing a window does not stop its service.
internal sealed class TrayLifetime : IDisposable
{
    private readonly Form _form;
    private readonly NotifyIcon _icon;
    private readonly ContextMenuStrip _menu;
    private bool _exiting;

    public TrayLifetime(Form form, string name, Action openRoom, Action? restart = null)
    {
        _form = form;
        form.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application;
        _menu = new ContextMenuStrip();
        _menu.Items.Add("显示窗口", null, (_, _) => Show());
        _menu.Items.Add("打开本机房间", null, (_, _) => openRoom());
        if (restart is not null) _menu.Items.Add("重启音频助手", null, (_, _) => restart());
        _menu.Items.Add(new ToolStripSeparator());
        _menu.Items.Add("退出", null, (_, _) => Exit());
        _icon = new NotifyIcon { Icon = form.Icon, Text = name, Visible = true, ContextMenuStrip = _menu };
        _icon.DoubleClick += (_, _) => Show();
        form.Resize += (_, _) => { if (form.WindowState == FormWindowState.Minimized) Hide(); };
        form.FormClosing += OnClosing;
    }

    public bool ExitRequested => _exiting;
    internal ContextMenuStrip Menu => _menu;
    public void Hide() { _form.Hide(); _form.ShowInTaskbar = false; }
    public void Show()
    {
        _form.ShowInTaskbar = true;
        _form.Show();
        _form.WindowState = FormWindowState.Normal;
        _form.Activate();
    }
    public void Exit() { _exiting = true; _form.Close(); }
    private void OnClosing(object? sender, FormClosingEventArgs e)
    {
        if (!_exiting && e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; Hide(); }
    }
    public void Dispose() { _icon.Visible = false; _icon.Dispose(); _menu.Dispose(); }
}
