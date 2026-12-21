using System.Security.Claims;
using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Logging.Abstractions;
using MusicParty;
using MusicParty.Controllers;
using MusicParty.Hub;
using MusicParty.MusicApi.NeteaseCloudMusic;

var builder = WebApplication.CreateSlimBuilder();
builder.Logging.ClearProviders();
builder.WebHost.UseUrls("http://127.0.0.1:0");
await using var upstream = builder.Build();
var received = new ConcurrentQueue<string>();
var qrCredentials = new ConcurrentQueue<string>();
var qrKeys = new ConcurrentDictionary<string, string>();
upstream.MapGet("/user/account", () => Results.Json(new { code = 200, profile = new { userId = 9009 } }));
upstream.MapPost("/user/detail", () => Results.Json(new { code=200, profile=new { userId=1001,nickname="test",phone="NEVER_INCLUDE" },level=9 }));
upstream.MapPost("/user/record", () => Results.Json(new { code=200,weekData=new[]{new{song=new{id=12,name="sample",ar=Array.Empty<string>()},playCount=3}} }));
upstream.MapPost("/user/account", async (HttpContext context) =>
{
    using var body = await JsonDocument.ParseAsync(context.Request.Body);
    Check(!context.Request.Headers.ContainsKey("Cookie"), "Visitor account request has no room-owner Cookie header");
    return CookieLabel(body.RootElement) switch
    {
        "expired" => Results.Json(new { code = 301 }),
        "invalid-profile" => Results.Json(new { code = 200, profile = new { userId = 0 } }),
        "qr-owner" => Results.Json(new { code = 200, profile = new { userId = 1234 } }),
        "visitor-a" => Results.Json(new { code = 200, profile = new { userId = 1001 } }),
        _ => Results.Json(new { code = 200, profile = new { userId = 2002 } })
    };
});
upstream.MapGet("/login/qr/key", (HttpContext context) =>
{
    Check(!context.Request.Headers.ContainsKey("Cookie"), "QR setup uses its isolated client");
    if (!qrCredentials.TryDequeue(out var credential)) return Results.BadRequest();
    var key = Guid.NewGuid().ToString("N");
    qrKeys[key] = credential;
    return Results.Json(new { data = new { unikey = key } });
});
upstream.MapGet("/login/qr/create", () => Results.Json(new { data = new { qrimg = "synthetic-qr" } }));
upstream.MapGet("/login/qr/check", (string key) => Results.Json(new { code = 803, cookie = $"MUSIC_U={qrKeys[key]}; Path=/" }));
upstream.MapPost("/recommend/songs", async (HttpContext context) =>
{
    using var body = await JsonDocument.ParseAsync(context.Request.Body);
    var cookie = CookieLabel(body.RootElement);
    Check(!context.Request.Headers.ContainsKey("Cookie"), "Daily request has no room-owner Cookie header");
    Check(body.RootElement.GetProperty("timestamp").GetInt64() > 0, "Upstream cache bypassed with timestamp");
    received.Enqueue(cookie);
    if (cookie == "unavailable") return Results.StatusCode(503);
    if (cookie == "empty") return Results.Json(new { code = 200, data = new { dailySongs = Array.Empty<object>() } });
    if (cookie == "malformed") return Results.Json(new { code = 200, data = new { } });
    if (cookie == "visitor-b") return Results.Json(new { code = 200, recommend = new[] {
        new { id = 2002, name = "B's daily song", duration = 180000, artists = new[] {new { id = 22, name = "Artist B" }}, album = new { id = 222, name = "Album B", picUrl = "http://example.test/b.jpg" } }
    } });
    return Results.Json(new { code = 200, data = new { dailySongs = new[] {
        new { id = 1001, name = "A's daily song", dt = 200000, ar = new[] {new { id = 11, name = "Artist A" }}, al = new { id = 111, name = "Album A", picUrl = "http://example.test/a.jpg" } }
    } } });
});
upstream.MapPost("/history/recommend/songs", async (HttpContext context) => {
    using var body = await JsonDocument.ParseAsync(context.Request.Body);
    Check(!context.Request.Headers.ContainsKey("Cookie"), "Private history uses no shared Cookie header");
    return CookieLabel(body.RootElement) == "visitor-a"
        ? Results.Json(new { code = 200, data = new { dates = new[] { "2026-11-10", "2026-11-11" } } }) : Results.StatusCode(403);
});
upstream.MapPost("/history/recommend/songs/detail", async (HttpContext context) => {
    using var body = await JsonDocument.ParseAsync(context.Request.Body);
    Check(body.RootElement.GetProperty("date").GetString() == "2026-11-11" && CookieLabel(body.RootElement) == "visitor-a", "Selected date and visitor reach history endpoint");
    return Results.Json(new { code = 200, data = new { songs = new[] { new { id = 3003, name = "History song" } } } });
});
var permissionQueries = new ConcurrentDictionary<string, string>();
upstream.MapPost("/song/detail", async (HttpContext context) =>
{
    using var body = await JsonDocument.ParseAsync(context.Request.Body);
    var user = CookieLabel(body.RootElement);
    var id = int.Parse(body.RootElement.GetProperty("ids").GetString()!);
    if (context.Request.Headers.ContainsKey("Cookie") || user is not ("visitor-a" or "visitor-b") ||
        !permissionQueries.TryAdd(context.Request.Query["nonce"].Single()!, user))
        return Results.BadRequest();
    if (id == 1110) return Results.StatusCode(503);
    if (id == 1111) return Results.Json(new { code = 200, privileges = new[] { new { id } } });
    var fee = id switch { 1101 => 1, 1102 => 4, 1103 => 99, 1104 => 0, _ => 8 };
    var grant = new {
        id = id == 1105 ? 9999 : id, fee, code = 0, st = id == 1106 ? -200 : 0,
        pl = id == 1107 ? 0 : 320000, fl = fee is 0 or 8 ? 128000 : 0,
        payed = user == "visitor-a" ? 1 : 0,
        freeTrialPrivilege = new { userConsumable = id == 1108 }
    };
    return Results.Json(new { code = 200, privileges = new[] { grant } });
});
await upstream.StartAsync();
var url = upstream.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
var api = new RecordingApi(url);
var plays = api.Plays;
api.Login();
var directory = Path.Combine(Path.GetTempPath(), "musicparty-daily-checks-" + Guid.NewGuid().ToString("N"));
var statePath = Path.Combine(directory, "users.dat");
var protection = DataProtectionProvider.Create(new DirectoryInfo(directory));
var clock = new CheckClock();
var roomBuilder = WebApplication.CreateSlimBuilder();
roomBuilder.Logging.ClearProviders();
roomBuilder.WebHost.UseUrls("http://127.0.0.1:0");
roomBuilder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
    { ["DataPath"] = directory, ["RoomOwnerNeteaseUserId"] = "1234" });
