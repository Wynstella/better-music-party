using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using MusicParty;
using MusicParty.Controllers;
using MusicParty.MusicApi.NeteaseCloudMusic;

var builder = WebApplication.CreateSlimBuilder();
builder.Logging.ClearProviders();
builder.WebHost.UseUrls("http://127.0.0.1:0");
await using var upstream = builder.Build();
var received = new List<string>();
upstream.MapGet("/user/account", () => Results.Json(new { code = 200, profile = new { userId = 9009 } }));
upstream.MapPost("/user/account", async (HttpContext context) =>
{
    using var body = await JsonDocument.ParseAsync(context.Request.Body);
    Check(!context.Request.Headers.ContainsKey("Cookie"), "Visitor account request has no room-owner Cookie header");
    var cookie = body.RootElement.GetProperty("cookie").GetString();
    return cookie == "expired" ? Results.Json(new { code = 301 }) : Results.Json(new { code = 200, profile = new { userId = cookie == "visitor-a" ? 1001 : 2002 } });
});
upstream.MapPost("/recommend/songs", async (HttpContext context) =>
{
    using var body = await JsonDocument.ParseAsync(context.Request.Body);
    var cookie = body.RootElement.GetProperty("cookie").GetString()!;
    Check(!context.Request.Headers.ContainsKey("Cookie"), "Daily request has no room-owner Cookie header");
    Check(body.RootElement.GetProperty("timestamp").GetInt64() > 0, "Upstream cache bypassed with timestamp");
    received.Add(cookie);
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
    return body.RootElement.GetProperty("cookie").GetString() == "visitor-a"
        ? Results.Json(new { code = 200, data = new { dates = new[] { "2026-11-10", "2026-11-11" } } }) : Results.StatusCode(403);
});
upstream.MapPost("/history/recommend/songs/detail", async (HttpContext context) => {
    using var body = await JsonDocument.ParseAsync(context.Request.Body);
    Check(body.RootElement.GetProperty("date").GetString() == "2026-11-11" && body.RootElement.GetProperty("cookie").GetString() == "visitor-a", "Selected date and visitor reach history endpoint");
    return Results.Json(new { code = 200, data = new { songs = new[] { new { id = 3003, name = "History song" } } } });
});
await upstream.StartAsync();
var url = upstream.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
var api = new NeteaseCloudMusicApi(url, "", "room-owner", "");
api.Login();
var directory = Path.Combine(Path.GetTempPath(), "musicparty-daily-checks-" + Guid.NewGuid().ToString("N"));
var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
    { ["DataPath"] = directory, ["RoomOwnerNeteaseUserId"] = "1234" }).Build();
var accessor = new HttpContextAccessor();
var users = new UserManager(accessor, DataProtectionProvider.Create(new DirectoryInfo(directory)), NullLogger<UserManager>.Instance, config);
ApiController Controller(string user, string? cookie = null)
{
    users.RestoreUser(user);
    if (cookie is not null) users.SetMusicApiCredential(user, "NeteaseCloudMusic", cookie);
    var context = new DefaultHttpContext { User = new ClaimsPrincipal(new ClaimsIdentity(new[] { new Claim(ClaimTypes.Name, user) }, "test")) };
    accessor.HttpContext = context;
    return new ApiController(new[] { api }, users, NullLogger<ApiController>.Instance, null!, null!, null!, config) { ControllerContext = new ControllerContext { HttpContext = context } };
}
var publicOnly = Controller("public-only");
users.BindMusicApiService("public-only", "NeteaseCloudMusic", "9009");
Check(await publicOnly.NeteaseDailyRecommendations(default) is ConflictObjectResult, "Public account binding cannot read personalized daily songs");
Check(await publicOnly.DownloadNeteaseSongs(new DownloadLibrary(directory), new[] { "1001" }, default) is ForbidResult,
    "A visitor bound to a different NetEase account cannot use the owner download route");
var a = (NeteaseCloudMusicApi.DailyRecommendations)((OkObjectResult)await Controller("a", "visitor-a").NeteaseDailyRecommendations(default)).Value!;
var b = (NeteaseCloudMusicApi.DailyRecommendations)((OkObjectResult)await Controller("b", "visitor-b").NeteaseDailyRecommendations(default)).Value!;
Check(a.Songs.Single().Id == "1001" && b.Songs.Single().Id == "2002", "Different visitors receive their own recommendations");
Check(a.Songs.Single().ArtistRefs.Single().Id == "11" && a.Songs.Single().AlbumId == "111", "Modern songs preserve artist and album indices");
Check(b.Songs.Single().ArtistRefs.Single().Id == "22" && b.Songs.Single().AlbumId == "222", "Legacy songs preserve artist and album indices");
Check(a.Date == DateTime.UtcNow.AddHours(8).ToString("yyyy-MM-dd"), "Date follows NetEase China timezone");
await Controller("a").NeteaseDailyRecommendations(default);
Check(received.Count(c => c == "visitor-a") == 2 && !received.Contains("room-owner"), "Refresh refetches without falling back to room-owner credentials");
Check(await Controller("expired", "expired").NeteaseDailyRecommendations(default) is ConflictObjectResult, "Expired login requests reauthentication");
Check(await Controller("bad", "unavailable").NeteaseDailyRecommendations(default) is ObjectResult { StatusCode: 502 }, "Upstream failure produces a retryable error");
Check(await Controller("shape", "malformed").NeteaseDailyRecommendations(default) is ObjectResult { StatusCode: 502 }, "Malformed responses do not masquerade as an empty list");
var empty = (NeteaseCloudMusicApi.DailyRecommendations)((OkObjectResult)await Controller("none", "empty").NeteaseDailyRecommendations(default)).Value!;
Check(empty.Songs.Length == 0, "Empty daily songs remain a valid empty result");
Check(await publicOnly.HistoryDates(default) is ConflictObjectResult, "History requires visitor login");
Check(await Controller("b").HistoryDates(default) is ObjectResult { StatusCode: 403 }, "History permission denial is distinct");
var dates = (string[])((OkObjectResult)await Controller("a").HistoryDates(default)).Value!;
Check(dates.SequenceEqual(new[] { "2026-11-11", "2026-11-10" }), "Only returned history dates appear newest first");
var previous = (NeteaseCloudMusicApi.DailyRecommendations)((OkObjectResult)await Controller("a").HistorySongs(dates[0], default)).Value!;
Check(previous.Songs.Single().Id == "3003", "Historical songs retain orderable IDs");
await upstream.StopAsync();
Console.WriteLine("All daily recommendation checks passed. Only synthetic accounts and songs were used.");
static void Check(bool condition, string message) { if (!condition) throw new Exception(message); Console.WriteLine("PASS " + message); }

