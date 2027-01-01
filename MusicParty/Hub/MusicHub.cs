using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;
using MusicParty.MusicApi;

namespace MusicParty.Hub;

[Authorize]
public class MusicHub : Microsoft.AspNetCore.SignalR.Hub
{
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string,Action> disconnects=new();
    internal static void RemoveMember(string id){
        foreach(var key in Connections(id))if(disconnects.TryGetValue(key,out var stop))stop();
    }
    private static HashSet<string> OnlineUsers { get; } = new();
    private static Dictionary<string, HashSet<string>> UserConnections { get; } = new();
    private static object UserConnectionsLock { get; } = new();
    private readonly RoomTimeline _timeline;
    private readonly ListeningTotals _listening;
    private readonly IEnumerable<IMusicApi> _musicApis;
    private readonly LocalTracks? _localTracks;
    private readonly MusicBroadcaster _musicBroadcaster;
    private readonly UserManager _userManager;
    private readonly ILogger<MusicHub> _logger;

    public MusicHub(IEnumerable<IMusicApi> musicApis, MusicBroadcaster musicBroadcaster,
        UserManager userManager,
        ILogger<MusicHub> logger, RoomTimeline timeline, ListeningTotals listening, NeteaseListeningSync? sync = null,
        LocalTracks? localTracks = null)
    {
        _localTracks = localTracks;
        _sync = sync;
        _musicApis = musicApis;
        _musicBroadcaster = musicBroadcaster;
        _userManager = userManager;
        _logger = logger;
        _timeline = timeline;
        _listening = listening;
    }

    private readonly NeteaseListeningSync? _sync;

    internal static string[] Connections(string userId)
    {
        lock (UserConnectionsLock) return UserConnections.TryGetValue(userId, out var ids) ? ids.ToArray() : Array.Empty<string>();
    }
    internal static string[] Members() { lock (UserConnectionsLock) return OnlineUsers.ToArray(); }
    private static readonly Dictionary<string,string> Ready = new();
    public void PreparedForOverlap(string? next)
    {
        lock(UserConnectionsLock)
        {
            if (next is {Length:32}) Ready[Context.ConnectionId]=next;
            else Ready.Remove(Context.ConnectionId);
        }
    }
    internal static bool AllReady(string next)
    {
        lock(UserConnectionsLock)
            return OnlineUsers.Count>0 && UserConnections.Values.SelectMany(v=>v).All(c=>Ready.GetValueOrDefault(c)==next);
    }
    internal static bool Occupied { get { lock (UserConnectionsLock) return OnlineUsers.Count > 0; } }

    public override async Task OnConnectedAsync()
    {
        var userId = Context.User!.Identity!.Name!;
        if(Rules.Restricted(userId,"kick")&&!GetRoomPermissions()){Context.Abort();return;}
        disconnects[Context.ConnectionId]=Context.Abort;
        Context.ConnectionAborted.Register(_userManager.UseSession(userId).Dispose);
        bool firstConnection;
        lock (UserConnectionsLock)
        {
            if (!UserConnections.TryGetValue(userId, out var connections))
            {
                connections = new HashSet<string>();
                UserConnections[userId] = connections;
            }
            firstConnection = connections.Count == 0;
            connections.Add(Context.ConnectionId);
            OnlineUsers.Add(userId);
        }

        await Clients.Caller.SendAsync("RoomEvents", _timeline.Snapshot());
        var isOwner = _userManager.IsRoomOwner(userId);
        var playback = _musicBroadcaster.RoomPlaybackState;
        await Clients.Caller.SendAsync("RoomPlaybackState", playback.Paused, playback.Position,
            _musicBroadcaster.NowPlaying?.music.PlaybackId);
        await Clients.Caller.SendAsync("RoomOwnerChanged", isOwner);
        if (firstConnection)
        {
            await OnlineUserLogin(Clients.Others, userId);
            await _timeline.Publish("join", userId);
        }

        if (_musicBroadcaster.SnapshotPlayback(userId) is { } current)
            await SendPlaybackToCaller(current);
    }

    public override async Task OnDisconnectedAsync(Exception? exception)
    {
        disconnects.TryRemove(Context.ConnectionId,out _);
        _listening.End(Context.ConnectionId);
        _sync?.End(Context.ConnectionId);
        var userId = Context.User!.Identity!.Name!;
        bool lastConnection;
        lock (UserConnectionsLock)
        {
            Ready.Remove(Context.ConnectionId);
            Offsets.Remove(Context.ConnectionId);
            lastConnection = UserConnections.TryGetValue(userId, out var connections)
                && connections.Remove(Context.ConnectionId)
                && connections.Count == 0;
            if (lastConnection)
            {
                UserConnections.Remove(userId);
                OnlineUsers.Remove(userId);
            }
        }

        if (lastConnection)
            await OnlineUserLogout(userId);
    }

    #region Remote invokable

    public TodayOrders.State GetTodayOrders() => _musicBroadcaster.RequestsToday.Snapshot();

