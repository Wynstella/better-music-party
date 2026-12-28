using System.Text.Json;
using System.Collections.Concurrent;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Logging.Abstractions;
using MusicParty;
using MusicParty.Hub;
using MusicParty.MusicApi;
using MusicParty.MusicApi.NeteaseCloudMusic;

{
    var file=Path.Combine(Path.GetTempPath(),Guid.NewGuid()+".json");
    var instant=DateTimeOffset.Parse("2026-12-20T15:59:59Z");
    try {
        var log=new TodayOrders(file,()=>instant);
        log.Add("NeteaseCloudMusic","42");
        log.Add("NeteaseCloudMusic","42");
        log.Add("LocalAudio","temp","lib");
        Check(new TodayOrders(file,()=>instant).Snapshot().Keys.Length==3,"Daily requests persist and deduplicate");
        instant=instant.AddSeconds(1);
        Check(log.Snapshot().Keys.Length==0,"Daily requests reset at Beijing midnight");
    } finally { File.Delete(file); }
}
if(args.Length==3 && args[0]=="--check-library")
{
    using var library=new LibraryIndex(args[1],args[2]);
    using var scanDeadline=new CancellationTokenSource(TimeSpan.FromMinutes(3));
    while(library.Scanning)await Task.Delay(150,scanDeadline.Token);
    var tracks=library.Tracks;
    Check(library.Error==null && tracks.Length>0 && tracks.All(x=>library.Resolve(x.Id)!=null),"Read-only index and path checks");
    var candidates=tracks.Where(t=>t.Name.Length>0&&t.Artists.Length>0&&t.Album.Length>0).ToArray();
    var matched=0;
    foreach(var t in candidates){
        var target=new Music("sample",t.Name,t.Artists){Album=t.Album,DurationMs=(long)(t.Seconds*1000)};
        if(library.Match(target)!=null)matched++;
        if(library.Match(target with {Album="unrelated album 9af881"})!=null)throw new Exception("Unexpected loose match");
    }
    Console.WriteLine($"Tracks {tracks.Length}, tagged {candidates.Length}, exact matches {matched}, cover art {tracks.Count(x=>x.HasCover)}, lyrics {tracks.Count(x=>x.HasLyrics)}");
    Check(matched>0&&library.Resolve("../../escape")==null,"Strict matching and unknown id rejection");
    return;
}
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