roomBuilder.Services.AddControllers().AddApplicationPart(typeof(ApiController).Assembly);
roomBuilder.Services.AddAuthentication("Cookies").AddCookie("Cookies");
roomBuilder.Services.AddHttpContextAccessor();
roomBuilder.Services.AddSingleton<IDataProtectionProvider>(protection);
roomBuilder.Services.AddSingleton<TimeProvider>(clock);
roomBuilder.Services.AddSingleton<UserManager>();
roomBuilder.Services.AddHostedService(services => services.GetRequiredService<UserManager>());
roomBuilder.Services.AddSingleton<IEnumerable<MusicParty.MusicApi.IMusicApi>>(new[] { api });
roomBuilder.Services.AddSingleton<MusicBroadcaster>();
roomBuilder.Services.AddSingleton<RoomTimeline>();
roomBuilder.Services.AddSingleton<ListeningTotals>();
roomBuilder.Services.AddSingleton(new DownloadLibrary(directory));
roomBuilder.Services.AddSignalR();
await using var room = roomBuilder.Build();
room.UseRouting();
room.UseAuthentication();
room.UsePreprocess();
room.UseAuthorization();
room.MapControllers();
room.MapHub<MusicHub>("/music");
room.MapGet("/unrelated", () => Results.Ok());
await room.StartAsync();
var roomUrl = room.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
var users = room.Services.GetRequiredService<UserManager>();
var accessor = room.Services.GetRequiredService<IHttpContextAccessor>();
using var stranger = Browser();
using var unrelated = await stranger.GetAsync("/unrelated");
Check(unrelated.IsSuccessStatusCode && !unrelated.Headers.Contains("Set-Cookie"), "An unrelated route issues no guest identity");
using var servicesPage = await stranger.GetAsync("/api/musicservices");
Check(servicesPage.IsSuccessStatusCode && !servicesPage.Headers.Contains("Set-Cookie"), "The public API issues no guest identity");
using var removedRoute = await stranger.PostAsJsonAsync("/api/setcredential/NeteaseCloudMusic", "synthetic");
Check(removedRoute.StatusCode == HttpStatusCode.NotFound, "The old shared credential mutation route is absent");
using var unauthenticatedPoll = await stranger.GetAsync("/api/neteasecloudmusic/qr");
Check(unauthenticatedPoll.StatusCode == HttpStatusCode.Unauthorized && !unauthenticatedPoll.Headers.Contains("Set-Cookie"), "Protected routes do not issue their own visitor identity");
using var unauthenticatedHub = await stranger.PostAsync("/music/negotiate?negotiateVersion=1", null);
Check(unauthenticatedHub.StatusCode == HttpStatusCode.Unauthorized, "SignalR requires a session before negotiation");

