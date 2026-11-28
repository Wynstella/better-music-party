using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Logging.Abstractions;
using MusicParty;
using MusicParty.Hub;
using MusicParty.MusicApi;
using MusicParty.MusicApi.NeteaseCloudMusic;

var directory = Path.Combine(Path.GetTempPath(), "musicparty-history-" + Guid.NewGuid().ToString("N"));
Directory.CreateDirectory(directory);
var historyPath = Path.Combine(directory, "history.json");
var history = new PlaybackHistory(historyPath);
var song = new Music("1001", "测试歌曲", new[] { "测试歌手" })
    { ArtistRefs = new[] { new ArtistReference("11", "测试歌手") }, AlbumId = "111", Album = "测试专辑" };
await history.Add(new PlayedSong("first-play", song, "NeteaseCloudMusic", "点歌人甲", DateTimeOffset.UtcNow));
await history.Add(new PlayedSong("first-play", song, "NeteaseCloudMusic", "点歌人甲", DateTimeOffset.UtcNow));
Check((await history.Snapshot()).Entries.Length == 1, "Duplicate completion does not create duplicate history");
await history.Add(new PlayedSong("second-play", song, "NeteaseCloudMusic", "点歌人乙", DateTimeOffset.UtcNow));
var restored = await new PlaybackHistory(historyPath).Snapshot();
Check(restored.Entries.Length == 2 && restored.Entries[0].EnqueuerName == "点歌人乙", "Repeated songs keep distinct enqueuers and restore newest first");
Check(restored.Entries[0].Music.AlbumId == "111" && restored.Entries[0].Music.ArtistRefs[0].Id == "11", "History preserves artist and album navigation metadata");
for (var i = 0; i < PlaybackHistory.Limit + 1; i++)
    await history.Add(new PlayedSong("extra-" + i, song, "NeteaseCloudMusic", "访客", DateTimeOffset.UtcNow));
Check((await new PlaybackHistory(historyPath).Snapshot()).Entries.Length == PlaybackHistory.Limit, "Persisted history is bounded to 200 entries");

var beforeMidnight = new DateTimeOffset(2026, 11, 18, 23, 59, 59, TimeSpan.FromHours(8));
var day = beforeMidnight.ToUniversalTime();
var dailyPath = Path.Combine(directory, "daily.json");
await File.WriteAllTextAsync(dailyPath, JsonSerializer.Serialize(new[] { new PlayedSong("legacy", song, "test", "guest", day) }));
var daily = new PlaybackHistory(dailyPath, () => day);
var yesterday = await daily.Snapshot();
Check(yesterday.Entries.Single().PlaybackId == "legacy", "Legacy records from today remain visible");
day = day.AddSeconds(1);
Check((await new PlaybackHistory(dailyPath, () => day).Snapshot()).Entries.Length == 0, "Restart does not restore yesterday's songs");
var midnight = await daily.Maintain();
Check(midnight.Entries.Length == 0 && midnight.Revision > yesterday.Revision && (await daily.Maintain()).Revision == midnight.Revision,
    "Beijing midnight clears and revises the list once without a song change");
var today = await daily.Add(new PlayedSong("cross-midnight", song, "test", "guest", beforeMidnight));
Check(today.Entries.Single().PlaybackId == "cross-midnight", "A song that finishes after midnight belongs to the new day");

