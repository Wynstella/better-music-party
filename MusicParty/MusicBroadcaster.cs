using Microsoft.AspNetCore.SignalR;
using MusicParty.Hub;
using MusicParty.MusicApi;
using System.Text.Json;

namespace MusicParty;

public partial class MusicBroadcaster
{
    public int CrossfadeSeconds { get; set; }
    private const int PlaybackPreparationMilliseconds = 4000;
    private const int ColdHandoffMilliseconds = 250;
    private const int PlaybackOutputTailMilliseconds = 1000;
    private const int NextPreparationMilliseconds = 20000;
    public const int QueueCapacity = 100;
    private const int PendingLookupLimit = 8;
    private const int GuestLookupRateLimit = QueueCapacity;
    private const int RoomLookupRateLimit = 150;
    private static readonly TimeSpan PreparationTimeout = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan LookupTimeout = TimeSpan.FromSeconds(8);
    private static readonly TimeSpan PublicationTimeout = TimeSpan.FromSeconds(4);
    private static readonly TimeSpan PreparationLifetime = TimeSpan.FromMinutes(1);
    private sealed record ResolvedTrack(PlayableMusic Music, DateTimeOffset ResolvedAt);
    private sealed record Preparation(string ActionId, string CurrentPlaybackId,
        CancellationTokenSource Cancellation, Task<ResolvedTrack?> Work);
    public sealed record PreparedPlayback(string ActionId, string CurrentPlaybackId, string PlaybackId, string Id, string ServiceName, string Url);
    private Preparation? _preparation;
    private PreparedPlayback? _preparedPlayback;
    public TodayOrders RequestsToday { get; }
    private string? _startingLocalTrackId;
    private long _handoffWindowUntil;
    private (PlayableMusic music, string enqueuerId)? _nowPlaying;
    public (PlayableMusic music, string enqueuerId)? NowPlaying
    {
        get { lock (_likeLock) return _nowPlaying; }
        private set => _nowPlaying = value;
    }
    private readonly LinkedList<MusicOrderAction> _musicQueue = new();
    private readonly object _queueGate = new();
    // Reserve publication order separately from queue state. Readers never wait on SignalR.
    private readonly SemaphoreSlim _publicationGate = new(1, 1);
    private int _pendingLookups;
    private long _lookupWindowStart = Environment.TickCount64;
    private int _lookupWindowCount;
    private readonly Dictionary<string, int> _guestLookupCounts = new();
    private long _queueRevision;
    public DateTime NowPlayingStartedTime { get; private set; }
    private bool _roomPaused;
    private double _pausedPosition;
    private string? _playingEnqueuerName;
    private DateTimeOffset _actualStart;
    public (bool Paused, double Position) RoomPlaybackState
    {
        get
        {
            lock (_likeLock)
                return (_roomPaused, _roomPaused ? _pausedPosition : NowPlaying is null ? 0 : Math.Max(0, (DateTime.Now - NowPlayingStartedTime).TotalSeconds));
        }
    }

    public sealed record PlaybackSnapshot(PlayableMusic Music, string EnqueuerName, double Position, int LikeCount,
        bool HasLiked, bool Paused);

    public PlaybackSnapshot? SnapshotPlayback(string userId)
    {
        lock (_likeLock)
        {
            if (NowPlaying is not { } playing) return null;
            var position = _roomPaused ? _pausedPosition : (DateTime.Now - NowPlayingStartedTime).TotalSeconds;
            return new PlaybackSnapshot(playing.music, UserName(playing.enqueuerId, _playingEnqueuerName),
                position, _likedUsers.Count, _likedUsers.Contains(userId), _roomPaused);
        }
    }

    public async Task<(bool Paused, double Position)> ToggleRoomPlayback(string userId, bool isOwner)
    {
        if (!isOwner) throw new HubException("只有房主可以控制全房间播放。");
        await _publicationGate.WaitAsync();
        try
        {
            (bool Paused, double Position) state;
            PlayableMusic? music;
            lock (_likeLock)
            {
                if (!_roomPaused)
                {
                    _pausedPosition = NowPlaying is null ? 0 : Math.Max(0, (DateTime.Now - NowPlayingStartedTime).TotalSeconds);
                    _roomPaused = true;
                }
                else
                {
                    if (NowPlaying is not null) SetPlaybackPosition(_pausedPosition);
                    _roomPaused = false;
                }
                state = (_roomPaused, _pausedPosition);
                music = NowPlaying?.music;
            }
            await SendRoom("RoomPlaybackState", state.Paused, state.Position, music?.PlaybackId, music?.StartAt);
            return state;
        }
        finally { _publicationGate.Release(); }
    }
    private readonly IEnumerable<IMusicApi> _apis;
    private readonly IHubContext<MusicHub> _context;
    private readonly UserManager _userManager;
    private readonly ILogger<MusicBroadcaster> _logger;
    private readonly RoomTimeline _timeline;
    private readonly object _likeLock = new();
    private string? _likedSongId;
    private readonly HashSet<string> _likedUsers = new();
    private readonly PlaybackHistory _history;