Check(daily.Day("2026-11-18").Count(x=>x.PlaybackId=="legacy")==1,"Calendar retains and deduplicates records across China midnight");
Check(daily.Day("../users.dat").Length==0,"Calendar rejects invalid days");
var studio=new Studio(directory);
Check(!studio.Options.GuestsSeek&&!studio.Options.GuestsSkip&&!studio.Options.GuestsMove&&!studio.Options.GuestsDelete,"Host controls are private by default");
studio.Edit("a","123","private",true);
Check(new Studio(directory).Read("a","123").Blocked&&!studio.Read("b","123").Blocked,"Private feedback survives restart");
var orderTest=new[]{"a","a","b","c","b"}.Select((u,i)=>new MusicBroadcaster.MusicOrderAction(i.ToString(),song,"test",u)).ToArray();
var rotate=typeof(MusicBroadcaster).GetMethod("Rotate",System.Reflection.BindingFlags.Static|System.Reflection.BindingFlags.NonPublic)!;
var rotated=(MusicBroadcaster.MusicOrderAction[])rotate.Invoke(null,new object[]{orderTest,"a"})!;
Check(string.Join("",rotated.Select(s=>s.EnqueuerId))=="bcaba","Turn scheduling rotates and keeps requester FIFO");
var reports = new ListeningReports(directory);
reports.Begin(new PlayableMusic(song){PlaybackId="one",StartAt=DateTimeOffset.UtcNow,Length=8000,ServiceName="NeteaseCloudMusic",Url="private-test-url"},"b","乙");
reports.Credit("a","甲","one",0,4);
reports.Credit("b","乙","one",1,5);
reports.Credit("a","甲","one",4,8);
reports.Credit("c","丙","other",4,8);
reports.Order("a","甲",song);
reports.Like("a",new PlayableMusic(song));
reports.Like("b",new PlayableMusic(song));
reports.Like("a",new PlayableMusic(song));
reports.Heart("b",song.Id);
reports.EndTrack("one",true);
reports.Save();
var fresh=new ListeningReports(directory);
JsonElement ReadMine(string id)=>JsonSerializer.SerializeToElement(fresh.Personal(new[]{id}));
Check(ReadMine("c").GetArrayLength()==0 && ReadMine("a")[0].GetProperty("seconds").GetDouble()==8,"Diary isolation and credit");
bool PeerHeart()=>ReadMine("a")[0].GetProperty("peers")[0].GetProperty("heart").GetBoolean();
fresh.SetChoices("a",new(Compare:true));
Check(!PeerHeart(),"No unilateral comparison");
fresh.SetChoices("b",new(Compare:true));
Check(PeerHeart(),"Mutual consent");
fresh.SetChoices("a",new());
Check(!PeerHeart()&&!File.ReadAllText(Path.Combine(directory,"listening-journal.json")).Contains("private-test-url"),"Consent revoked and playback URL omitted");
foreach (var format in new[]{"yyyy-MM","yyyy"})
{
    var report = JsonSerializer.SerializeToElement(new ListeningReports(directory).Read("a",DateTimeOffset.UtcNow.ToOffset(TimeSpan.FromHours(8)).ToString(format)));
    Check(report.GetProperty("seconds").GetDouble()==8 && report.GetProperty("partners").GetArrayLength()==1 &&
        report.GetProperty("partners")[0].GetProperty("value").GetDouble()==4 &&
        report.GetProperty("shared")[0].GetProperty("value").GetInt32()==2 &&
        report.GetProperty("orders")[0].GetProperty("name").GetString()=="甲" &&
        report.GetProperty("artists")[0].GetProperty("name").GetString()=="测试歌手","Period report restores intersections, distinct likes and rankings "+format);
}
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

var userConfig = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
    { ["DataPath"] = Path.Combine(directory, "account-users") }).Build();
using var accountUsers = new UserManager(new HttpContextAccessor(), DataProtectionProvider.Create(new DirectoryInfo(directory)), NullLogger<UserManager>.Instance, userConfig);
await accountUsers.StartAsync(default);
using var deviceOne = accountUsers.UseSession("device-one");
using var deviceTwo = accountUsers.UseSession("device-two");
using var otherAccount = accountUsers.UseSession("other-account");
await accountUsers.SaveNeteaseLoginAsync("device-one", "cookie-one", "netease-account", "同账号", 1);
await accountUsers.SaveNeteaseLoginAsync("device-two", "cookie-two", "netease-account", "同账号", 1);
await accountUsers.SaveNeteaseLoginAsync("other-account", "cookie-other", "other-netease-account", "另一账号", 1);
Check(accountUsers.ListeningGroup("device-one") == accountUsers.ListeningGroup("device-two")
    && accountUsers.ListeningGroup("device-one") != accountUsers.ListeningGroup("other-account"),
    "Same NetEase account shares one listening group and different accounts stay separate");
Check(accountUsers.ListeningIds("device-one").ToHashSet().SetEquals(new[] { "device-one", "device-two" }),
    "Account listening group retains both device statistic keys");
Check(accountUsers.ListeningGroup("unregistered-guest") == "guest:unregistered-guest",
    "Unregistered guests retain independent listening groups");
await accountUsers.StopAsync(default);

var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
    { ["DataPath"] = Path.Combine(directory, "users"), ["PlaybackHistoryPath"] = Path.Combine(directory, "room.json") }).Build();