double monotonic = 100;
var totalsPath = Path.Combine(directory, "totals.json");
var totals = new ListeningTotals(totalsPath, NullLogger<ListeningTotals>.Instance, () => monotonic);
totals.Report("tab-1", "guest-a", "song", 90);
totals.Report("tab-2", "guest-a", "song", 90);
totals.Report("tab-3", "guest-b", "song", 90);
monotonic += 4;
totals.Report("tab-1", "guest-a", "song", 94);
totals.Report("tab-2", "guest-a", "song", 94);
totals.Report("tab-3", "guest-b", "song", 90);
Check(totals.Seconds("guest-a") == 4 && totals.Seconds("guest-b") == 0, "Only advancing playback counts and overlapping tabs are deduplicated");
monotonic += 4;
totals.Report("tab-1", "guest-a", "song", 110);
totals.End("tab-2");
monotonic += 12;
totals.Report("tab-1", "guest-a", "song", 122);
totals.Report("tab-2", "guest-a", "song", 122);
Check(totals.Seconds("guest-a") == 4, "A seek, unobserved gap and reconnect do not award listening time");
monotonic += 4;
totals.Report("tab-1", "guest-a", "song", 126);
totals.Save();
Check(new ListeningTotals(totalsPath, NullLogger<ListeningTotals>.Instance).Seconds("guest-a") == 8,
    "Totals persist independently through midnight and restart");

var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
    { ["DataPath"] = Path.Combine(directory, "users"), ["PlaybackHistoryPath"] = Path.Combine(directory, "room.json") }).Build();
var users = new UserManager(new HttpContextAccessor(), DataProtectionProvider.Create(new DirectoryInfo(directory)), NullLogger<UserManager>.Instance, config);
users.RestoreUser("requester"); users.RenameUserById("requester", "原点歌人");
var hub = new TestHub();
var timeline = new RoomTimeline(hub, users);
var broadcaster = new MusicBroadcaster(new[] { new TestApi(song) }, hub, users, NullLogger<MusicBroadcaster>.Instance, config, timeline);
async Task WaitUntil(Func<bool> predicate)
{
    using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(8));
    while (!predicate()) await Task.Delay(50, timeout.Token);
}
await broadcaster.EnqueueMusic(song, "NeteaseCloudMusic", "requester");
await WaitUntil(() => broadcaster.NowPlaying is not null);
Check(timeline.Snapshot().Single(e => e.Kind == "order") is { Name: "原点歌人", SongName: "测试歌曲" }, "Successful enqueue publishes one named room event");
var firstId = broadcaster.NowPlaying!.Value.music.PlaybackId;
Check(broadcaster.NowPlaying.Value.music.StartAt > DateTimeOffset.UtcNow.AddSeconds(2), "Room schedules playback after a shared preparation window");
await broadcaster.NextSong("requester");
var completed = (await broadcaster.GetPlaybackHistory()).Entries;
Check(completed.Single().PlaybackId == firstId && completed[0].EnqueuerName == "原点歌人", "Skip records the completed song with its original enqueuer");
await broadcaster.EnqueueMusic(song, "NeteaseCloudMusic", "requester");
await WaitUntil(() => broadcaster.NowPlaying is not null);
await broadcaster.SeekTo(song.Id, 1.999);
await WaitUntil(() => hub.ClientsImpl.HistoryUpdates >= 2);
completed = (await broadcaster.GetPlaybackHistory()).Entries;
Check(completed.Length == 2 && completed[0].PlaybackId != firstId, "Natural ending records a second playback and publishes to the room");
var stored = await File.ReadAllTextAsync(Path.Combine(directory, "room.json"));
Check(!stored.Contains("private-audio-token"), "History stores metadata without playable URLs");