var idle = await Profile(stranger);
var concurrent = await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => Profile(stranger)));
Check(concurrent.All(id => id == idle), "Parallel requests share the established cookie identity");
using var hubNegotiation = await stranger.PostAsync("/music/negotiate?negotiateVersion=1", null);
Check(hubNegotiation.IsSuccessStatusCode && !hubNegotiation.Headers.Contains("Set-Cookie"), "SignalR negotiation reuses the same guest cookie");
using var activeGuest = users.UseSession("active-guest");
clock.Advance(TimeSpan.FromMinutes(32));
using (var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5)))
    while (users.FindUserById(idle) is not null) await Task.Delay(100, deadline.Token);
Check(users.FindUserById("active-guest") is not null && !File.Exists(statePath), "Idle guests are reclaimed without saving anonymous visits or removing active guests");
Check(await Profile(stranger) == idle, "A valid guest cookie restores its original identity after reclamation");

using var publicOnlyBrowser = Browser();
var publicId = await Profile(publicOnlyBrowser);
var publicOnly = Controller(publicId);
using var publicBind = await publicOnlyBrowser.GetAsync("/api/NeteaseCloudMusic/bind/1234");
Check(publicBind.IsSuccessStatusCode, "Public playlist binding remains available");
Check(await publicOnly.NeteaseDailyRecommendations(default) is ConflictObjectResult, "Public account binding cannot read personalized daily songs");
Check(publicOnly.DownloadNeteaseSongs(null!, new[] { "1001" }) is ForbidResult && !HubOwner(publicId),
    "Publicly binding the exact owner ID cannot grant REST or Hub ownership");

using var anotherVisitor = Browser();
var anotherId = await Profile(anotherVisitor);
Check(await Login(anotherVisitor, "visitor-b") == "authenticated", "QR verifies a non-owner account against its own credential");
using var anotherBind = await anotherVisitor.GetAsync("/api/NeteaseCloudMusic/bind/1234");
using var anotherAccess = await anotherVisitor.GetAsync("/api/neteasecloudmusic/downloads");
Check(anotherBind.IsSuccessStatusCode && anotherAccess.StatusCode == HttpStatusCode.Forbidden && !HubOwner(anotherId),
    "A different account's QR login plus the owner's public binding cannot grant ownership");