using var users = new UserManager(new HttpContextAccessor(), DataProtectionProvider.Create(new DirectoryInfo(directory)), NullLogger<UserManager>.Instance, config);
await users.StartAsync(default);
using var requesterSession = users.UseSession("requester");
await users.RenameUserByIdAsync("requester", "原点歌人");
var hub = new TestHub();
var timeline = new RoomTimeline(hub, users);
var testApi = new TestApi(song);
var broadcaster = new MusicBroadcaster(new[] { testApi }, hub, users, NullLogger<MusicBroadcaster>.Instance, config, timeline);
async Task WaitUntil(Func<bool> predicate)
{
    using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(8));
    while (!predicate()) await Task.Delay(50, timeout.Token);
}
await broadcaster.EnqueueMusic(song, "NeteaseCloudMusic", "requester");
await WaitUntil(() => broadcaster.NowPlaying is not null);
Check(hub.ClientsImpl.RoomEvents.Single(e => e.Kind == "order") is { Name: "原点歌人", SongName: "测试歌曲", SongArtists.Length: > 0 }
    && timeline.Snapshot().All(e => e.Kind != "order"), "Successful enqueue broadcasts one named notice without adding it to chat history");
var firstId = broadcaster.NowPlaying!.Value.music.PlaybackId;
Check(broadcaster.NowPlaying.Value.music.StartAt > DateTimeOffset.UtcNow.AddSeconds(2), "Room schedules playback after a shared preparation window");
await broadcaster.NextSong("requester");
var completed = (await broadcaster.GetPlaybackHistory()).Entries;
Check(completed.Single().PlaybackId == firstId && completed[0].EnqueuerName == "原点歌人", "Skip records the completed song with its original enqueuer");
await broadcaster.EnqueueMusic(song, "NeteaseCloudMusic", "requester");
await WaitUntil(() => broadcaster.NowPlaying is not null);
var second = broadcaster.NowPlaying!.Value.music;
await broadcaster.ToggleRoomPlayback("requester", true);
await broadcaster.SeekTo(firstId, 1);
await broadcaster.SeekTo(song.Id, 0.5);
Check(broadcaster.SnapshotPlayback("requester")!.Position == 0 && hub.ClientsImpl.SeekEvents.IsEmpty,
    "An earlier playback ID and the repeated song's metadata ID cannot seek a new playback");
await broadcaster.SeekTo(second.PlaybackId, 1.999);
await Task.Delay(100);
var pausedSnapshot = broadcaster.SnapshotPlayback("requester")!;
Check(pausedSnapshot.Paused && pausedSnapshot.Position == 1.999 && pausedSnapshot.Music.StartAt < DateTimeOffset.UtcNow
    && hub.ClientsImpl.SeekEvents.Single() == (second.PlaybackId, 1.999),
    "A paused seek publishes its playback ID and is reflected in the frozen snapshot, including before the countdown");
await broadcaster.ToggleRoomPlayback("requester", true);
await WaitUntil(() => hub.ClientsImpl.HistoryUpdates >= 2);
completed = (await broadcaster.GetPlaybackHistory()).Entries;
Check(completed.Length == 2 && completed[0].PlaybackId != firstId, "Natural ending records a second playback and publishes to the room");

await broadcaster.EnqueueMusic(song, "NeteaseCloudMusic", "requester");
await WaitUntil(() => broadcaster.NowPlaying is not null);
var left = broadcaster.NowPlaying!.Value.music;
await broadcaster.EnqueueMusic(song, "NeteaseCloudMusic", "requester");
await WaitUntil(() => hub.ClientsImpl.PreparationUpdates == 1);
var replaced = (await broadcaster.GetPreparedPlayback())!;
Check(await broadcaster.RemoveQueuedSong(replaced.ActionId), "The room can remove a preloaded queue entry");
await broadcaster.EnqueueMusic(song, "NeteaseCloudMusic", "requester");
await WaitUntil(() => hub.ClientsImpl.PreparationUpdates == 2);
var prepared = (await broadcaster.GetPreparedPlayback())!;
Check(prepared.ActionId != replaced.ActionId && prepared.CurrentPlaybackId == left.PlaybackId
    && prepared.PlaybackId != left.PlaybackId, "The current queue head has a unique play ID even for repeated songs");