    public Task EnqueueMusic(string id, string apiName)
    {
        if (string.IsNullOrWhiteSpace(id) || id.Length > 128 || id.Any(char.IsControl))
            throw new HubException("歌曲编号无效。");
        if (apiName == LocalTracks.Name && _localTracks is { } local)
        {
            // Only replay media already listed in this room's playback history.
            return _musicBroadcaster.EnqueueMusic(async token =>
            {
                var history = await _musicBroadcaster.GetPlaybackHistory();
                if (!history.Entries.Any(e => e.ServiceName == LocalTracks.Name && e.Music.Id == id))
                    throw new HubException("这首歌已不在播放历史中。");
                var track = await local.ReadAsync(id, token);
                return track.Music with { DurationMs = track.Duration };
            }, apiName, Actor, Context.ConnectionAborted);
        }
        if (!_musicApis.TryGetMusicApi(apiName, out var api))
            throw new HubException("该音乐平台暂不可用。");
        return _musicBroadcaster.EnqueueMusic(token => api!.GetMusicByIdAsync(id, token), apiName,
            Context.User!.Identity!.Name!, Context.ConnectionAborted);
    }

    public async Task<long> RequestSetNowPlaying()
    {
        if (_musicBroadcaster.SnapshotPlayback(Context.User!.Identity!.Name!) is not { } current)
            await Clients.Caller.SendAsync("PlaybackStopped");
        else await SendPlaybackToCaller(current);
        return _musicBroadcaster.QueueRevision;
    }

    private Task SendPlaybackToCaller(MusicBroadcaster.PlaybackSnapshot current) => SetNowPlaying(Clients.Caller,
        current.Music, current.EnqueuerName, current.Position, current.LikeCount, current.HasLiked, current.Paused);

    public async Task<int> LikeCurrentSong(string playbackId)
    {
        return await _musicBroadcaster.LikeCurrentSong(Context.User!.Identity!.Name!, playbackId);
    }

    public RoomEvent[] GetRoomEvents() => _timeline.Snapshot();

    public Task SeekTo(string playbackId, double seconds) { Require(Rules.Options.GuestsSeek); Rules.Record(_userManager.FindUserById(Actor)?.Name??"访客","调整进度"); return _musicBroadcaster.SeekTo(playbackId, seconds); }

    public record MusicEnqueueOrder(string ActionId, Music Music, string EnqueuerName,string? EnqueuerId=null);
    private string Actor=>Context.User!.Identity!.Name!;
    private Studio Rules=>_musicBroadcaster.Studio;
    private void Require(bool allowed){
        if(!GetRoomPermissions() && (!allowed || Rules.Restricted(Actor,"kick")))throw new HubException("仅房主可操作");
    }

    public async Task<IEnumerable<MusicEnqueueOrder>> GetMusicQueue() =>
        (await _musicBroadcaster.GetQueueState()).Entries;

    public Task<MusicBroadcaster.QueueState> GetQueueState() => _musicBroadcaster.GetQueueState();
    public Task<MusicBroadcaster.PreparedPlayback?> GetPreparedPlayback() => _musicBroadcaster.GetPreparedPlayback();
    public Task<PlaybackHistoryState> GetPlaybackHistory() => _musicBroadcaster.GetPlaybackHistory();

    public Task<(bool Paused, double Position)> ToggleRoomPlayback()
    {
        var userId = Context.User!.Identity!.Name!;
        return _musicBroadcaster.ToggleRoomPlayback(userId, _userManager.IsRoomOwner(userId));
    }

    public bool GetRoomPermissions() => _userManager.IsRoomOwner(Context.User?.Identity?.Name);

    // Diagnostic samples belong to a live output connection, never to listening
    // history. A participant's estimate is never used to move the room clock.
    private sealed record OffsetSample(string User, string Track, long At, int Delta, int Rtt);
    private static readonly Dictionary<string, OffsetSample> Offsets = new();
    public sealed record SyncPeer(string Name, int? OffsetMs, int? RttMs, bool Me);
    public sealed record ClockReply(string PlaybackId, double Position, bool Paused, SyncPeer[]? Peers);

    public ClockReply? SamplePlayback(string playbackId, int? offsetMs, int? rttMs, bool includePeers)
    {
        var user = Actor;
        var current = _musicBroadcaster.SnapshotPlayback(user);
        var at = Environment.TickCount64;
        var connection = Context.ConnectionId;
        SyncPeer[]? peers = null;
        lock (UserConnectionsLock)
        {
            if (current == null || current.Music.PlaybackId != playbackId || current.Paused ||
                offsetMs is not (>= -30000 and <= 30000) || rttMs is not (>= 0 and <= 500) ||
                !UserConnections.TryGetValue(user, out var own) || !own.Contains(connection))
                Offsets.Remove(connection);
            else
                Offsets[connection] = new(user, playbackId, at, offsetMs.Value, rttMs.Value);
            if (includePeers && current is { Paused: false } && current.Music.PlaybackId == playbackId)
            {
                var recent = Offsets.Values.Where(x => x.Track == playbackId && at - x.At < 15000)
                    .GroupBy(x => x.User).ToDictionary(x => x.Key, x => x.MaxBy(s => s.At));
                peers = OnlineUsers.Select(id =>
                {
                    var sample = recent.GetValueOrDefault(id);
                    return new SyncPeer(_userManager.FindUserById(id)?.Name ?? "访客",
                        sample?.Delta, sample?.Rtt, id == user);
                }).OrderByDescending(x => x.Me).ToArray();
            }
        }
        if (current == null) return null;
        return new(current.Music.PlaybackId, current.Position, current.Paused, peers);
    }

