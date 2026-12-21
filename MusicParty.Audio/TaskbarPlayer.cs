using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Runtime.InteropServices;
using Microsoft.Win32;

namespace MusicParty.Audio;

internal sealed class TaskbarPlayer : Form
{
    private readonly TaskbarBridge _bridge;
    private readonly WindowsTransport _transport;
    private long _toneCheck;
    private bool _lightInk;
    private readonly System.Windows.Forms.Timer _timer = new() { Interval = 450 };
    private Task<TaskbarSpace?>? _reading;
    private TaskbarSpace? _space;
    private long _lastProbe;
    private long _lastTheme;
    private MiniFrame? _painted;
    private bool _light;
    private bool _hover;
    private string? _hot, _pressed;
    private MiniFrame? _down;
    private Rectangle _location;
    private float _scale;
    private bool _refresh;
    private readonly Dictionary<string, RectangleF> _buttons = new();

    internal TaskbarPlayer(TaskbarBridge bridge)
    {
        _bridge = bridge;
        _transport = new WindowsTransport(bridge);
        Text = "音趴 · 任务栏播放器";
        ShowInTaskbar = false;
        FormBorderStyle = FormBorderStyle.None;
        AutoScaleMode = AutoScaleMode.None;
        StartPosition = FormStartPosition.Manual;
        TopMost = true;
        _timer.Tick += (_, _) => TickPlayer();
        _timer.Start();
    }

