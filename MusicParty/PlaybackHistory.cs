using System.Text.Json;
using MusicParty.MusicApi;

namespace MusicParty;

public record PlayedSong(string PlaybackId, Music Music, string ServiceName, string EnqueuerName, DateTimeOffset PlayedAt, DateTimeOffset? CompletedAt = null);
public record PlaybackHistoryState(long Revision, PlayedSong[] Entries);

// Keep metadata only: signed audio URLs and account credentials never enter the history file.
public sealed class PlaybackHistory
{
    public const int Limit = 200;
    private readonly string _path;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly List<PlayedSong> _entries = new();
    private long _revision;
    private readonly Func<DateTimeOffset> _clock;
    private DateTime _day;
    private bool _dirty;
    private static DateTime BeijingDay(DateTimeOffset instant) => instant.ToOffset(TimeSpan.FromHours(8)).Date;

    public PlaybackHistory(string path, Func<DateTimeOffset>? clock = null)
    {
        _path = path;
        _clock = clock ?? (() => DateTimeOffset.UtcNow);
        _day = BeijingDay(_clock());
        if (!File.Exists(path)) return;
        var saved = JsonSerializer.Deserialize<PlayedSong[]>(File.ReadAllText(path));
        if (saved is not null)
        {
            _entries.AddRange(saved.Where(song => BeijingDay(song.CompletedAt ?? song.PlayedAt) == _day).Take(Limit));
            _dirty = _entries.Count != saved.Length;
        }
    }

    private void RollDay()
    {
        var day = BeijingDay(_clock());
        if (day == _day) return;
        _day = day;
        _entries.Clear();
        _revision++;
        _dirty = true;
    }

    private async Task Save()
    {
        if (!_dirty) return;
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(_path))!);
        await File.WriteAllTextAsync(_path + ".tmp", JsonSerializer.Serialize(_entries));
        File.Move(_path + ".tmp", _path, true);
        _dirty = false;
    }

    public async Task<PlaybackHistoryState> Snapshot()
    {
        await _gate.WaitAsync();
        try { RollDay(); return new(_revision, _entries.ToArray()); }
        finally { _gate.Release(); }
    }

    public async Task<PlaybackHistoryState> Maintain()
    {
        await _gate.WaitAsync();
        try { RollDay(); await Save(); return new(_revision, _entries.ToArray()); }
        finally { _gate.Release(); }
    }

    public async Task<PlaybackHistoryState> Add(PlayedSong entry)
    {
        await _gate.WaitAsync();
        try
        {
            RollDay();
            entry = entry with { CompletedAt = entry.CompletedAt ?? _clock() };
            if (BeijingDay(entry.CompletedAt.Value) == _day && !_entries.Any(song => song.PlaybackId == entry.PlaybackId))
            {
                _entries.Insert(0, entry);
                if (_entries.Count > Limit) _entries.RemoveRange(Limit, _entries.Count - Limit);
                _revision++;
                _dirty = true;
            }
            await Save();
            return new(_revision, _entries.ToArray());
        }
        finally { _gate.Release(); }
    }
}