var stopCount = hub.ClientsImpl.PlaybackStops;
await broadcaster.ToggleRoomPlayback("requester", true);
await Task.Delay(350);
Check(broadcaster.NowPlaying?.music.PlaybackId == left.PlaybackId, "A prepared next song waits for the whole-room pause");
await broadcaster.ToggleRoomPlayback("requester", true);
await broadcaster.SeekTo(left.PlaybackId, 1.8);
await WaitUntil(() => hub.ClientsImpl.HistoryUpdates >= 3);
completed = (await broadcaster.GetPlaybackHistory()).Entries;
Check(completed[0].PlaybackId == left.PlaybackId && broadcaster.NowPlaying?.music.PlaybackId == prepared.PlaybackId
    && broadcaster.NowPlaying?.music.StartAt <= DateTimeOffset.UtcNow && hub.ClientsImpl.PlaybackStops == stopCount,
    "Natural handoff commits the prepared playback without clearing the room or scheduling a new countdown");
Check((await broadcaster.GetQueueState()).Entries.Length == 0, "Natural handoff consumes just the prepared queue entry");
await broadcaster.NextSong("requester");
var stored = await File.ReadAllTextAsync(Path.Combine(directory, "room.json"));
Check(!stored.Contains("private-audio-token"), "History stores metadata without playable URLs");

var slow = song with { Id = "slow" };
var replacementHead = song with { Id = "replacement" };
await broadcaster.EnqueueMusic(song with { Id = "long" }, testApi.ServiceName, "requester");
await WaitUntil(() => broadcaster.NowPlaying is not null);
var preparationOwner = broadcaster.NowPlaying!.Value.music.PlaybackId;
var blocked = testApi.Block(slow.Id);
await broadcaster.EnqueueMusic(slow, testApi.ServiceName, "requester");
await blocked.Started.Task.WaitAsync(TimeSpan.FromSeconds(2));
await broadcaster.EnqueueMusic(replacementHead, testApi.ServiceName, "requester");
var beforeMove = await broadcaster.GetQueueState();
await broadcaster.TopSong(beforeMove.Entries[1].ActionId, "requester");
await blocked.Canceled.Task.WaitAsync(TimeSpan.FromSeconds(2));
await WaitUntil(() => hub.ClientsImpl.Preparations.Any(cue => cue.ActionId == beforeMove.Entries[1].ActionId));
var afterMove = await broadcaster.GetQueueState();
Check(afterMove.Revision == beforeMove.Revision + 1
    && afterMove.Entries.Select(entry => entry.ActionId).SequenceEqual(beforeMove.Entries.Reverse().Select(entry => entry.ActionId))
    && hub.ClientsImpl.QueueDeltas.Last().Kind == "moveToFront"
    && hub.ClientsImpl.Preparations.All(cue => cue.ActionId != beforeMove.Entries[0].ActionId),
    "Moving the queue head cancels in-flight resolution and prepares the replacement with the same action ID");
await broadcaster.RemoveQueuedSong(afterMove.Entries[0].ActionId);
await broadcaster.RemoveQueuedSong(afterMove.Entries[1].ActionId);
var deadline = testApi.Block(slow.Id);
await broadcaster.EnqueueMusic(slow, testApi.ServiceName, "requester");
await deadline.Started.Task.WaitAsync(TimeSpan.FromSeconds(2));
await deadline.Canceled.Task.WaitAsync(TimeSpan.FromSeconds(6));
Check((await broadcaster.GetPreparedPlayback()) is null, "The preparation deadline cancels the underlying provider without publishing a cue");
await broadcaster.RemoveQueuedSong((await broadcaster.GetQueueState()).Entries.Single().ActionId);
var skipBlocked = testApi.Block(slow.Id);
await broadcaster.EnqueueMusic(slow, testApi.ServiceName, "requester");
await skipBlocked.Started.Task.WaitAsync(TimeSpan.FromSeconds(2));
await broadcaster.NextSong("requester");
await skipBlocked.Canceled.Task.WaitAsync(TimeSpan.FromSeconds(2));
Check(hub.ClientsImpl.Preparations.All(cue => cue.CurrentPlaybackId != preparationOwner || cue.Id != slow.Id),
    "Skipping cancels the old playback's preparation before its result can be published");