var builder = WebApplication.CreateSlimBuilder(); builder.Logging.ClearProviders(); builder.WebHost.UseUrls("http://127.0.0.1:0");
await using var upstream = builder.Build();
var liked = new Dictionary<string, HashSet<long>> { ["account-a"] = new() { 1001 }, ["account-b"] = new() };
upstream.MapPost("/user/account", () => Results.Json(new { code = 200, profile = new { userId = 10 } }));
upstream.MapPost("/likelist", async (HttpContext context) => {
    using var body = await JsonDocument.ParseAsync(context.Request.Body);
    Check(!context.Request.Headers.ContainsKey("Cookie"), "Favorites request does not use the room owner's cookie header");
    return Results.Json(new { code = 200, ids = liked[body.RootElement.GetProperty("cookie").GetString()!].ToArray() });
});
upstream.MapPost("/like", async (HttpContext context) => {
    using var body = await JsonDocument.ParseAsync(context.Request.Body);
    liked[body.RootElement.GetProperty("cookie").GetString()!].Add(long.Parse(body.RootElement.GetProperty("id").GetString()!));
    return Results.Json(new { code = 200 });
});
await upstream.StartAsync();
var url = upstream.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
var api = new NeteaseCloudMusicApi(url, "", "owner", "");
Check((await api.GetVisitorFavoriteIdsAsync("account-a")).SequenceEqual(new[] { "1001" }), "Bulk heart status loads the visitor's own favorites");
Check((await api.GetVisitorFavoriteIdsAsync("account-b")).Length == 0, "Favorite cache is isolated between visitors");
await api.LikeForVisitorAsync("account-b", "1001");
Check((await api.GetVisitorFavoriteIdsAsync("account-b")).Contains("1001"), "Quick favorite updates cached heart status");
await upstream.StopAsync();
var denied = false;
try { await broadcaster.ToggleRoomPlayback("requester", false); }
catch (Microsoft.AspNetCore.SignalR.HubException) { denied = true; }
Check(denied, "Non-owner cannot toggle room playback");
var pausedRoom = await broadcaster.ToggleRoomPlayback("requester", true);
await Task.Delay(1100);
Check(pausedRoom.Paused && broadcaster.RoomPlaybackState.Paused
    && Math.Abs(pausedRoom.Position - broadcaster.RoomPlaybackState.Position) < 0.05,
    "Owner pause freezes the room playback clock");
var resumedRoom = await broadcaster.ToggleRoomPlayback("requester", true);
Check(!resumedRoom.Paused && !broadcaster.RoomPlaybackState.Paused, "Owner can resume room playback");
Console.WriteLine("All history and favorite checks passed; synthetic accounts only.");
static void Check(bool condition, string message) { if (!condition) throw new Exception(message); Console.WriteLine("PASS " + message); }

sealed class TestHub : IHubContext<MusicHub>
{
    public TestClients ClientsImpl { get; } = new();
    public IHubClients Clients => ClientsImpl;
    public IGroupManager Groups => null!;
}
sealed class TestClients : IHubClients, IClientProxy
{
    public int HistoryUpdates;
    public Task SendCoreAsync(string method, object?[] args, CancellationToken cancellationToken = default)
    { if (method == "PlaybackHistoryChanged") Interlocked.Increment(ref HistoryUpdates); return Task.CompletedTask; }
    public IClientProxy All => this;
    public IClientProxy AllExcept(IReadOnlyList<string> ids) => this;
    public IClientProxy Client(string id) => this;
    public IClientProxy Clients(IReadOnlyList<string> ids) => this;
    public IClientProxy Group(string id) => this;
    public IClientProxy GroupExcept(string id, IReadOnlyList<string> ids) => this;
    public IClientProxy Groups(IReadOnlyList<string> ids) => this;
    public IClientProxy User(string id) => this;
    public IClientProxy Users(IReadOnlyList<string> ids) => this;
}
sealed class TestApi(Music song) : IMusicApi
{
    public string ServiceName => "NeteaseCloudMusic";
    public Task<bool> TrySetCredentialAsync(string credential) => Task.FromResult(true);
    public Task<Music> GetMusicByIdAsync(string id) => Task.FromResult(song);
    public Task<PlayableMusic> GetPlayableMusicAsync(Music music) => Task.FromResult(new PlayableMusic(music) { Length = 2000, Url = "https://test/private-audio-token" });
    public Task<IEnumerable<Music>> SearchMusicByNameAsync(string name) => throw new NotSupportedException();
    public Task<IEnumerable<MusicServiceUser>> SearchUserAsync(string keyword) => throw new NotSupportedException();
    public Task<IEnumerable<PlayList>> GetUserPlayListAsync(string id) => throw new NotSupportedException();
    public Task<IEnumerable<Music>> GetMusicsByPlaylistAsync(string id, int offset = 0) => throw new NotSupportedException();
}