using var ownerBrowser = Browser();
var ownerId = await Profile(ownerBrowser);
Check(await Login(ownerBrowser, "invalid-profile") == "failed" && !HubOwner(ownerId), "Invalid upstream identities fail closed");
Check(await Login(ownerBrowser, "qr-owner") == "authenticated", "QR accepts the verified owner account");
using var ownerAccess = await ownerBrowser.GetAsync("/api/neteasecloudmusic/downloads");
Check(ownerAccess.IsSuccessStatusCode && HubOwner(ownerId), "Verified owner passes the REST and Hub checks");
Check(await Profile(ownerBrowser) == ownerId && HubOwner(ownerId), "Revisiting the guest bootstrap preserves the verified session");
using (var restored = new UserManager(accessor, protection, NullLogger<UserManager>.Instance, roomBuilder.Configuration))
    Check(restored.IsRoomOwner(ownerId) && restored.GetNeteaseCredential(ownerId) == "MUSIC_U=qr-owner" && !restored.IsRoomOwner(anotherId),
        "A new manager restores the verified UID and QR credential together");
Check(await Login(ownerBrowser, "visitor-b") == "authenticated" && !HubOwner(ownerId),
    "A subsequent QR login replaces both the old credential and its owner UID");

using var retryGuest = users.UseSession("retry-guest");
var blockedPath = statePath + ".tmp";
Directory.CreateDirectory(blockedPath);
var failedWrite = false;
try { await users.SaveNeteaseLoginAsync("retry-guest", "synthetic-owner", "1234", null, 1); }
catch (IOException) { failedWrite = true; }
finally { Directory.Delete(blockedPath); }
Check(failedWrite && !HubOwner("retry-guest") && users.GetNeteaseCredential("retry-guest") is null,
    "An unsuccessful write cannot enable a new credential or owner rights");
clock.Advance(TimeSpan.FromSeconds(6));
await users.RenameUserByIdAsync("retry-guest", "retry-guest").WaitAsync(TimeSpan.FromSeconds(5));
Check(HubOwner("retry-guest"), "The coalesced writer retries pending state after a transient file error");

var legacyDirectory = Path.Combine(directory, "legacy");
Directory.CreateDirectory(legacyDirectory);
await File.WriteAllTextAsync(Path.Combine(legacyDirectory, "users.dat"), protection.CreateProtector("MusicParty.UserState.v1").Protect(
    """{"Users":[{"Id":"legacy","Name":"legacy","MusicApiServiceBindings":{"NeteaseCloudMusic":"1234"}}],"Credentials":[{"UserId":"legacy","Service":"NeteaseCloudMusic","Value":"legacy-qr"}]}"""));
var legacyConfig = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
    { ["DataPath"] = legacyDirectory, ["RoomOwnerNeteaseUserId"] = "1234" }).Build();
using (var legacy = new UserManager(accessor, protection, NullLogger<UserManager>.Instance, legacyConfig))
    Check(!legacy.IsRoomOwner("legacy") && legacy.GetNeteaseCredential("legacy") == "legacy-qr"
        && legacy.FindUserById("legacy")?.MusicApiServiceBindings["NeteaseCloudMusic"] == "1234", "Legacy public bindings and private playlists remain usable without proving ownership");

ApiController Controller(string user)
{
    var context = new DefaultHttpContext { User = new ClaimsPrincipal(new ClaimsIdentity(new[] { new Claim(ClaimTypes.Name, user) }, "test")) };
    return new ApiController(new[] { api }, users, NullLogger<ApiController>.Instance, null!, null!, null!, roomBuilder.Configuration) { ControllerContext = new ControllerContext { HttpContext = context } };
}