await WaitUntil(() => broadcaster.NowPlaying?.music.Id == slow.Id);
await broadcaster.NextSong("requester");
await broadcaster.ToggleRoomPlayback("requester", true);

using var disconnect = new CancellationTokenSource();
var startedLookups = 0;
var pendingOrders = Enumerable.Range(0, 8).Select(_ => broadcaster.EnqueueMusic(async token =>
{
    Interlocked.Increment(ref startedLookups);
    await Task.Delay(Timeout.InfiniteTimeSpan, token);
    return song;
}, testApi.ServiceName, "requester", disconnect.Token)).ToArray();
await ExpectHubFailure(() => broadcaster.EnqueueMusic(_ =>
{
    Interlocked.Increment(ref startedLookups);
    return Task.FromResult(song);
}, testApi.ServiceName, "requester", default), "正在处理其他点歌请求");
disconnect.Cancel();
try { await Task.WhenAll(pendingOrders); }
catch (OperationCanceledException) { }
Check(startedLookups == 8 && (await broadcaster.GetQueueState()).Entries.Length == 0,
    "Admission bounds provider lookups and releases canceled reservations without enqueueing");

var queueStart = (await broadcaster.GetQueueState()).Revision;
for (var i = 0; i < MusicBroadcaster.QueueCapacity; i++)
    await broadcaster.EnqueueMusic(song with { Id = i.ToString() }, testApi.ServiceName, "batch-requester");
var full = await broadcaster.GetQueueState();
await ExpectHubFailure(() => broadcaster.EnqueueMusic(_ =>
{
    Interlocked.Increment(ref startedLookups);
    return Task.FromResult(song);
}, testApi.ServiceName, "requester", default), "待播队列已满");
var batchDeltas = hub.ClientsImpl.QueueDeltas.Where(delta => delta.Revision > queueStart).ToArray();
Check(startedLookups == 8 && full.Entries.Length == MusicBroadcaster.QueueCapacity
    && full.Entries.Select(entry => entry.Music.Id).SequenceEqual(Enumerable.Range(0, MusicBroadcaster.QueueCapacity).Select(i => i.ToString()))
    && batchDeltas.Select(delta => delta.ActionId).SequenceEqual(full.Entries.Select(entry => entry.ActionId))
    && batchDeltas.Select(delta => delta.Revision).SequenceEqual(Enumerable.Range(1, MusicBroadcaster.QueueCapacity).Select(i => queueStart + i)),
    "Full-size batches keep request order and action IDs, and full rooms reject before lookup");
await broadcaster.RemoveQueuedSong(full.Entries[0].ActionId);
await ExpectHubFailure(() => broadcaster.EnqueueMusic(song, testApi.ServiceName, "batch-requester"), "点歌请求过多");
foreach (var entry in full.Entries.Skip(1)) await broadcaster.RemoveQueuedSong(entry.ActionId);

var sendBarrier = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
var sendEntered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
hub.ClientsImpl.DelayQueueDelta = token =>
{
    sendEntered.TrySetResult();
    return sendBarrier.Task.WaitAsync(token);
};
var queued = broadcaster.EnqueueMusic(song, testApi.ServiceName, "requester");
await sendEntered.Task.WaitAsync(TimeSpan.FromSeconds(2));
var duringSend = await broadcaster.GetQueueState().WaitAsync(TimeSpan.FromSeconds(1));
Check(duringSend.Entries.Single().Music.Id == song.Id, "A waiting transport cannot block a fresh queue snapshot");
sendBarrier.SetResult();
await queued;
hub.ClientsImpl.DelayQueueDelta = null;
await broadcaster.RemoveQueuedSong(duringSend.Entries.Single().ActionId);
await broadcaster.ToggleRoomPlayback("requester", true);

