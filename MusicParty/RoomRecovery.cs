using System.Text.Json;
using MusicParty.MusicApi;
namespace MusicParty;

internal static class StateFiles
{
    public static string Root(IConfiguration config) => config["DataPath"] ??
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MusicParty");

    public static void Write(string path, byte[] bytes)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);
        using (var file = new FileStream(path + ".tmp", FileMode.Create, FileAccess.Write, FileShare.None))
        {
            file.Write(bytes);
            file.Flush(true);
        }
        File.Move(path + ".tmp", path, true);
    }
}

public partial class MusicBroadcaster
{
    // Only base metadata is serialized. Playback URLs are resolved again on restart.
    private sealed record Checkpoint(MusicOrderAction? Current, double Seconds, bool Paused, MusicOrderAction[] Queue);
    private MusicOrderAction? _startingOrder;
    private double _resumeSeconds;
    private bool _resumePaused;
    private byte[]? _lastSaved;
    private string? _checkpointPath;

    private void LoadCheckpoint(IConfiguration config)
    {
        if (!config.GetValue<bool>("RoomRecovery")) return;
        var path = Path.Combine(StateFiles.Root(config), "room-state.json");
        _checkpointPath = path;
        if (File.Exists(config["RoomResumePath"]) || !File.Exists(path)) return;
        try
        {
            var state = JsonSerializer.Deserialize<Checkpoint>(File.ReadAllBytes(path));
            static bool Valid(MusicOrderAction? entry) => entry?.Music?.Id is { Length: >0 }
                && entry.Service is { Length: >0 } && entry.EnqueuerId != null && entry.ActionId != null;
            if (state?.Queue == null || state.Queue.Length > QueueCapacity || state.Queue.Any(x=>!Valid(x))
                || (state.Current != null && !Valid(state.Current))) throw new InvalidDataException();
            foreach (var order in state.Queue) _musicQueue.AddLast(order);
            if (_musicQueue.Count > 0) _queueRevision++;
            _startingOrder = state.Current;
            _startingLocalTrackId = state.Current?.Service == LocalTracks.Name ? state.Current.Music.Id : null;
            _resumeSeconds = Math.Max(0, state.Seconds);
            _resumePaused = state.Paused;
            _roomPaused = state.Paused && state.Current == null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException or InvalidDataException)
        {
            _checkpointPath = path + ".recovered";
            _logger.LogWarning("Room snapshot unavailable. Original left intact.");
        }
    }

    internal void SaveCheckpoint()
    {
        if (_checkpointPath is null) return;
        Checkpoint state;
        lock (_queueGate)
        lock (_likeLock)
        {
            var current = _startingOrder;
            var offset = _resumeSeconds;
            if (_nowPlaying is { } playing)
            {
                current = new(playing.music.PlaybackId, playing.music.AsMetadata(), playing.music.ServiceName,
                    playing.enqueuerId, _playingEnqueuerName);
                offset = _roomPaused ? _pausedPosition : playing.music.StartAt > DateTimeOffset.UtcNow
                    ? _pausedPosition : Math.Round(RoomPlaybackState.Position,3);
            }
            state = new(current,offset,_roomPaused || _resumePaused,_musicQueue.ToArray());
        }
        var bytes = JsonSerializer.SerializeToUtf8Bytes(state);
        if (_lastSaved != null && bytes.AsSpan().SequenceEqual(_lastSaved)) return;
        StateFiles.Write(_checkpointPath,bytes);
        _lastSaved = bytes;
    }
}

public sealed class RoomCheckpoints : BackgroundService
{
    private readonly MusicBroadcaster room;
    private readonly ILogger<RoomCheckpoints> logger;
    public RoomCheckpoints(MusicBroadcaster room, ILogger<RoomCheckpoints> logger)
    { this.room=room; this.logger=logger; }
    private void Save()
    {
        try { room.SaveCheckpoint(); }
        catch(Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException)
        { logger.LogWarning("Room checkpoint not saved. Retrying."); }
    }
    public override Task StartAsync(CancellationToken cancellationToken)
    {
        // BackgroundService may be stopped before its ExecuteAsync body gets a
        // chance to run. Save synchronously so the host always has a checkpoint
        // after the service has started.
        Save();
        return base.StartAsync(cancellationToken);
    }
    protected override async Task ExecuteAsync(CancellationToken token)
    {
        // Persist an initial snapshot before waiting for the periodic timer. This
        // makes service startup deterministic and gives recovery a usable file
        // even when the host is stopped during the first timer interval.
        Save();
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1));
        try { while(await timer.WaitForNextTickAsync(token)) Save(); }
        finally { Save(); }
    }
}
