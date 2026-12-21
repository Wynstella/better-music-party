using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;

namespace MusicParty.Audio;

// We only observe Explorer. This is not an appbar or an Explorer child window.
internal sealed record TaskbarSpace(nint Tray, Rectangle Bounds, int Dpi, Rectangle[] Buttons)
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Rect
    {
        public int Left, Top, Right, Bottom;
        public readonly Rectangle Value => Rectangle.FromLTRB(Left, Top, Right, Bottom);
    }

    [DllImport("user32", CharSet = CharSet.Unicode)] private static extern nint FindWindow(string name, string? title);
    [DllImport("user32")] private static extern bool GetWindowRect(nint window, out Rect rect);
    [DllImport("user32")] private static extern uint GetDpiForWindow(nint window);
    [DllImport("user32")] private static extern bool IsWindowVisible(nint window);
    [DllImport("user32")] private static extern bool IsIconic(nint window);
    private delegate bool Visitor(nint hwnd, nint arg);
    [DllImport("user32")] private static extern bool EnumWindows(Visitor visit, nint parameter);
    [DllImport("user32")] private static extern nint WindowFromPoint(Point pt);
    [DllImport("user32")] private static extern nint GetAncestor(nint hwnd, uint flags);
    [DllImport("user32", EntryPoint = "GetWindowLongW")] private static extern int WindowStyle(nint hwnd, int index);
    [DllImport("user32")] private static extern nint GetForegroundWindow();
    [DllImport("user32", CharSet = CharSet.Unicode)] private static extern int GetClassName(nint window, StringBuilder cls, int size);
    [DllImport("dwmapi")] private static extern int DwmGetWindowAttribute(nint hwnd, uint attribute, out int value, uint size);
    [DllImport("dwmapi", EntryPoint = "DwmGetWindowAttribute")] private static extern int FrameBounds(nint hwnd, uint attribute, out Rect rect, uint size);

    private static Rectangle VisibleFrame(nint window, Rect fallback) =>
        FrameBounds(window, 9, out var frame, 16) == 0 ? frame.Value : fallback.Value;

    private static bool Shown(nint window) => window != 0 && IsWindowVisible(window) && !IsIconic(window)
        && (DwmGetWindowAttribute(window, 14, out var cloaked, 4) != 0 || cloaked == 0);

    // Run on an MTA worker. A stalled UIA provider must not stall audio or the UI.
    public static TaskbarSpace? Read()
    {
        try
        {
            var tray = FindWindow("Shell_TrayWnd", null);
            if (!Shown(tray) || !GetWindowRect(tray, out var rect)) return null;
            var bounds = rect.Value;
            var dpi = (int)GetDpiForWindow(tray);
            if (dpi is < 72 or > 768 || bounds.Width <= bounds.Height) return null;
            var root = AutomationElement.FromHandle(tray);
            var query = new OrCondition(new[] { ControlType.Button, ControlType.SplitButton, ControlType.CheckBox,
                ControlType.Edit, ControlType.ListItem, ControlType.MenuItem, ControlType.Hyperlink }
                .Select(type => new PropertyCondition(AutomationElement.ControlTypeProperty, type)).ToArray());
            var cache = new CacheRequest { AutomationElementMode = AutomationElementMode.None };
            cache.Add(AutomationElement.BoundingRectangleProperty);
            cache.Add(AutomationElement.ClassNameProperty);
            var blocks = new List<Rectangle>();
            var hasApps = false;
            var hasTray = false;
            using (cache.Activate())
            {
                foreach (AutomationElement item in root.FindAll(TreeScope.Descendants, query))
                {
                    var r = item.Cached.BoundingRectangle;
                    if (r.IsEmpty || r.Width < 1 || r.Height < 1) continue;
                    var box = Rectangle.FromLTRB((int)Math.Floor(r.Left), (int)Math.Floor(r.Top),
                        (int)Math.Ceiling(r.Right), (int)Math.Ceiling(r.Bottom));
                    if (!bounds.IntersectsWith(box)) continue;
                    var type = item.Cached.ClassName;
                    hasApps |= type == "ToggleButton" || type.StartsWith("Taskbar.", StringComparison.Ordinal);
                    hasTray |= type.StartsWith("SystemTray.", StringComparison.Ordinal);
                    blocks.Add(box);
                }
            }
            return hasApps && hasTray ? new(tray, bounds, dpi, blocks.ToArray()) : null;
        }
        catch (Exception) { return null; } // Explorer can be rebuilding its XAML tree.
    }

    public Rectangle Available(nint self)
    {
        if (Tray != FindWindow("Shell_TrayWnd", null) || !Shown(Tray) || !GetWindowRect(Tray, out var now)
            || now.Value != Bounds || GetDpiForWindow(Tray) != Dpi) return Rectangle.Empty;
        var screen = Screen.FromHandle(Tray).Bounds;
        if (!screen.Contains(Bounds) || Bounds.Bottom != screen.Bottom) return Rectangle.Empty;

        var active = GetForegroundWindow();
        if (active != 0 && active != Tray && active != self)
        {
            var name = new StringBuilder(96);
            GetClassName(active, name, name.Capacity);
            var cls = name.ToString();
            if (cls is "Windows.UI.Core.CoreWindow" or "XamlExplorerHostIslandWindow" or "ControlCenterWindow"
                or "TopLevelWindowForOverflowXamlIsland" or "NotifyIconOverflowWindow" or "#32768")
                return Rectangle.Empty;
            if (cls is not ("Progman" or "WorkerW") && GetWindowRect(active, out var fg) && VisibleFrame(active, fg).Contains(screen))
                return Rectangle.Empty;
        }

        // Respect other widgets that render independently above the taskbar.
        var occupied = new List<Rectangle>(Buttons);
        // A non-topmost taskbar can have hundreds of hidden windows ahead of it.
        // Enumerate to the actual tray, excluding resize shadows and input-transparent
        // fullscreen surfaces (wallpaper, cursor effects). Small widgets still reserve space.
        var foundTray = false;
        EnumWindows((other, _) =>
        {
            if (other == Tray) { foundTray = true; return false; }
            if (other == self || !IsWindowVisible(other) || !GetWindowRect(other, out var r)
                || !Bounds.IntersectsWith(r.Value) || !Shown(other)) return true;
            var visual = VisibleFrame(other, r);
            if (!Bounds.IntersectsWith(visual)) return true;
            if (visual.Height > Bounds.Height * 3 && (WindowStyle(other, -20) & 0x80000) != 0)
            {
                var overlap = Rectangle.Intersect(visual, Bounds);
                var middle = new Point(overlap.Left + overlap.Width / 2, overlap.Top + overlap.Height / 2);
                if (GetAncestor(WindowFromPoint(middle), 2) != other) return true;
            }
            occupied.Add(visual);
            return true;
        }, 0);
        if (!foundTray) return Rectangle.Empty;
        var result = Fit(Bounds, Dpi, occupied);
        if (result.IsEmpty) return result;
        // During shell changes, never put the first visible frame over another app.
        foreach (int x in new[] { result.Left + 7, result.Left + result.Width / 2, result.Right - 7 })
        {
            var hit = GetAncestor(WindowFromPoint(new Point(x, result.Top + result.Height / 2)), 2);
            if (hit != Tray && (self == 0 || hit != self)) return Rectangle.Empty;
        }
        return result;
    }

    internal static Rectangle Fit(Rectangle bar, int dpi, IEnumerable<Rectangle> occupied)
    {
        int Px(int dip) => (int)Math.Round(dip * dpi / 96.0);
        var height = Math.Min(Px(40), bar.Height - Px(6));
        if (height < Px(30)) return Rectangle.Empty;
        var top = bar.Top + (bar.Height - height) / 2;
        var left = bar.Left + Px(12);
        var right = bar.Right - Px(12);
        var best = Rectangle.Empty;
        // Prefer the first full-width slot. If none fits, shrink in the widest gap.
        foreach (var rect in occupied.Where(bar.IntersectsWith).OrderBy(b => b.Left)
            .Append(new Rectangle(bar.Right, top, 1, 1)))
        {
            var width = Math.Min(Px(304), Math.Min(right, rect.Left - Px(12)) - left);
            if (width >= Px(176) && width > best.Width)
                best = new Rectangle(left, top, width, height);
            if (width == Px(304)) break;
            left = Math.Max(left, rect.Right + Px(12));
        }
        return best;
    }
}