var builder = WebApplication.CreateSlimBuilder(); builder.Logging.ClearProviders(); builder.WebHost.UseUrls("http://127.0.0.1:0");
await using var upstream = builder.Build();
var liked = new Dictionary<string, HashSet<long>> { ["account-a"] = new() { 1001 }, ["account-b"] = new() };
var providerRequestStarted = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
var providerRequestCanceled = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
var providerFallbackRequests = 0;
upstream.MapGet("/song/url/v1", async (HttpContext context) =>
{
    providerRequestStarted.TrySetResult();
    try { await Task.Delay(Timeout.InfiniteTimeSpan, context.RequestAborted); }
    catch (OperationCanceledException) { providerRequestCanceled.TrySetResult(); }
});
upstream.MapGet("/song/url", () =>
{
    Interlocked.Increment(ref providerFallbackRequests);
    return Results.StatusCode(503);
});
upstream.MapGet("/user/account", () => Results.Json(new { code = 200, profile = new { userId = 10 } }));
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
api.Login();
using (var providerCancellation = new CancellationTokenSource())
{
    var playable = api.GetPlayableMusicAsync(song, providerCancellation.Token);
    await providerRequestStarted.Task.WaitAsync(TimeSpan.FromSeconds(2));
    providerCancellation.Cancel();
    try { await playable; }
    catch (OperationCanceledException) { }
    await providerRequestCanceled.Task.WaitAsync(TimeSpan.FromSeconds(2));
    Check(playable.IsCanceled && providerFallbackRequests == 0,
        "Cancellation reaches the NetEase HTTP request and bypasses the fallback lookup");
}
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
var recoveryRoot = Path.Combine(directory, "recovery");
Directory.CreateDirectory(recoveryRoot);
var resumeConfig = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string,string?>
    { ["DataPath"]=recoveryRoot, ["RoomRecovery"]="true" }).Build();
var isolatedHub = new TestHub();
MusicBroadcaster RestartRoom() => new(new[]{new TestApi(song)}, isolatedHub, users,
    NullLogger<MusicBroadcaster>.Instance,resumeConfig,new RoomTimeline(isolatedHub,users));
var before = RestartRoom();
await before.EnqueueMusic(song with {Id="long"},testApi.ServiceName,"requester");
await WaitUntil(()=>before.NowPlaying!=null);
await before.ToggleRoomPlayback("requester",true);
await before.SeekTo(before.NowPlaying!.Value.music.PlaybackId,4.25);
await before.EnqueueMusic(song,testApi.ServiceName,"requester");
await before.EnqueueMusic(song with {Id="2002"},testApi.ServiceName,"requester");
using(var writer=new RoomCheckpoints(before,NullLogger<RoomCheckpoints>.Instance))
{
    await writer.StartAsync(default);
    await writer.StopAsync(default);
}
var snapshotPath=Path.Combine(recoveryRoot,"room-state.json");
await WaitUntil(()=>File.Exists(snapshotPath));
var savedRoom = File.ReadAllText(snapshotPath);
Check(!savedRoom.Contains("private-audio-token"),"Checkpoint excludes playback URL");
var autoSnapshot=System.Text.Json.Nodes.JsonNode.Parse(savedRoom)!;
autoSnapshot["Current"]!["EnqueuerId"]="room:autoplay";
File.WriteAllText(snapshotPath,autoSnapshot.ToJsonString());
var after = RestartRoom();
await WaitUntil(()=>after.NowPlaying!=null);
Check(after.RoomPlaybackState == (true,4.25) && after.NowPlaying!.Value.music.Id=="long"
    && (await after.GetQueueState()).Entries.Select(x=>x.Music.Id).SequenceEqual(new[]{"1001","2002"}),
    "Restart restores paused autoplay track and ordered queue even before listeners return");
DownloadJobs Jobs() => new(new DownloadLibrary(recoveryRoot),users,isolatedHub,Array.Empty<IMusicApi>(),resumeConfig);
var jobs21=Jobs();
Check(jobs21.Enqueue("test",new[]{"1","2","2"})==2 && Jobs().Read("test").Length==2
    && Jobs().Enqueue("test",new[]{"1"})==0,"Pending downloads survive restart without duplication");