    public void ReportListening(string? playbackId, double position)
    {
        if (_musicBroadcaster.NowPlaying is not { } current || playbackId != current.music.PlaybackId
            || _musicBroadcaster.RoomPlaybackState.Paused
            || current.music.StartAt > DateTimeOffset.UtcNow || !double.IsFinite(position)
            || position < 0 || position > current.music.Length / 1000.0 + 0.5)
        {
            _listening.End(Context.ConnectionId);
            _sync?.End(Context.ConnectionId);
            return;
        }
        var userId = Context.User!.Identity!.Name!;
        _listening.Report(Context.ConnectionId, _userManager.ListeningIds(userId)[0], current.music.PlaybackId, position,
            _musicBroadcaster.Reports, _userManager.FindUserById(userId)?.Name);
        _sync?.Report(Context.ConnectionId, Context.User.Identity.Name!, current.music, position);
    }

    public Task<bool> RemoveQueuedSong(string actionId) { Require(true);return _musicBroadcaster.RemoveQueuedSong(actionId,Actor,GetRoomPermissions()||Rules.Options.GuestsDelete); }

    public Task<bool> MoveQueuedSong(string actionId, string targetActionId, bool after) { Require(Rules.Options.GuestsMove); Rules.Record(_userManager.FindUserById(Actor)?.Name??"访客","调整队列"); return _musicBroadcaster.MoveQueuedSong(actionId, targetActionId, after); }

    public async Task NextSong()
    {
        Require(Rules.Options.GuestsSkip);
        await _musicBroadcaster.NextSong(Context.User!.Identity!.Name!);
    }

    public async Task TopSong(string actionId)
    {
        Require(Rules.Options.GuestsMove);
        Rules.Record(_userManager.FindUserById(Actor)?.Name??"访客","置顶歌曲");
        await _musicBroadcaster.TopSong(actionId, Context.User!.Identity!.Name!);
    }

    public async Task Rename(string newName)
    {
        await _userManager.RenameUserByIdAsync(Context.User!.Identity!.Name!, newName);
        await OnlineUserRename(Context.User.Identity.Name!);
    }

    public record User(string Id, string Name, long ListeningSeconds, string[]? SessionIds = null);

    public IEnumerable<User> GetOnlineUsers()
    {
        string[] users;
        lock (UserConnectionsLock)
            users = OnlineUsers.ToArray();
        return users
            .GroupBy(_userManager.ListeningGroup, StringComparer.Ordinal)
            .Select(group =>
            {
                var sessionIds = group.OrderBy(x => x, StringComparer.Ordinal).ToArray();
                var representative = sessionIds[0];
                var listeningIds = sessionIds.SelectMany(_userManager.ListeningIds).Distinct(StringComparer.Ordinal);
                return new User(
                    representative,
                    _userManager.FindUserById(representative)?.Name ?? "访客",
                    listeningIds.Sum(_listening.Seconds),
                    sessionIds);
            })
            .ToList();
    }

    public async Task ReactChat(string id){
        Require(!Rules.Restricted(Actor,"chat"));
        await _timeline.React(id,Actor);
    }
    public async Task ChatSay(string content)
    {
        content = content.Trim();
        if (content.Length is 0 or > 500) throw new HubException("消息长度应为 1–500 个字。");
        var userId = Context.User!.Identity!.Name!;
        Require(!Rules.Restricted(Actor,"chat"));
        await _timeline.Publish("chat", userId, content, _musicBroadcaster.NowPlaying?.music);
    }

    #endregion

    private async Task SetNowPlaying(
        IClientProxy target,
        PlayableMusic music,
        string enqueuerName,
        double playedTime,
        int likeCount, bool hasLiked, bool paused)
    {
        await target.SendAsync(nameof(SetNowPlaying), music, enqueuerName, playedTime, likeCount, hasLiked, paused);
    }

    private async Task OnlineUserLogin(IClientProxy target, string id)
    {
        await target.SendAsync(nameof(OnlineUserLogin), id, _userManager.FindUserById(id)!.Name);
    }

    private async Task OnlineUserLogout(string id)
    {
        await Clients.All.SendAsync(nameof(OnlineUserLogout), id);
    }

    private async Task OnlineUserRename(string id)
    {
        await Clients.All.SendAsync(nameof(OnlineUserRename), id, _userManager.FindUserById(id)!.Name);
    }

}
