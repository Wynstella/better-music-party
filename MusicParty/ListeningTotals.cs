using System.Diagnostics;
using System.Text.Json;

namespace MusicParty;

public sealed class ListeningTotals
{
    private record Sample(string Playback, double Position, double Time);
    private readonly object _gate = new();
    private readonly string _path;
    private readonly Func<double> _now;
    private readonly Dictionary<string, Sample> _samples = new();
    private readonly Dictionary<string, double> _creditedThrough = new();
    private readonly Dictionary<string, double> _totals;
    private bool _dirty;

    public ListeningTotals(IConfiguration config, ILogger<ListeningTotals> logger) : this(
        Path.Combine(config["DataPath"] ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MusicParty"), "listening-totals.json"),
        logger) { }

    public ListeningTotals(string path, ILogger<ListeningTotals> logger, Func<double>? clock = null)
    {
        _path = path;
        _now = clock ?? (() => (double)Stopwatch.GetTimestamp() / Stopwatch.Frequency);
        _totals = new();
        try
        {
            if (File.Exists(path))
                _totals = JsonSerializer.Deserialize<Dictionary<string, double>>(File.ReadAllText(path)) ?? new();
        }
        catch (JsonException)
        {
            _path += ".recovered";
            if (File.Exists(_path))
            {
                try { _totals = JsonSerializer.Deserialize<Dictionary<string, double>>(File.ReadAllText(_path)) ?? new(); }
                catch (JsonException) { _path += "." + Guid.NewGuid().ToString("N"); }
            }
            logger.LogWarning("Original listening totals could not be read.");
        }
    }

    public long Seconds(string user)
    {
        lock (_gate) return (long)_totals.GetValueOrDefault(user);
    }

    public void End(string connection)
    {
        lock (_gate) _samples.Remove(connection);
    }

    public void Report(string connection, string user, string playback, double position, ListeningReports? reports = null, string? name = null)
    {
        lock (_gate)
        {
            var now = _now();
            var previous = _samples.GetValueOrDefault(connection);
            _samples[connection] = new(playback, position, now);
            if (previous?.Playback != playback) return;
            var elapsed = now - previous.Time;
            var progress = position - previous.Position;
            if (elapsed <= 0 || elapsed > 9 || progress <= 0 || progress > elapsed + 1.25) return;

            // Only credit the part of this playback interval that another tab has not counted.
            var start = now - Math.Min(elapsed, progress);
            var credit = now - Math.Max(start, _creditedThrough.GetValueOrDefault(user));
            if (credit <= 0) return;
            _creditedThrough[user] = now;
            reports?.Credit(user, name ?? user, playback, now-credit, now);
            _totals[user] = _totals.GetValueOrDefault(user) + credit;
            _dirty = true;
        }
    }

    public void Save()
    {
        lock (_gate)
        {
            if (!_dirty) return;
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(_path))!);
            File.WriteAllText(_path + ".tmp", JsonSerializer.Serialize(_totals));
            File.Move(_path + ".tmp", _path, true);
            _dirty = false;
        }
    }
}