File.WriteAllText(Path.Combine(recoveryRoot,"unrelated.txt"),"skip");
var backupDay=new DateTimeOffset(2026,1,1,16,1,0,TimeSpan.Zero);
DailyBackup.Run(recoveryRoot,backupDay);
var copies=Path.Combine(recoveryRoot,"backups");
var firstBackup=Path.Combine(copies,"2026-01-02");
Check(File.Exists(Path.Combine(firstBackup,"room-state.json")) && !File.Exists(Path.Combine(firstBackup,"unrelated.txt")),"Daily backup follows China date and allowlist");
Directory.CreateDirectory(Path.Combine(copies,"1999-01-01"));
for(int n=0;n<=30;n++) DailyBackup.Run(recoveryRoot,backupDay.AddDays(n));
Check(!Directory.Exists(firstBackup) && Directory.Exists(Path.Combine(copies,"1999-01-01"))
    && Directory.GetDirectories(copies).Length==31,"Retention keeps 30 days and unrelated folders");
{

var roomRadioReportsDir = Path.Combine(directory, "listening-roomRadioReports");
Directory.CreateDirectory(roomRadioReportsDir);
var roomRadioReports = new ListeningReports(roomRadioReportsDir);
roomRadioReports.Order("u1", "Alice", song with { Id = "101" }, "NeteaseCloudMusic");
roomRadioReports.Order("u1", "Alice", song with { Id = "101" }, "NeteaseCloudMusic");
roomRadioReports.Order("u1a", "Alice", song with { Id = "103" }, "NeteaseCloudMusic");
roomRadioReports.Order("u1", "Alice", song with { Id = "102" }, "OtherService");
roomRadioReports.Order("u2", "Bob", song with { Id = "201" }, "NeteaseCloudMusic");
roomRadioReports.Like("u1", new PlayableMusic(song with { Id = "101" }) { ServiceName = "NeteaseCloudMusic" });
roomRadioReports.Like("u1a", new PlayableMusic(song with { Id = "104" }) { ServiceName = "NeteaseCloudMusic" });
roomRadioReports.Like("u1", new PlayableMusic(song with { Id = "105" }) { ServiceName = "OtherService" });
roomRadioReports.Like("u2", new PlayableMusic(song with { Id = "202" }) { ServiceName = "NeteaseCloudMusic" });
var online = new[] { new[] { "u1", "u1a" } };
var expected = new[] { "101", "103", "104" };
var seeds = roomRadioReports.RadioSeeds(online);
Check(seeds.Length == expected.Length && new HashSet<string>(seeds).SetEquals(expected), "RadioSeeds filters online, alias, NeteaseCloudMusic, likes, and duplicates");
var offlineSeeds = roomRadioReports.RadioSeeds(new[] { new[] { "u2" } });
Check(offlineSeeds.Length == 2 && new HashSet<string>(offlineSeeds).SetEquals(new[] { "201", "202" }), "RadioSeeds includes offline user only when online");
Check(roomRadioReports.RadioSeeds(new[] { new[] { "u3" } }).Length == 0, "RadioSeeds excludes users without activity");
roomRadioReports.Save();
Check(File.Exists(Path.Combine(roomRadioReportsDir, "room-reports.json")), "Save writes room-reports.json");
var radioReopened = new ListeningReports(roomRadioReportsDir);
var reloadedSeeds = radioReopened.RadioSeeds(online);
Check(reloadedSeeds.Length == expected.Length && new HashSet<string>(reloadedSeeds).SetEquals(expected), "RadioSeeds persists after Save and reopen");

}
var beatSamples=Enumerable.Range(0,8000).SelectMany(i=>BitConverter.GetBytes((short)(i>=4000 && i<4400 ? 26000*Math.Sin(i*Math.PI/40):0))).ToArray();
var beat=JsonSerializer.SerializeToElement(TrackVisuals.Measure(beatSamples));
Check(beat.GetProperty("peaks").GetArrayLength()==120 && beat.GetProperty("bass")[20].GetDouble()>.5 && beat.GetProperty("bass")[1].GetDouble()==0,"Bass pulses and waveform derive from PCM");
await users.StopAsync(default);
Console.WriteLine("All history, transport and favorite checks passed with synthetic accounts.");
static void Check(bool condition, string message) { if (!condition) throw new Exception(message); Console.WriteLine("PASS " + message); }

