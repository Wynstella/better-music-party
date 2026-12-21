using MusicParty.MusicApi;
using MusicParty.MusicApi.NeteaseCloudMusic;

namespace MusicParty;

public sealed class NeteaseListeningSync : BackgroundService
{
    private readonly UserManager _users;
    private readonly NeteaseCloudMusicApi? _api;
    private readonly MusicBroadcaster _room;
    private readonly ILogger<NeteaseListeningSync> _logger;
    private readonly TimeProvider _clock;
    private readonly object _gate = new();
    private readonly Dictionary<string, Sample> _samples = new();
    private readonly Dictionary<(string Account, string Playback), Entry> _entries = new();
    private record Sample(Guid Consent, string Playback, double Position, DateTimeOffset At);
    private enum Phase { Pending, Attempted, Started }
    private record Entry(string User, Guid Consent, string Account, string Id, string Album, double Duration)
    {
        public Phase State;
        public double Seconds;
        public DateTimeOffset Through;
    }

    public NeteaseListeningSync(UserManager users, IEnumerable<IMusicApi> apis, MusicBroadcaster room,
        ILogger<NeteaseListeningSync> logger, TimeProvider? clock = null)
    {
        _users = users;
        _api = apis.OfType<NeteaseCloudMusicApi>().FirstOrDefault();
        _room = room;
        _logger = logger;
        _clock = clock ?? TimeProvider.System;
    }

    public void End(string connection)
    {
        lock (_gate) _samples.Remove(connection);
    }

    public void Report(string connection, string user, PlayableMusic song, double position)
    {
        var login = _users.ListeningLogin(user);
        if (_api == null || song.ServiceName != _api.ServiceName || login.Consent is not Guid consent ||
            login.Account is not string account || !long.TryParse(song.Id, out var id) || id <= 0 ||
            !long.TryParse(song.AlbumId, out var album) || album <= 0 || !double.IsFinite(position))
        {
            End(connection);
            return;
        }
        lock (_gate)
        {
            var now = _clock.GetUtcNow();
            var previous = _samples.GetValueOrDefault(connection);
            _samples[connection] = new(consent, song.PlaybackId, position, now);
            if (previous == null || previous.Playback != song.PlaybackId || previous.Consent != consent) return;
            var elapsed = (now - previous.At).TotalSeconds;
            var delta = position - previous.Position;
            if (elapsed <= 0 || elapsed > 9 || delta <= 0 || delta > elapsed + .65) return;

            var key = (account, song.PlaybackId);
            if (!_entries.TryGetValue(key, out var entry) ||
                (entry.Consent != consent && _users.ListeningLogin(entry.User).Consent != entry.Consent))
                _entries[key] = entry = new(user, consent, account, song.Id, song.AlbumId!, song.Length / 1000d);
            // Count overlapping tabs only once. A seek or a reconnect never backfills missing time.
            var credit = Math.Min(delta, Math.Min(elapsed, (now - entry.Through).TotalSeconds));
            entry.Seconds = Math.Min(entry.Duration, entry.Seconds + Math.Max(0, credit));
            entry.Through = now;
        }
    }

    public async Task FlushAsync(CancellationToken token)
    {
        // The single background loop awaits each batch. Mark starts before sending:
        // an ambiguous timeout must never generate a second start or an orphan end.
        List<(Entry Entry, string Playback, int? Seconds)> pending = new();
        lock (_gate)
        {
            var active = _room.NowPlaying?.music.PlaybackId;
            foreach (var pair in _entries.ToArray())
            {
                var entry = pair.Value;
                if (pair.Key.Playback == active)
                {
                    if (entry.State == Phase.Pending && entry.Seconds >= 1)
                    {
                        entry.State = Phase.Attempted;
                        pending.Add((entry, pair.Key.Playback, null));
                    }
                    continue;
                }
                _entries.Remove(pair.Key);
                if (entry.State == Phase.Started)
                    pending.Add((entry, pair.Key.Playback, (int)entry.Seconds));
            }
        }
        await Parallel.ForEachAsync(pending, new ParallelOptions { MaxDegreeOfParallelism = 4, CancellationToken = token },
            async (item, ct) =>
            {
                var (entry, playback, seconds) = item;
                var login = _users.ListeningLogin(entry.User);
                if (login.Consent != entry.Consent || login.Cookie == null) return;
                try
                {
                    using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
                    timeout.CancelAfter(TimeSpan.FromSeconds(6));
                    bool Valid() => _users.ListeningLogin(entry.User).Consent == entry.Consent &&
                        (seconds.HasValue || _room.NowPlaying?.music.PlaybackId == playback);
                    var sent = await _api!.ReportPlaybackAsync(login.Cookie, entry.Account, entry.Id, entry.Album,
                        seconds, seconds.HasValue && Math.Abs(entry.Duration - seconds.Value) <= 10, Valid, timeout.Token);
                    if (sent && !seconds.HasValue)
                        lock (_gate) entry.State = Phase.Started;
                }
                catch (Exception) when (!ct.IsCancellationRequested)
                {
                    // A lost response may already have been accepted. Never replay or log credentials.
                    _logger.LogWarning("NetEase listening report failed. Skipping this play.");
                }
            });
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1));
        while (await timer.WaitForNextTickAsync(stoppingToken)) await FlushAsync(stoppingToken);
    }
}
