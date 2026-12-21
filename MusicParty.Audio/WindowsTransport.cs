using System.Drawing.Imaging;
using Windows.Media;
using Windows.Storage.Streams;

namespace MusicParty.Audio;

// Bind directly to our tool window, without a second media player, silent audio,
// a global keyboard hook, or interception of another application's session.
internal sealed class WindowsTransport(TaskbarBridge bridge) : IDisposable
{
    private SystemMediaTransportControls? _controls;
    private MiniFrame? _last;
    private InMemoryRandomAccessStream? _art;
    private int _generation;
    private long _tryAfter;
    internal bool Enabled => _controls is { IsEnabled: true };

    public void Refresh(nint hwnd, MiniFrame? frame)
    {
        if (frame is not { SystemMedia: true } || frame.Title.Length == 0 || !frame.Valid)
        {
            Dispose();
            return;
        }
        if (ReferenceEquals(_last, frame) || Environment.TickCount64 < _tryAfter) return;
        try
        {
            if (_controls == null)
            {
                _controls = SystemMediaTransportControlsInterop.GetForWindow(hwnd);
                _controls.ButtonPressed += OnButton;
                _controls.IsEnabled = true;
            }
            var previous = _last;
            _last = frame;
            _controls.IsPauseEnabled = frame.CanPause && frame.Playing;
            _controls.IsPlayEnabled = frame.CanPause && !frame.Playing;
            _controls.IsNextEnabled = frame.CanSkip;
            _controls.IsPreviousEnabled = false;
            _controls.IsStopEnabled = false;
            _controls.PlaybackStatus = frame.Playing ? MediaPlaybackStatus.Playing : MediaPlaybackStatus.Paused;
            if (previous?.Track != frame.Track || previous.Session != frame.Session ||
                previous.Title != frame.Title || previous.Artist != frame.Artist || previous.Cover != frame.Cover)
            {
                var display = _controls.DisplayUpdater;
                display.ClearAll();
                display.Type = MediaPlaybackType.Music;
                display.MusicProperties.Title = frame.Title;
                display.MusicProperties.Artist = frame.Artist;
                display.Update();
                var version = ++_generation;
                _art?.Dispose();
                _art = null;
                if (frame.Cover != null) _ = SetCoverAsync(display, frame.Cover, version);
            }
            if (frame.Duration > 0)
            {
                var end = TimeSpan.FromSeconds(frame.Duration);
                _controls.UpdateTimelineProperties(new SystemMediaTransportControlsTimelineProperties
                {
                    StartTime = TimeSpan.Zero, MinSeekTime = TimeSpan.Zero,
                    Position = TimeSpan.FromSeconds(Math.Min(frame.Position, frame.Duration)),
                    EndTime = end, MaxSeekTime = end
                });
            }
            bridge.MediaReady(true);
        }
        catch (Exception)
        {
            Dispose();
            _tryAfter = Environment.TickCount64 + 12000;
            bridge.MediaReady(false);
        }
    }

    private async Task SetCoverAsync(SystemMediaTransportControlsDisplayUpdater display, byte[] bgr, int version)
    {
        InMemoryRandomAccessStream? stream = null;
        try
        {
            using var cover = TaskbarPlayer.DecodeCover(bgr);
            using var png = new MemoryStream();
            cover.Save(png, ImageFormat.Png);
            stream = new InMemoryRandomAccessStream();
            using (var writer = new DataWriter(stream))
            {
                writer.WriteBytes(png.ToArray());
                await writer.StoreAsync();
                writer.DetachStream();
            }
            if (version != _generation || _controls == null) return;
            stream.Seek(0);
            display.Thumbnail = RandomAccessStreamReference.CreateFromStream(stream);
            display.Update();
            _art = stream;
            stream = null;
        }
        catch (Exception) { /* Artwork is optional. Keep the transport alive. */ }
        finally { stream?.Dispose(); }
    }

    internal static string? ActionFor(MiniFrame frame, SystemMediaTransportControlsButton button) => button switch
    {
        SystemMediaTransportControlsButton.Play when frame.CanPause && !frame.Playing => "pause",
        SystemMediaTransportControlsButton.Pause when frame.CanPause && frame.Playing => "pause",
        SystemMediaTransportControlsButton.Next when frame.CanSkip => "next",
        _ => null
    };

    private void OnButton(SystemMediaTransportControls sender, SystemMediaTransportControlsButtonPressedEventArgs args)
    {
        if (_last is { SystemMedia: true } frame && ActionFor(frame, args.Button) is { } action)
            bridge.Click(frame, action);
    }

    public void Dispose()
    {
        if (_controls == null) return;
        var controls = _controls;
        _controls = null;
        _last = null;
        _generation++;
        try
        {
            controls.ButtonPressed -= OnButton;
            controls.PlaybackStatus = MediaPlaybackStatus.Closed;
            controls.IsEnabled = false;
            controls.DisplayUpdater.ClearAll();
            controls.DisplayUpdater.Update();
        }
        catch (Exception) { }
        _art?.Dispose();
        _art = null;
        bridge.MediaReady(false);
    }
}