    public MusicBroadcaster(IEnumerable<IMusicApi> apis, IHubContext<MusicHub> context, UserManager userManager,
        ILogger<MusicBroadcaster> logger, IConfiguration configuration, RoomTimeline timeline, LocalTracks? localTracks = null, ListeningReports? reports = null)
    {
        Reports = reports;
        _apis = localTracks is null ? apis : apis.Append(localTracks);
        _context = context;
        _userManager = userManager;
        _logger = logger;
        _timeline = timeline;
        var historyPath = configuration["PlaybackHistoryPath"] ?? Path.Combine(configuration["DataPath"]
            ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MusicParty"), "playback-history.json");
        try { _history = new PlaybackHistory(historyPath); }
        catch
        {
            _logger.LogWarning("Saved playback history could not be read; keeping the original file for recovery.");
            _history = new PlaybackHistory(historyPath + ".recovered");
        }
        RequestsToday = new TodayOrders(Path.Combine(Path.GetDirectoryName(Path.GetFullPath(historyPath))!, "today-orders.json"));
        Studio=new Studio(Path.GetDirectoryName(Path.GetFullPath(historyPath))!);
        LoadCheckpoint(configuration);
        Task.Run(async () =>
        {
            await ResumeRoom(configuration["RoomResumePath"]);
            await Loop();
        });
    }

    // Optional, single-use local handoff for an application update. Never exposed through the hub.
    public record ResumeSong(string Id, string Service, string EnqueuerId, double Seconds = 0, string? EnqueuerName = null);
    public record RoomResumeState(DateTimeOffset CapturedAt, ResumeSong? Playing, ResumeSong[] Queue);

    private async Task ResumeRoom(string? path)
    {
        if (string.IsNullOrWhiteSpace(path) || !File.Exists(path)) return;
        try
        {
            var state = JsonSerializer.Deserialize<RoomResumeState>(await File.ReadAllTextAsync(path),
                new JsonSerializerOptions(JsonSerializerDefaults.Web));
            if (state is null) return;
            var orders = new List<MusicOrderAction>();
            foreach (var entry in state.Queue.Take(QueueCapacity))
            {
                if (!_apis.TryGetMusicApi(entry.Service, out var api)) continue;
                using var timeout = new CancellationTokenSource(LookupTimeout);
                var music = await api!.GetMusicByIdAsync(entry.Id, timeout.Token);
                orders.Add(new MusicOrderAction(Guid.NewGuid().ToString("N"), music, entry.Service,
                    entry.EnqueuerId, entry.EnqueuerName));
            }
            PlayableMusic? restored = null;
            var seconds = 0d;
            if (state.Playing is { } playing && _apis.TryGetMusicApi(playing.Service, out var currentApi))
            {
                using var timeout = new CancellationTokenSource(LookupTimeout);
                var metadata = await currentApi!.GetMusicByIdAsync(playing.Id, timeout.Token);
                var music = (await currentApi.GetPlayableMusicAsync(metadata, timeout.Token))
                    with { ServiceName = playing.Service, StartAt = DateTimeOffset.UtcNow };
                seconds = Math.Max(0, playing.Seconds + (DateTimeOffset.UtcNow - state.CapturedAt).TotalSeconds);
                if (seconds < music.Length / 1000.0 && !music.NeedProxy) restored = music;
            }
            await _publicationGate.WaitAsync();
            try
            {
                QueueState? snapshot = null;
                lock (_queueGate)
                {
                    var available = QueueCapacity - _musicQueue.Count - _pendingLookups;
                    foreach (var order in orders.Take(available).Reverse())
                        _musicQueue.AddFirst(order);
                    if (available > 0 && orders.Count > 0)
                    {
                        _queueRevision++;
                        snapshot = QueueSnapshot();
                    }
                }
                if (restored is not null && state.Playing is { } original)
                    await StartPlayback(restored, original.EnqueuerId, original.EnqueuerName, seconds);
                if (snapshot is not null) await SendRoom("QueueChanged", snapshot);
            }
            finally { _publicationGate.Release(); }
            File.Move(path, path + ".restored", true);
        }
        catch
        {
            // Keep the handoff file available for recovery without logging account or upstream data.
            _logger.LogWarning("The saved room handoff could not be fully restored.");
        }
    }

    private async Task Loop()
    {
        var recovery = _startingOrder;
        while (true)
        {
            if (recovery is null)
                lock (_queueGate) { _startingLocalTrackId = null; _startingOrder = null; _resumePaused = false; _resumeSeconds = 0; }
            var clock = CapturePlaybackClock();
            PrepareRecommendation(clock.Music, clock.Paused);
            if (clock.Music is null && !clock.Paused)
            {
                if ((recovery ?? await DequeueMusic() ?? TakeRecommendation()) is { } musicOrder)
                {
                    var resuming = recovery is not null;
                    recovery = null;
                    var continuing = Environment.TickCount64 < Interlocked.Exchange(ref _handoffWindowUntil, 0);
                    if (!_apis.TryGetMusicApi(musicOrder.Service, out var ma))
                    {
                        _logger.LogError(new ArgumentException($"Unknown api provider {musicOrder.Service}",
                                nameof(musicOrder.Service)), "{MusicId} with {Api} play failed, skipping...",
                            musicOrder.Music.Id, musicOrder.Service);
                        continue;
                    }

                    for (var i = 0;; i++) // try 3 times before skip.
                    {
                        string? proxyUrl = null;
                        try
                        {
                            using var timeout = new CancellationTokenSource(LookupTimeout);
                            var music = (await ma!.GetPlayableMusicAsync(musicOrder.Music, timeout.Token)) with
                            {
                                ServiceName = musicOrder.Service
                            };
                            if (music.NeedProxy)
                            {
                                var proxy = PlaybackProxy(music);
                                proxyUrl = proxy.ProxyUrl;
                                await MusicProxyMiddleware.StartProxyAsync(proxy);
                                music = music with { Url = proxyUrl };
                            }

                            await _publicationGate.WaitAsync();
                            try
                            {
                                if (!resuming && musicOrder.EnqueuerId == AutoUser && !CanContinue())
                                {
                                    if (proxyUrl is not null) MusicProxyMiddleware.StopProxy(proxyUrl);
                                    break;
                                }
                                music = music with { StartAt = DateTimeOffset.UtcNow.AddMilliseconds(
                                    continuing ? ColdHandoffMilliseconds : PlaybackPreparationMilliseconds) };
                                var offset = resuming ? Math.Clamp(_resumeSeconds, 0, Math.Max(0, music.Length / 1000d - .1)) : 0;
                                if (resuming && _resumePaused) lock (_likeLock) _roomPaused = true;
                                await StartPlayback(music, musicOrder.EnqueuerId, musicOrder.EnqueuerName, offset);
                            }
                            finally { _publicationGate.Release(); }
                            break;
                        }
                        catch (Exception)
                        {
                            if (proxyUrl is not null) MusicProxyMiddleware.StopProxy(proxyUrl);
                            if (i >= 2) // failed 3 times, skip.
                            {
                                _logger.LogError("{MusicId} with {Api} play failed, skipping...",
                                    musicOrder.Music.Id, musicOrder.Service);
                                await GlobalMessage($"Failed to play {musicOrder.Music.Name}, skip to next music.");
                                break;
                            }
                        }
                    }
                }
            }
            else if (!clock.Paused && clock.Music is { } playing)
            {
                if (playing.Length > 0 && clock.PositionMilliseconds >= playing.Length - NextPreparationMilliseconds)
                {
                    var completed = await PrepareOrAdvance(playing.PlaybackId);
                    if (completed is not null)
                    {
                        await SaveCompletion(WithAudience(completed,false));
                        continue;
                    }
                }
                if (clock.PositionMilliseconds >= playing.Length + PlaybackOutputTailMilliseconds)
                {
                    await FinishPlayback(null, playing.PlaybackId);
                    continue;
                }
            }

            clock = CapturePlaybackClock();
            var delay = clock.Music is { } track && !clock.Paused
                ? Math.Clamp((int)Math.Ceiling(track.Length - clock.PositionMilliseconds), 25, 250)
                : 1000;
            await Task.Delay(delay);
        }
    }

    private static MusicProxyRequest PlaybackProxy(PlayableMusic music) => new(music.TargetUrl!,
        "audio/mp4", music.Referer,
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/109.0.0.0 Safari/537.36 Edg/109.0.1518.78");

    private (PlayableMusic? Music, bool Paused, double PositionMilliseconds) CapturePlaybackClock()
    {
        lock (_likeLock)
            return (_nowPlaying?.music, _roomPaused, (DateTime.Now - NowPlayingStartedTime).TotalMilliseconds);
    }

    private async Task<ResolvedTrack?> ResolveForPreparation(MusicOrderAction order, CancellationToken cancellationToken)
    {
        if (!_apis.TryGetMusicApi(order.Service, out var api)) return null;
        try
        {
            var music = (await api!.GetPlayableMusicAsync(order.Music, cancellationToken)) with { ServiceName = order.Service };
            cancellationToken.ThrowIfCancellationRequested();
            if (music.NeedProxy)
            {
                var proxy = PlaybackProxy(music);
                await MusicProxyMiddleware.PrepareProxyAsync(proxy, cancellationToken);
                music = music with { Url = proxy.ProxyUrl };
            }
            return !string.IsNullOrWhiteSpace(music.Url)
                ? new ResolvedTrack(music, DateTimeOffset.UtcNow) : null;
        }
        catch { return null; } // The regular start path keeps its retries and user-facing error handling.
    }

    private PreparedPlayback? CurrentPreparation()
    {
        var cue = _preparedPlayback;
        return cue is not null && cue.ActionId == _musicQueue.First?.Value.ActionId
            && cue.CurrentPlaybackId == NowPlaying?.music.PlaybackId
            && _preparation?.Work is { IsCompletedSuccessfully: true } work
            && work.Result is { } resolved && DateTimeOffset.UtcNow - resolved.ResolvedAt < PreparationLifetime ? cue : null;
    }

    public Task<PreparedPlayback?> GetPreparedPlayback()
    {
        lock (_queueGate) return Task.FromResult(CurrentPreparation());
    }

    // Called with the queue state locked. Cancel at the mutation, including consumers of a prepared head.
    private bool InvalidatePreparation()
    {
        var clearedCue = _preparedPlayback is not null;
        _preparedPlayback = null;
        if (_preparation is not { } preparation) return clearedCue;
        _preparation = null;
        try { preparation.Cancellation.Cancel(); }
        catch (AggregateException) { _logger.LogWarning("A track preparation cancellation callback failed."); }
        _ = preparation.Work.ContinueWith(work =>
            {
                if (work.IsCompletedSuccessfully && work.Result?.Music is { NeedProxy: true } proxied)
                    MusicProxyMiddleware.StopPreparedProxy(proxied.Url);
                preparation.Cancellation.Dispose();
            },
            CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
        return clearedCue;
    }

    private async Task<PlayedSong?> PrepareOrAdvance(string playbackId)
    {
        await _publicationGate.WaitAsync();
        try
        {
            PreparedPlayback? cue = null;
            PlayedSong? completed = null;
            PlayableMusic? replacement = null;
            string? enqueuerName = null;
            string? oldProxyUrl = null;
            QueueDelta? delta = null;
            var clearedCue = false;
            lock (_queueGate)
            {
                if (_musicQueue.First is not { } next || NowPlaying?.music.PlaybackId != playbackId) return null;
                if (_preparation is { } previous && (previous.ActionId != next.Value.ActionId
                    || previous.CurrentPlaybackId != playbackId
                    || (previous.Work.IsCompletedSuccessfully && previous.Work.Result is { } cached
                        && DateTimeOffset.UtcNow - cached.ResolvedAt >= PreparationLifetime)))
                    clearedCue = InvalidatePreparation();

                if (_preparation is null)
                {
                    var timeout = new CancellationTokenSource(PreparationTimeout);
                    var token = timeout.Token;
                    var order = next.Value;
                    _preparation = new Preparation(order.ActionId, playbackId, timeout,
                        Task.Run(() => ResolveForPreparation(order, token)));
                }

                if (_preparation.Work.IsCompletedSuccessfully && _preparation.Work.Result is { } resolved)
                {
                    if (_preparedPlayback is null)
                        cue = _preparedPlayback = new PreparedPlayback(next.Value.ActionId, playbackId, resolved.Music.PlaybackId,
                            resolved.Music.Id, resolved.Music.ServiceName, resolved.Music.Url);

                    lock (_likeLock)
                    {
                        var current = NowPlaying!.Value;
                        var previousStart = new DateTimeOffset(NowPlayingStartedTime);
                        var now = DateTimeOffset.UtcNow;
                        var left=(previousStart.AddMilliseconds(current.music.Length)-now).TotalSeconds;
                        var overlap=CrossfadeSeconds;
                        var mix=overlap>0 && left>0 && left<=overlap && !current.music.NeedProxy && !resolved.Music.NeedProxy
                            && Math.Min(current.music.Length,resolved.Music.Length)>2*overlap*1000
                            && MusicHub.AllReady(resolved.Music.PlaybackId);
                        if (!_roomPaused && (left<=0 || mix))
                        {
                            if (resolved.Music.NeedProxy && !MusicProxyMiddleware.PromoteProxy(resolved.Music.Url))
                            {
                                InvalidatePreparation();
                                return null;
                            }
                            completed = Completion(current.music, current.enqueuerId, previousStart, now);
                            if (current.music.NeedProxy) oldProxyUrl = current.music.Url;
                            replacement = resolved.Music with { StartAt = now, OverlapSeconds = mix ? left : 0 };
                            _musicQueue.RemoveFirst();
                            delta = new QueueDelta(++_queueRevision, "remove", next.Value.ActionId);
                            enqueuerName = RecordPlayback(replacement, next.Value.EnqueuerId, next.Value.EnqueuerName, 0);
                            InvalidatePreparation();
                        }
                    }
                }
            }
            if (oldProxyUrl is not null) MusicProxyMiddleware.StopProxy(oldProxyUrl);
            if (clearedCue) await ClearPreparation();
            if (cue is not null) await SendRoom("PrepareNextPlayback", cue);
            if (replacement is not null)
            {
                await SendRoom("SetNowPlaying", replacement, enqueuerName, 0d, 0, false, false);
                await SendRoom("QueueDelta", delta);
            }
            return completed;
        }
        finally { _publicationGate.Release(); }
    }

    public record QueueState(long Revision, MusicHub.MusicEnqueueOrder[] Entries);
    public record QueueDelta(long Revision, string Kind, string ActionId, MusicHub.MusicEnqueueOrder? Entry = null,
        string? TargetActionId = null, bool After = false);

    private MusicHub.MusicEnqueueOrder QueueEntry(MusicOrderAction action) =>
        new(action.ActionId, action.Music, UserName(action.EnqueuerId, action.EnqueuerName),action.EnqueuerId);

    private QueueState QueueSnapshot() => new(_queueRevision, _musicQueue.Select(QueueEntry).ToArray());

    public Task<QueueState> GetQueueState()
    {
        lock (_queueGate) return Task.FromResult(QueueSnapshot());
    }

    public long QueueRevision { get { lock (_queueGate) return _queueRevision; } }

    internal HashSet<string> LocalTrackIdsInUse()
    {
        lock (_queueGate)
        {
            var ids = _musicQueue.Where(order => order.Service == LocalTracks.Name)
                .Select(order => order.Music.Id).ToHashSet(StringComparer.Ordinal);
            if (_startingLocalTrackId is not null) ids.Add(_startingLocalTrackId);
            lock (_likeLock)
                if (NowPlaying is { } current && current.music.ServiceName == LocalTracks.Name)
                    ids.Add(current.music.Id);
            return ids;
        }
    }

    internal bool CanStreamLocalTrack(string id, string playbackId)
    {
        lock (_queueGate)
        {
            if (_preparedPlayback is { ServiceName: LocalTracks.Name } cue && cue.Id == id && cue.PlaybackId == playbackId)
                return true;
            lock (_likeLock)
                return NowPlaying is { } current && current.music.ServiceName == LocalTracks.Name
                    && current.music.Id == id && current.music.PlaybackId == playbackId;
        }
    }

    private async Task<MusicOrderAction?> DequeueMusic()
    {
        await _publicationGate.WaitAsync();
        try
        {
            MusicOrderAction order;
            QueueDelta delta;
            bool clearedCue;
            lock (_queueGate)
            {
                if (_musicQueue.First is not { } first) return null;
                lock (_likeLock)
                    if (NowPlaying is not null || _roomPaused) return null;
                order = first.Value;
                _startingOrder = order;
                _startingLocalTrackId = order.Service == LocalTracks.Name ? order.Music.Id : null;
                _musicQueue.RemoveFirst();
                clearedCue = InvalidatePreparation();
                delta = new QueueDelta(++_queueRevision, "remove", order.ActionId);
            }
            if (clearedCue) await ClearPreparation();
            await SendRoom("QueueDelta", delta);
            return order;
        }
        finally { _publicationGate.Release(); }
    }

    public async Task SeekTo(string playbackId, double seconds)
    {
        await _publicationGate.WaitAsync();
        try
        {
            DateTimeOffset startAt;
            lock (_likeLock)
            {
                if (NowPlaying is not { } playing || playing.music.PlaybackId != playbackId) return;
                if (!double.IsFinite(seconds) || seconds < 0 || seconds >= playing.music.Length / 1000.0)
                    throw new HubException("播放位置无效。");
                SetPlaybackPosition(seconds);
                startAt = NowPlaying!.Value.music.StartAt;
            }
            await SendRoom("PlaybackPosition", playbackId, seconds, startAt);
        }
        finally { _publicationGate.Release(); }
    }

    private void SetPlaybackPosition(double seconds)
    {
        var now = DateTime.Now;
        if (_roomPaused) _pausedPosition = seconds;
        NowPlayingStartedTime = now.AddSeconds(-seconds);
        if (NowPlaying is { } playing && playing.music.StartAt > new DateTimeOffset(now))
            NowPlaying = (playing.music with { StartAt = new DateTimeOffset(NowPlayingStartedTime) }, playing.enqueuerId);
    }

    public async Task<int> LikeCurrentSong(string userId, string playbackId)
    {
        PlayableMusic song;
        int count;
        bool added;
        lock (_likeLock)
        {
            if (NowPlaying is null || NowPlaying.Value.music.PlaybackId != playbackId)
                throw new HubException("歌曲已经切换，请为当前歌曲点赞。");
            song = NowPlaying.Value.music;
            _likedSongId ??= song.Id;
            if (_likedSongId != song.Id)
            {
                _likedSongId = song.Id;
                _likedUsers.Clear();
            }
            added = _likedUsers.Add(userId);
            count = _likedUsers.Count;
        }

        if (!added) return count;
        Reports?.Like(_userManager.ListeningIds(userId)[0], song);
        await _context.Clients.All.SendAsync("CurrentSongLiked", song.Id, count, song.PlaybackId, userId);
        await _timeline.Publish("like", userId, song: song);
        return count;
    }

    public Task EnqueueMusic(Music music, string apiName, string enqueuerId) =>
        EnqueueMusic(_ => Task.FromResult(music), apiName, enqueuerId, CancellationToken.None);

    public async Task EnqueueMusic(Func<CancellationToken, Task<Music>> lookup, string apiName, string enqueuerId,
        CancellationToken connectionAborted, string? libraryId = null)
    {
        lock (_queueGate)
        {
            if (_musicQueue.Count + _pendingLookups >= QueueCapacity)
                throw new HubException($"待播队列已满（{QueueCapacity} 首）。");
            if (_pendingLookups >= PendingLookupLimit)
                throw new HubException("正在处理其他点歌请求，请稍后重试。");
            var now = Environment.TickCount64;
            if (now - _lookupWindowStart >= 60_000)
            {
                _lookupWindowStart = now;
                _lookupWindowCount = 0;
                _guestLookupCounts.Clear();
            }
            var guestLookups = _guestLookupCounts.GetValueOrDefault(enqueuerId);
            if (guestLookups >= GuestLookupRateLimit || _lookupWindowCount >= RoomLookupRateLimit)
                throw new HubException("点歌请求过多，请稍后重试。");
            _guestLookupCounts[enqueuerId] = guestLookups + 1;
            _lookupWindowCount++;
            _pendingLookups++;
        }
        var reserved = true;
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(connectionAborted);
            timeout.CancelAfter(LookupTimeout);
            Music music;
            try
            {
                music = (await lookup(timeout.Token)).AsMetadata();
                timeout.Token.ThrowIfCancellationRequested();
            }
            catch (OperationCanceledException) when (connectionAborted.IsCancellationRequested) { throw; }
            catch (OperationCanceledException) { throw new HubException("获取歌曲信息超时，请重试。"); }
            catch (Exception) { throw new HubException("无法获取歌曲信息，请重试。"); }

            await _publicationGate.WaitAsync(connectionAborted);
            try
            {
                QueueDelta delta;
                QueueState? rotated=null;
                bool clear=false;
                var guest=!_userManager.IsRoomOwner(enqueuerId);
                lock (_queueGate)
                {
                    var rules=Studio.Options;
                    if(guest && libraryId != null && (!rules.ShareLibrary || MusicHub.Connections(enqueuerId).Length==0))
                        throw new HubException("共享曲库已关闭或连接已断开");
                    if(guest && (Studio.Restricted(enqueuerId,"order")||Studio.Restricted(enqueuerId,"kick")))throw new HubException("暂时无法点歌");
                    if(guest && rules.Limit>0 && _musicQueue.Count(x=>x.EnqueuerId==enqueuerId)>=rules.Limit)throw new HubException("已达到个人待播上限");
                    connectionAborted.ThrowIfCancellationRequested();
                    var action = new MusicOrderAction(Guid.NewGuid().ToString("N"), music, apiName, enqueuerId, UserName(enqueuerId));
                    _pendingLookups--;
                    reserved = false;
                    _musicQueue.AddLast(action);
                    delta = new QueueDelta(++_queueRevision, "append", action.ActionId, QueueEntry(action));
                    if(rules.Round){clear=Reorder();rotated=QueueSnapshot();}
                }
                try { await SendRoom("TodayOrders", RequestsToday.Add(apiName, music.Id, libraryId)); }
                catch (Exception ex) { _logger.LogWarning(ex,"Could not update today’s requests."); }
                Reports?.Order(_userManager.ListeningIds(enqueuerId)[0], UserName(enqueuerId), music, apiName);
                if(clear)await ClearPreparation();
                if(rotated!=null)await SendRoom("QueueChanged",rotated);else await SendRoom("QueueDelta", delta);
                using var publicationTimeout = new CancellationTokenSource(PublicationTimeout);
                try { await _timeline.Publish("order", enqueuerId, song: music, cancellationToken: publicationTimeout.Token); }
                catch (Exception) { _logger.LogWarning("Could not send the room order event."); }
            }
            finally { _publicationGate.Release(); }
        }
        finally
        {
            if (reserved)
                lock (_queueGate) _pendingLookups--;
        }
    }

    public async Task NextSong(string operatorId)
    {
        await FinishPlayback(operatorId);
    }

    public Task<PlaybackHistoryState> GetPlaybackHistory() => _history.Snapshot();
    public Task<PlaybackHistoryState> MaintainPlaybackHistory() => _history.Maintain();

    private async Task FinishPlayback(string? operatorId, string? expectedPlaybackId = null)
    {
        PlayedSong completed;
        await _publicationGate.WaitAsync();
        try
        {
            bool clearedCue;
            PlayableMusic music;
            lock (_queueGate)
            {
                lock (_likeLock)
                {
                    if (NowPlaying is not { } playing || (expectedPlaybackId is not null
                        && (_roomPaused || playing.music.PlaybackId != expectedPlaybackId
                            || (DateTime.Now - NowPlayingStartedTime).TotalMilliseconds < playing.music.Length + PlaybackOutputTailMilliseconds))) return;
                    music = playing.music;
                    completed = Completion(music, playing.enqueuerId, new DateTimeOffset(NowPlayingStartedTime), DateTimeOffset.UtcNow);
                    NowPlaying = null;
                    _playingEnqueuerName = null;
                    _likedSongId = null;
                    _likedUsers.Clear();
                    _pausedPosition = 0;
                    if (_musicQueue.Count > 0)
                        Interlocked.Exchange(ref _handoffWindowUntil, Environment.TickCount64 + 5000);
                }
                clearedCue = InvalidatePreparation();
            }
            if (music.NeedProxy) MusicProxyMiddleware.StopProxy(music.Url);
            if (clearedCue) await ClearPreparation();
            if (operatorId is not null) await SendRoom("MusicCut", UserName(operatorId), music);
            else await SendRoom("PlaybackStopped", music.PlaybackId);
        }
        finally { _publicationGate.Release(); }
        if(operatorId!=null)Studio.Record(UserName(operatorId),"切歌 · "+completed.Music.Name);
        await SaveCompletion(WithAudience(completed,operatorId!=null));
    }

    private string UserName(string userId, string? fallback = null) => _userManager.FindUserById(userId)?.Name ?? fallback ?? "访客";

    private PlayedSong Completion(PlayableMusic music, string enqueuerId, DateTimeOffset playedAt, DateTimeOffset completedAt) =>
        new(music.PlaybackId, music.AsMetadata(), music.ServiceName, UserName(enqueuerId, _playingEnqueuerName), _actualStart==default?playedAt:_actualStart, completedAt);

    private async Task SaveCompletion(PlayedSong completed)
    {
        try
        {
            var state = await _history.Add(completed);
            await SendRoom("PlaybackHistoryChanged", state);
        }
        catch
        {
            _logger.LogWarning("Playback history could not be saved.");
            await SendRoom("PlaybackHistoryChanged", await _history.Snapshot());
        }
    }

    public async Task TopSong(string actionId, string operatorId)
    {
        await _publicationGate.WaitAsync();
        try
        {
            QueueDelta delta;
            bool clearedCue;
            lock (_queueGate)
            {
                var item = _musicQueue.FirstOrDefault(x => x.ActionId == actionId);
                if (item is null || _musicQueue.First?.Value == item) return;
                _musicQueue.Remove(item);
                _musicQueue.AddFirst(item);
                clearedCue = InvalidatePreparation();
                delta = new QueueDelta(++_queueRevision, "moveToFront", actionId);
            }
            if (clearedCue) await ClearPreparation();
            await SendRoom("QueueDelta", delta);
        }
        finally { _publicationGate.Release(); }
    }

    public async Task<bool> MoveQueuedSong(string actionId, string targetActionId, bool after)
    {
        await _publicationGate.WaitAsync();
        try
        {
            QueueDelta delta;
            bool clearedCue;
            lock (_queueGate)
            {
                var item = FindQueueNode(actionId);
                var target = FindQueueNode(targetActionId);
                if (item is null || target is null) return false;
                if (item == target || item == (after ? target.Next : target.Previous)) return true;

                var previousHead = _musicQueue.First;
                _musicQueue.Remove(item);
                if (after) _musicQueue.AddAfter(target, item);
                else _musicQueue.AddBefore(target, item);
                clearedCue = previousHead != _musicQueue.First && InvalidatePreparation();
                delta = new QueueDelta(++_queueRevision, "move", actionId, TargetActionId: targetActionId, After: after);
            }
            if (clearedCue) await ClearPreparation();
            await SendRoom("QueueDelta", delta);
            return true;
        }
        finally { _publicationGate.Release(); }
    }

    private LinkedListNode<MusicOrderAction>? FindQueueNode(string actionId)
    {
        for (var node = _musicQueue.First; node is not null; node = node.Next)
            if (node.Value.ActionId == actionId) return node;
        return null;
    }

    public async Task<bool> RemoveQueuedSong(string actionId,string? actor=null,bool all=true)
    {
        await _publicationGate.WaitAsync();
        try
        {
            QueueDelta delta;
            var clearedCue = false;
            lock (_queueGate)
            {
                var item = _musicQueue.FirstOrDefault(x => x.ActionId == actionId);
                if (item is null || (!all && item.EnqueuerId!=actor)) return false;
                if(actor!=null){
                    foreach(var expired in _undo.Where(x=>x.Value.until<=DateTime.UtcNow).Select(x=>x.Key).ToArray())_undo.Remove(expired);
                    _undo[actor+"/"+actionId]=(item,_musicQueue.TakeWhile(x=>x!=item).Count(),DateTime.UtcNow.AddSeconds(15));
                    Studio.Record(UserName(actor),"删除 · "+item.Music.Name);
                }
                if (_musicQueue.First?.Value == item) clearedCue = InvalidatePreparation();
                _musicQueue.Remove(item);
                delta = new QueueDelta(++_queueRevision, "remove", actionId);
            }
            if (clearedCue) await ClearPreparation();
            await SendRoom("QueueDelta", delta);
            return true;
        }
        finally { _publicationGate.Release(); }
    }

    private string RecordPlayback(PlayableMusic music, string enqueuerId, string? enqueuerName, double seconds)
    {
        _startingOrder = null;
        _resumePaused = false;
        _resumeSeconds = 0;
        _actualStart=music.StartAt.AddSeconds(-seconds);
        NowPlaying = (music, enqueuerId);
        NowPlayingStartedTime = music.StartAt.LocalDateTime.AddSeconds(-seconds);
        _pausedPosition = seconds;
        _playingEnqueuerName = UserName(enqueuerId, enqueuerName);
        Reports?.Begin(music,_userManager.ListeningIds(enqueuerId)[0],_playingEnqueuerName);
        _likedSongId = music.Id;
        _likedUsers.Clear();
        return _playingEnqueuerName;
    }

    private async Task StartPlayback(PlayableMusic music, string enqueuerId, string? enqueuerName, double seconds)
    {
        string name;
        double position;
        bool paused;
        lock (_likeLock)
        {
            name = RecordPlayback(music, enqueuerId, enqueuerName, seconds);
            paused = _roomPaused;
            position = paused ? _pausedPosition : (DateTime.Now - NowPlayingStartedTime).TotalSeconds;
        }
        await SendRoom("SetNowPlaying", music, name, position, 0, false, paused);
    }

    private Task ClearPreparation() => SendRoom("PrepareNextPlayback", (object?)null);
    private Task GlobalMessage(string content) => SendRoom("GlobalMessage", content);

    private async Task SendRoom(string method, params object?[] arguments)
    {
        using var timeout = new CancellationTokenSource(PublicationTimeout);
        try { await _context.Clients.All.SendCoreAsync(method, arguments, timeout.Token); }
        catch (Exception) { _logger.LogWarning("Could not send room event {Method}.", method); }
    }

    public record MusicOrderAction(string ActionId, Music Music, string Service, string EnqueuerId, string? EnqueuerName = null);

}