using var browserA = Browser();
var visitorA = await Profile(browserA);
await Login(browserA, "visitor-a");
var journalTest=new ListeningReports(roomBuilder.Configuration["DataPath"]!);
var mine=Controller(visitorA);
mine.Request.Headers["X-Party"]="1";
var basicData=await mine.MyCloud("basic",journalTest,default);
Check(basicData is OkObjectResult result && !JsonSerializer.Serialize(result.Value).Contains("NEVER_INCLUDE"),"Profile field whitelist");
Check(await mine.MyCloud("week",journalTest,default) is StatusCodeResult{StatusCode:403},"Private rankings disabled by default");
mine.Consent(new(Charts:true),journalTest);
Check(await mine.MyCloud("week",journalTest,default) is OkObjectResult,"Own opt-in ranking available");
var otherProfile=Controller(anotherId);
otherProfile.Request.Headers["X-Party"]="1";
Check(await otherProfile.MyCloud("week",journalTest,default) is StatusCodeResult{StatusCode:403},"Other account isolated");
mine.Consent(new(Charts:true,Offline:true),journalTest);
Check(await mine.MyCloud("week",journalTest,default) is StatusCodeResult{StatusCode:403},"Offline overrides cloud flags");
var a = (NeteaseCloudMusicApi.DailyRecommendations)((OkObjectResult)await Controller(visitorA).NeteaseDailyRecommendations(default)).Value!;
var b = (NeteaseCloudMusicApi.DailyRecommendations)((OkObjectResult)await Controller(anotherId).NeteaseDailyRecommendations(default)).Value!;
Check(a.Songs.Single().Id == "1001" && b.Songs.Single().Id == "2002", "Different visitors receive their own recommendations");
Check(a.Songs.Single().ArtistRefs.Single().Id == "11" && a.Songs.Single().AlbumId == "111", "Modern songs preserve artist and album indices");
Check(b.Songs.Single().ArtistRefs.Single().Id == "22" && b.Songs.Single().AlbumId == "222", "Legacy songs preserve artist and album indices");
Check(a.Date == DateTime.UtcNow.AddHours(8).ToString("yyyy-MM-dd"), "Date follows NetEase China timezone");
await Controller(visitorA).NeteaseDailyRecommendations(default);
Check(received.Count(c => c == "visitor-a") == 2 && !received.Contains("room-owner"), "Refresh refetches without falling back to room-owner credentials");
using var expired = users.UseSession("expired");
using var unavailable = users.UseSession("unavailable");
using var malformed = users.UseSession("malformed");
using var emptyLogin = users.UseSession("empty");
await Task.WhenAll(new[] { "expired", "unavailable", "malformed", "empty" }.Select(id => users.SaveNeteaseLoginAsync(id, id, "2002", null, 1)));
Check(users.ListeningIds("unavailable")[0] == users.ListeningIds("malformed")[0]
    && users.ListeningIds("unavailable").Contains("empty"), "Verified account shares historical listening IDs");
using (var statsReload = new UserManager(accessor, protection, NullLogger<UserManager>.Instance, roomBuilder.Configuration))
    Check(statsReload.ListeningIds("empty").SequenceEqual(users.ListeningIds("empty")), "Listening IDs persist across restarts");
Check(await Controller("expired").NeteaseDailyRecommendations(default) is ConflictObjectResult && users.GetNeteaseCredential("expired") is null,
    "Expired login requests reauthentication and revokes the credential");
Check(!users.ListeningIds("expired").Intersect(users.ListeningIds("empty")).Any(), "Expired login cannot inherit signed-in totals");
Check(await Controller("unavailable").NeteaseDailyRecommendations(default) is ObjectResult { StatusCode: 502 }, "Upstream failure produces a retryable error");
Check(await Controller("malformed").NeteaseDailyRecommendations(default) is ObjectResult { StatusCode: 502 }, "Malformed responses do not masquerade as an empty list");
var empty = (NeteaseCloudMusicApi.DailyRecommendations)((OkObjectResult)await Controller("empty").NeteaseDailyRecommendations(default)).Value!;
Check(empty.Songs.Length == 0, "Empty daily songs remain a valid empty result");
Check(await publicOnly.HistoryDates(default) is ConflictObjectResult, "History requires visitor login");
Check(await Controller(anotherId).HistoryDates(default) is ObjectResult { StatusCode: 403 }, "History permission denial is distinct");
var dates = (string[])((OkObjectResult)await Controller(visitorA).HistoryDates(default)).Value!;
Check(dates.SequenceEqual(new[] { "2026-11-11", "2026-11-10" }), "Only returned history dates appear newest first");
var previous = (NeteaseCloudMusicApi.DailyRecommendations)((OkObjectResult)await Controller(visitorA).HistorySongs(dates[0], default)).Value!;
Check(previous.Songs.Single().Id == "3003", "Historical songs retain orderable IDs");
using var sync = new NeteaseListeningSync(users, new[] { api }, room.Services.GetRequiredService<MusicBroadcaster>(),
    NullLogger<NeteaseListeningSync>.Instance, clock);