static async Task ExpectHubFailure(Func<Task> request, string message)
{
    try { await request(); }
    catch (HubException error) when (error.Message.Contains(message, StringComparison.Ordinal)) { return; }
    throw new Exception($"Expected hub error containing {message}.");
}

sealed class TestHub : IHubContext<MusicHub>
{
    public TestClients ClientsImpl { get; } = new();
    public IHubClients Clients => ClientsImpl;
    public IGroupManager Groups => null!;
}
sealed class TestClients : IHubClients, IClientProxy
{
    public int HistoryUpdates;
    public int PreparationUpdates;
    public int PlaybackStops;
    public ConcurrentQueue<(string PlaybackId, double Seconds)> SeekEvents { get; } = new();
    public ConcurrentQueue<MusicBroadcaster.QueueDelta> QueueDeltas { get; } = new();
    public ConcurrentQueue<RoomEvent> RoomEvents { get; } = new();
    public ConcurrentQueue<MusicBroadcaster.PreparedPlayback> Preparations { get; } = new();
    public Func<CancellationToken, Task>? DelayQueueDelta;
    public Task SendCoreAsync(string method, object?[] args, CancellationToken cancellationToken = default)
    {
        if (method == "PlaybackHistoryChanged") Interlocked.Increment(ref HistoryUpdates);
        if (method == "PrepareNextPlayback" && args[0] is MusicBroadcaster.PreparedPlayback prepared)
        {
            Preparations.Enqueue(prepared);
            Interlocked.Increment(ref PreparationUpdates);
        }
        if (method == "PlaybackPosition") SeekEvents.Enqueue(((string)args[0]!, (double)args[1]!));
        if (method == "RoomEvent" && args[0] is RoomEvent roomEvent) RoomEvents.Enqueue(roomEvent);
        if (method == "QueueDelta")
        {
            QueueDeltas.Enqueue((MusicBroadcaster.QueueDelta)args[0]!);
            if (DelayQueueDelta is { } delay) return delay(cancellationToken);
        }
        if (method == "PlaybackStopped") Interlocked.Increment(ref PlaybackStops);
        return Task.CompletedTask;
    }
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
    public sealed record BlockedResolution(TaskCompletionSource Started, TaskCompletionSource Canceled);
    private readonly ConcurrentDictionary<string, BlockedResolution> _blocked = new();
    public string ServiceName => "NeteaseCloudMusic";
    public Task<bool> TrySetCredentialAsync(string credential) => Task.FromResult(true);
    public Task<Music> GetMusicByIdAsync(string id, CancellationToken cancellationToken = default) => Task.FromResult(song);
    public BlockedResolution Block(string id) => _blocked[id] = new(
        new(TaskCreationOptions.RunContinuationsAsynchronously), new(TaskCreationOptions.RunContinuationsAsynchronously));
    public async Task<PlayableMusic> GetPlayableMusicAsync(Music music, CancellationToken cancellationToken = default)
    {
        if (_blocked.TryRemove(music.Id, out var blocked))
        {
            blocked.Started.SetResult();
            try { await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken); }
            finally { blocked.Canceled.SetResult(); }
        }
        return new PlayableMusic(music) { Length = music.Id == "long" ? 12000 : 2000, Url = "https://test/private-audio-token" };
    }
    public Task<IEnumerable<Music>> SearchMusicByNameAsync(string name) => throw new NotSupportedException();
    public Task<IEnumerable<MusicServiceUser>> SearchUserAsync(string keyword) => throw new NotSupportedException();
    public Task<IEnumerable<PlayList>> GetUserPlayListAsync(string id) => throw new NotSupportedException();
    public Task<IEnumerable<Music>> GetMusicsByPlaylistAsync(string id, int offset = 0) => throw new NotSupportedException();
}