    protected override bool ShowWithoutActivation => true;
    protected override CreateParams CreateParams
    {
        get
        {
            var props = base.CreateParams;
            props.ExStyle |= 0x08000000 | 0x80000 | 0x80; // NOACTIVATE | LAYERED | TOOLWINDOW
            return props;
        }
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x21) { m.Result = 3; return; } // WM_MOUSEACTIVATE: MA_NOACTIVATE
        if (m.Msg is 0x1a or 0x7e or 0x02e0) { _lastTheme = _lastProbe = 0; _refresh = true; }
        base.WndProc(ref m);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) { _timer.Dispose(); _transport.Dispose(); }
        base.Dispose(disposing);
    }

    private void TickPlayer()
    {
        try
        {
            var frame = _bridge.Frame;
            _transport.Refresh(frame?.SystemMedia == true ? Handle : 0, frame);
            if (frame == null || !frame.ShowBar)
            {
                _timer.Interval = 450;
                _lastProbe = 0;
                _space = null;
                Dismiss();
                return;
            }
            _timer.Interval = 200;
            var now = Environment.TickCount64;
            if (_reading is { IsCompleted: true })
            {
                _space = _reading.GetAwaiter().GetResult();
                _reading = null;
            }
            if (_reading == null && (_lastProbe == 0 || now - _lastProbe >= 1800))
            {
                _lastProbe = now;
                _reading = Task.Run(TaskbarSpace.Read);
            }
            if (_reading != null && now - _lastProbe > 2300) _space = null;
            var box = _space?.Available(IsHandleCreated ? Handle : 0) ?? Rectangle.Empty;
            if (box.IsEmpty)
            {
                Dismiss();
                _bridge.Placement(frame, false);
                return;
            }
            if (_lastTheme == 0 || now - _lastTheme > 8000)
            {
                _lastTheme = now;
                var light = Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
                    "SystemUsesLightTheme", 1) is not 0;
                _refresh |= _light != light;
                _light = light;
            }
            if (box != _location || now - _toneCheck > 1900)
            {
                // TranslucentTB can reveal a dark wallpaper in the light system theme.
                // Read only the two adjacent taskbar pixels, never a screenshot.
                var tone = LightInk(box, _lightInk, _light);
                _refresh |= tone != _lightInk;
                _lightInk = tone;
                _toneCheck = now;
            }
            if (!Visible || _location != box || !ReferenceEquals(_painted, frame) || _refresh)
            {
                if (_location != box || _painted?.Track != frame.Track) ClearPointer();
                _location = box;
                _scale = _space!.Dpi / 96f;
                _painted = frame;
                _refresh = false;
                if (!IsHandleCreated) Bounds = box;
                Redraw();
                if (!Visible) Show();
            }
            // WinForms can show a tool window just below the shell even with TopMost set.
            // Only raise it when Explorer itself owns this empty point, never over another widget.
            var middle = new Point(box.Left + box.Width / 2, box.Top + box.Height / 2);
            var hit = WindowFromPoint(middle);
            if (hit != Handle && GetAncestor(hit, 2) == _space!.Tray)
                SetWindowPos(Handle, -1, 0, 0, 0, 0, 0x13); // TOPMOST, NOACTIVATE | NOMOVE | NOSIZE
            _bridge.Placement(frame, Visible && WindowFromPoint(middle) == Handle);
        }
        catch (Exception)
        {
            // Fail closed on an Explorer/DPI/device transition. Never affect mpv.
            Dismiss();
            _space = null;
        }
    }

    private void ClearPointer()
    {
        _hover = false;
        _hot = _pressed = null;
        _down = null;
        Cursor = Cursors.Default;
    }

    private void Dismiss()
    {
        if (Visible) Hide();
        if (_painted != null) ClearPointer();
        _painted = null;
        _buttons.Clear();
    }

    private string? Hit(Point point)
    {
        if (_scale <= 0) return null;
        foreach (var item in _buttons)
            if (item.Value.Contains(point.X / _scale, point.Y / _scale)) return item.Key;
        return null;
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        base.OnMouseMove(e);
        if (!_hover) { _hover = true; RefreshPointer(); }
        var hit = Hit(e.Location);
        if (hit == _hot) return;
        _hot = hit;
        Cursor = hit == null ? Cursors.Default : Cursors.Hand;
        RefreshPointer();
    }

    protected override void OnMouseLeave(EventArgs e)
    {
        base.OnMouseLeave(e);
        ClearPointer();
        RefreshPointer();
    }

    protected override void OnMouseWheel(MouseEventArgs e)
    {
        if (_hover && _painted is { VolumeLink: true } frame && Math.Abs(e.Delta) >= 120 &&
            e.X >= 5 * _scale && e.X <= _location.Height - 4 * _scale &&
            e.Y >= 4 * _scale && e.Y <= _location.Height - 4 * _scale && _space?.Available(Handle) == _location)
            _bridge.Click(frame, e.Delta > 0 ? "volumeUp" : "volumeDown");
        else base.OnMouseWheel(e);
    }

    protected override void OnMouseDown(MouseEventArgs e)
    {
        base.OnMouseDown(e);
        if (e.Button != MouseButtons.Left) return;
        _down = _painted;
        _pressed = Hit(e.Location);
        RefreshPointer();
    }

    protected override void OnMouseUp(MouseEventArgs e)
    {
        base.OnMouseUp(e);
        if (e.Button == MouseButtons.Left && _pressed != null && _down != null && Hit(e.Location) == _pressed
            && _space?.Available(Handle) == _location)
            _bridge.Click(_down, _pressed);
        _down = null;
        _pressed = null;
        RefreshPointer();
    }

    private void RefreshPointer()
    {
        if (!Visible || _painted == null) return;
        try { Redraw(); }
        catch (Exception) { Dismiss(); }
    }

    private void Redraw()
    {
        if (_painted == null || _location.IsEmpty) return;
        using var bmp = Render(_painted, _location.Size, _scale, !_lightInk, _hover, _hot, _pressed, _buttons);
        Present(Handle, _location, bmp);
    }

    [DllImport("gdi32")] private static extern uint GetPixel(nint dc, int x, int y);
    private static bool LightInk(Rectangle area, bool previous, bool lightSystem)
    {
        static double Brightness(uint pixel) => .2126 * (pixel & 255) + .7152 * (pixel >> 8 & 255) + .0722 * (pixel >> 16 & 255);
        var dc = GetDC(0);
        if (dc == 0) return !lightSystem;
        try
        {
            var a = GetPixel(dc, area.Left + area.Width / 4, area.Top - 2);
            var b = GetPixel(dc, area.Left + area.Width * 2 / 3, area.Bottom + 1);
            if (a == uint.MaxValue || b == uint.MaxValue) return !lightSystem;
            var value = (Brightness(a) + Brightness(b)) / 2;
            return value < 119 || (previous && value < 136);
        }
        finally { ReleaseDC(0, dc); }
    }

    internal static Bitmap DecodeCover(byte[] bgr)
    {
        if (bgr.Length != MiniFrame.CoverSize * MiniFrame.CoverSize * 3) throw new ArgumentException("Invalid thumbnail");
        var image = new Bitmap(MiniFrame.CoverSize, MiniFrame.CoverSize, PixelFormat.Format24bppRgb);
        var pixels = image.LockBits(new Rectangle(Point.Empty, image.Size), ImageLockMode.WriteOnly, image.PixelFormat);
        try { Marshal.Copy(bgr, 0, pixels.Scan0, bgr.Length); }
        finally { image.UnlockBits(pixels); }
        return image;
    }

    private static GraphicsPath Rounded(RectangleF box, float r)
    {
        var path = new GraphicsPath();
        float d = 2 * r;
        path.AddArc(box.X, box.Y, d, d, 180, 90);
        path.AddArc(box.Right - d, box.Y, d, d, 270, 90);
        path.AddArc(box.Right - d, box.Bottom - d, d, d, 0, 90);
        path.AddArc(box.X, box.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    internal static Bitmap Render(MiniFrame frame, Size size, float scale, bool light, bool hover,
        string? hot, string? pressed, Dictionary<string, RectangleF> buttons)
    {
        buttons.Clear();
        var bmp = new Bitmap(size.Width, size.Height, PixelFormat.Format32bppPArgb);
        using var g = Graphics.FromImage(bmp);
        g.ScaleTransform(scale, scale);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        float w = size.Width / scale, h = size.Height / scale, cy = h / 2;
        var highContrast = SystemInformation.HighContrast;
        var ink = highContrast ? SystemColors.WindowText : light ? Color.FromArgb(12, 17, 25) : Color.White;
        var muted = highContrast ? ink : light ? Color.FromArgb(218, 13, 22, 35) : Color.FromArgb(225, 249, 251, 255);
        // Alpha 1 keeps the hover hit area while the real taskbar shows through.
        var paper = highContrast ? SystemColors.Window : Color.FromArgb(hover ? (light ? 64 : 72) : 1, light ? Color.White : Color.Black);
        using var panel = Rounded(new RectangleF(.5f, .5f, w - 1, h - 1), 8f);
        using var fill = new SolidBrush(paper);
        g.FillPath(fill, panel);
        if (highContrast) { using var edge = new Pen(ink, 1); g.DrawPath(edge, panel); }
        using var icon = new Font("Segoe Fluent Icons", 13.5f, FontStyle.Regular, GraphicsUnit.Pixel);
        using var center = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
        var sleeve = new RectangleF(5, 4.5f, h - 9, h - 9);
        using (var shape = Rounded(sleeve, 5f))
        {
            if (frame.Cover is { Length: MiniFrame.CoverSize * MiniFrame.CoverSize * 3 } cover)
            {
                using var image = DecodeCover(cover);
                var save = g.Save();
                g.SetClip(shape);
                g.DrawImage(image, sleeve);
                g.Restore(save);
            }
            else
            {
                using var tone = new SolidBrush(ink);
                using var music = new Font("Segoe Fluent Icons", 21, FontStyle.Regular, GraphicsUnit.Pixel);
                g.DrawString("\uE8D6", music, tone, sleeve, center);
            }
        }
        float right = w - 5, step = Math.Min(h - 3, 29);
        void Button(string action, string glyph, Color color, bool active = true)
        {
            var bounds = new RectangleF(right - step, cy - step / 2, step, step);
            if (active) buttons.Add(action, bounds);
            if (hot == action && active)
            {
                int alpha = pressed == action && active ? 52 : hot == action && active ? 31 : 17;
                using var highlight = new SolidBrush(Color.FromArgb(alpha, ink));
                using var shape = Rounded(RectangleF.Inflate(bounds, -1, -1), 5);
                g.FillPath(highlight, shape);
            }
            using var brush = new SolidBrush(color);
            g.DrawString(glyph, icon, brush, bounds, center);
            right -= step;
        }
        if (hover)
        {
            if (frame.CanPause) Button("pause", frame.Playing ? "\uE769" : "\uE768", ink);
            if (frame.CanSkip) Button("next", "\uE893", ink);
            if (frame.CanHeart || frame.Liked) Button("heart", frame.Liked ? "\uEB52" : "\uEB51",
                frame.Liked ? Color.FromArgb(221, 47, 87) : ink, frame.CanHeart && !frame.Liked);
            Button("hide", "\uE70D", ink);
        }
        var x = sleeve.Right + 9;
        var textWidth = right - x - 6;
        if (textWidth > 38)
        {
            using var align = new StringFormat(StringFormat.GenericTypographic)
            {
                FormatFlags = StringFormatFlags.NoWrap,
                Trimming = StringTrimming.EllipsisCharacter,
                LineAlignment = StringAlignment.Center
            };
            var small = h < 35;
            using var title = new Font("Segoe UI Semibold", small ? 11.5f : 13f, FontStyle.Regular, GraphicsUnit.Pixel);
            using var detail = new Font("Microsoft YaHei UI", small ? 10f : 11.5f, FontStyle.Regular, GraphicsUnit.Pixel);
            using var text = new SolidBrush(ink);
            using var secondary = new SolidBrush(muted);
            var sub = hover && frame is { VolumeLink: true, VolumePercent: int pct }
                ? $"DC04U  {pct}%  ·  封面滚轮调节" : string.IsNullOrWhiteSpace(frame.Lyric) ? frame.Artist : frame.Lyric;
            var top = new RectangleF(x, sub.Length == 0 ? 0 : cy - 16, textWidth, sub.Length == 0 ? h : 17);
            if (!highContrast)
            {
                using var shade = new SolidBrush(Color.FromArgb(light ? 88 : 106, light ? Color.White : Color.Black));
                var shadow = top;
                shadow.Offset(0, 1 / scale);
                g.DrawString(frame.Title, title, shade, shadow, align);
                if (sub.Length > 0) g.DrawString(sub, detail, shade, new RectangleF(x, cy - 1 + 1 / scale, textWidth, 16.5f), align);
            }
            g.DrawString(frame.Title, title, text, top, align);
            if (sub.Length > 0)
                g.DrawString(sub, detail, secondary, new RectangleF(x, cy - 1, textWidth, 16.5f), align);
        }
        return bmp;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    private struct Blend { public byte Op, Flags, Alpha, Format; }
    [DllImport("user32")] private static extern nint GetDC(nint hwnd);
    [DllImport("user32")] private static extern bool SetWindowPos(nint hwnd, nint after, int x, int y, int w, int h, uint flags);
    [DllImport("user32")] private static extern nint WindowFromPoint(Point pt);
    [DllImport("user32")] private static extern nint GetAncestor(nint window, uint flags);
    [DllImport("user32")] private static extern int ReleaseDC(nint hwnd, nint dc);
    [DllImport("gdi32")] private static extern nint CreateCompatibleDC(nint dc);
    [DllImport("gdi32")] private static extern nint SelectObject(nint dc, nint obj);
    [DllImport("gdi32")] private static extern bool DeleteDC(nint dc);
    [DllImport("gdi32")] private static extern bool DeleteObject(nint obj);
    [DllImport("user32")] private static extern bool UpdateLayeredWindow(nint hwnd, nint dest, ref Point pos,
        ref Size size, nint source, ref Point origin, int key, ref Blend blend, int flags);

    private static void Present(nint hwnd, Rectangle bounds, Bitmap bmp)
    {
        var screen = GetDC(0);
        var dc = CreateCompatibleDC(screen);
        nint bitmap = 0, prev = 0;
        try
        {
            bitmap = bmp.GetHbitmap(Color.FromArgb(0));
            prev = SelectObject(dc, bitmap);
            var pos = bounds.Location;
            var size = bounds.Size;
            var origin = Point.Empty;
            var blend = new Blend { Alpha = 255, Format = 1 };
            if (!UpdateLayeredWindow(hwnd, screen, ref pos, ref size, dc, ref origin, 0, ref blend, 2))
                throw new InvalidOperationException("任务栏窗口暂不可用");
        }
        finally
        {
            if (prev != 0) SelectObject(dc, prev);
            if (bitmap != 0) DeleteObject(bitmap);
            DeleteDC(dc);
            ReleaseDC(0, screen);
        }
    }
}