var song = new MusicParty.MusicApi.PlayableMusic(a.Songs.Single()) { ServiceName = api.ServiceName, Length = 200000 };
var broadcaster = room.Services.GetRequiredService<MusicBroadcaster>();
void SetActive(bool active) => typeof(MusicBroadcaster).GetProperty("NowPlaying")!.SetValue(broadcaster,
    active ? (song, visitorA) : null);
SetActive(true);
void Sample(double position, int elapsed)
{
    clock.Advance(TimeSpan.FromSeconds(elapsed));
    sync.Report("a", visitorA, song, position);
    sync.Report("tab", visitorA, song, position);
    sync.Report("b", anotherId, song, position);
    sync.Report("local", visitorA, song with { ServiceName = "Local" }, position);
}
Sample(20, 0); Sample(24, 4);
await sync.FlushAsync(default);
Check(plays.IsEmpty && !await users.SetListeningSyncAsync(publicId, "1001", true), "Default off and no public-profile reporting");
Check(!await users.SetListeningSyncAsync(visitorA, "2002", true) &&
    await Controller(visitorA).SetListeningPreference(new("1001", true)) is OkObjectResult, "Opt-in requires own verified account");
Sample(25, 1); Sample(29, 4);
await sync.FlushAsync(default);
await sync.FlushAsync(default);
Check(api.Starts.Count == 1 && plays.IsEmpty, "One start per account after measured playback, no premature end");
Sample(90, 1); Sample(92, 2);
sync.End("a"); sync.End("tab");
Sample(100, 8); Sample(103, 3);
SetActive(false);
await sync.FlushAsync(default);
await sync.FlushAsync(default);
Check(plays.Single() == ("visitor-a", "1001", "111", 9), "Only audible intervals count once across tabs, seeks, silence and local playback");
Check(api.Reasons.Single() == "ui", "Short listen reports early exit");
song = song with { PlaybackId = "revoked" };
SetActive(true);
Sample(104, 1); Sample(108, 4);
await sync.FlushAsync(default);
SetActive(false);
await users.SetListeningSyncAsync(visitorA, "1001", false);
await users.SetListeningSyncAsync(visitorA, "1001", true);
await sync.FlushAsync(default);
Check(plays.Count == 1, "Re-enabling discards revoked pending listens");
await users.SetListeningSyncAsync(anotherId, "2002", true);
song = song with { PlaybackId = "repeat", Length = 4000 };
SetActive(true);
Sample(109, 1); Sample(112, 3);
Check(await users.SaveNeteaseLoginAsync(visitorA, "visitor-b", "2002", null, long.MaxValue), "New QR generation replaces the previous account");
await sync.FlushAsync(default);
SetActive(false);
await sync.FlushAsync(default);
await sync.FlushAsync(default);
Check(plays.Count == 2 && plays.Last().User == "visitor-b", "Account replacement cancels pending listen and upstream failure is not retried");
async Task ReportAs(string visitor, int id, Func<bool>? consent = null) =>
    await api.ReportPlaybackAsync(visitor, visitor == "visitor-a" ? "1001" : "2002", id.ToString(), "111", 42, true, consent ?? (() => true), default);
foreach (var id in new[] { 1101, 1102, 1103, 1105, 1106, 1107, 1108, 1111 })
    await ReportAs("visitor-b", id);
var beforePermission = permissionQueries.Count;
await ReportAs("visitor-a", 1101, () => permissionQueries.Count == beforePermission);
Check(plays.Count == 2 && permissionQueries.Count == 14 && api.Reasons.Last() == "playend", "Natural finish, no unlicensed, unknown, mismatched, unavailable, trial or revoked plays");
await ReportAs("visitor-a", 1101);
await ReportAs("visitor-a", 1102);
await ReportAs("visitor-b", 1104);
Check(plays.Skip(2).Select(p => p.Song).SequenceEqual(new[] { "1101", "1102", "1104" }),
    "Only entitled listener reports subscription and purchase songs; free song allowed for both");
song = song with { Id = "1110", PlaybackId = "failed-permission" };
SetActive(true);
Sample(0, 1); Sample(3, 3);
await sync.FlushAsync(default);
SetActive(false);
await sync.FlushAsync(default);
Check(plays.Count == 5 && permissionQueries.Count == 18 && api.Starts.Count == 3, "Permission outage drops play without retry or owner fallback");
await room.StopAsync();
await upstream.StopAsync();
Directory.Delete(directory, true);
Console.WriteLine("All daily recommendation and session checks passed with synthetic fixtures.");

HttpClient Browser() => new(new HttpClientHandler { AllowAutoRedirect = false }) { BaseAddress = new Uri(roomUrl) };

async Task<string> Login(HttpClient browser, string credential)
{
    qrCredentials.Enqueue(credential);
    using var started = await browser.PostAsync("/api/neteasecloudmusic/qr", null);
    started.EnsureSuccessStatusCode();
    var result = await browser.GetFromJsonAsync<JsonElement>("/api/neteasecloudmusic/qr");
    return result.GetProperty("state").GetString()!;
}

bool HubOwner(string id)
{
    using var hub = new MusicHub(new[] { api }, null!, users, NullLogger<MusicHub>.Instance, null!, null!)
        { Context = new CheckHubContext(id) };
    return hub.GetRoomPermissions();
}

static async Task<string> Profile(HttpClient browser) =>
    (await browser.GetFromJsonAsync<JsonElement>("/api/profile")).GetProperty("id").GetString()!;

static string CookieLabel(JsonElement body) => body.GetProperty("cookie").GetString()!.Replace("MUSIC_U=", "", StringComparison.Ordinal);

static void Check(bool condition, string message) { if (!condition) throw new Exception(message); Console.WriteLine("PASS " + message); }

sealed class RecordingApi(string url) : NeteaseCloudMusicApi(url, "", "room-owner", "")
{
    public readonly ConcurrentQueue<(string User, string Song, string Album, int Seconds)> Plays = new();
    public readonly ConcurrentQueue<string> Starts = new(), Reasons = new();

    protected override Task SubmitPlaybackAsync(string cookie, string action, System.Text.Json.Nodes.JsonObject data, CancellationToken token)
    {
        var user = cookie.Replace("MUSIC_U=", "");
        if (user is not ("visitor-a" or "visitor-b") || data["content"]!.ToString() != "id=111") throw new InvalidOperationException();
        if (action == "startplay" && data["time"] == null) Starts.Enqueue(user);
        else if (action == "play" && data["source"]!.ToString() == "album")
        {
            Reasons.Enqueue(data["end"]!.ToString());
            Plays.Enqueue((user, data["id"]!.ToString(), data["sourceId"]!.ToString(), data["time"]!.GetValue<int>()));
            if (Plays.Count == 2) throw new HttpRequestException("Lost acknowledgement");
        }
        return Task.CompletedTask;
    }
}

sealed class CheckClock : TimeProvider
{
    private long _offset;
    public void Advance(TimeSpan time) => Interlocked.Add(ref _offset, time.Ticks);
    public override DateTimeOffset GetUtcNow() => DateTimeOffset.UtcNow.AddTicks(Interlocked.Read(ref _offset));
}

sealed class CheckHubContext(string id) : HubCallerContext
{
    public override string ConnectionId => "session-check";
    public override string? UserIdentifier => id;
    public override ClaimsPrincipal User { get; } = new(new ClaimsIdentity(new[] { new Claim(ClaimTypes.Name, id) }, "test"));
    public override IDictionary<object, object?> Items { get; } = new Dictionary<object, object?>();
    public override IFeatureCollection Features { get; } = new FeatureCollection();
    public override CancellationToken ConnectionAborted => CancellationToken.None;
    public override void Abort() { }
}

