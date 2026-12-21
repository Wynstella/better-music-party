using System.Net;
using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Mvc.ApplicationParts;
using Microsoft.AspNetCore.Mvc.Controllers;
using MusicParty;
using MusicParty.Controllers;
using MusicParty.Hub;
using MusicParty.MusicApi;
using MusicParty.MusicApi.NeteaseCloudMusic;

if (args.Length != 2 || !Path.IsPathFullyQualified(args[0])
    || !Uri.TryCreate(args[1], UriKind.Absolute, out var publicOrigin)
    || publicOrigin.Scheme != "http" || publicOrigin.Host != IPAddress.Loopback.ToString()
    || publicOrigin.AbsolutePath != "/" || publicOrigin.Query.Length != 0
    || publicOrigin.Fragment.Length != 0 || publicOrigin.UserInfo.Length != 0)
    throw new ArgumentException("Pass an isolated data directory and the HTTP loopback gateway origin.");

const string owner = "fixture-owner";
const string listener = "fixture-listener";
const string ownerAccount = "fixture-owner-account";
const string cookieScheme = "Cookies";

// Do not load the production startup, service credentials, or saved room state.
var builder = WebApplication.CreateBuilder(new WebApplicationOptions
{
    ContentRootPath = args[0],
    EnvironmentName = Environments.Production
});
builder.Configuration.Sources.Clear();
builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
{
    ["DataPath"] = args[0],
    ["RoomOwnerNeteaseUserId"] = ownerAccount
});
builder.WebHost.ConfigureKestrel(options => options.Listen(IPAddress.Loopback, 0));
builder.Logging.ClearProviders();
builder.Logging.AddSimpleConsole();
builder.Logging.SetMinimumLevel(LogLevel.Warning);
builder.Services.AddHttpContextAccessor();
builder.Services.AddAuthentication(cookieScheme).AddCookie(cookieScheme, options =>
{
    options.Cookie.Name = "musicparty-room-integration";
    options.Cookie.SecurePolicy = CookieSecurePolicy.None;
});
builder.Services.AddSingleton<IDataProtectionProvider>(new EphemeralDataProtectionProvider());
builder.Services.AddAuthorization();
builder.Services.AddSignalR();
builder.Services.AddControllers().AddApplicationPart(typeof(LocalTracksController).Assembly)
    .ConfigureApplicationPartManager(manager => manager.FeatureProviders.Add(new LocalTrackControllerFeature()));
builder.Services.AddSingleton<IMusicApi>(new FixtureProvider(publicOrigin));
builder.Services.AddSingleton(services =>
{
    var fixtureUrl=new Uri(services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single());
    var netease = new NeteaseCloudMusicApi(new Uri(fixtureUrl, "/fixture/catalog").AbsoluteUri,
        "", "fixture_catalog=1", "");
    netease.Login();
    return new LocalTracks(args[0], netease, services.GetRequiredService<ILogger<LocalTracks>>());
});
builder.Services.AddSingleton<UserManager>();
builder.Services.AddHostedService<UserManager>(services => services.GetRequiredService<UserManager>());
builder.Services.AddSingleton<RoomTimeline>();
builder.Services.AddSingleton(_=>new LibraryIndex(Path.Combine(args[0],"music"),args[0]));
builder.Services.AddSingleton(_=>new DownloadLibrary(args[0]));
builder.Services.AddSingleton(_=>new ListeningReports(args[0]));
builder.Services.AddSingleton<ListeningTotals>();
builder.Services.AddSingleton<MusicBroadcaster>();

await using var app = builder.Build();
app.UseAuthentication();
app.Use(async (context, next) =>
{
    var users = context.RequestServices.GetRequiredService<UserManager>();
    using var session = context.User.Identity?.Name is { } id ? users.UseSession(id) : null;
    await next(context);
});
app.UseAuthorization();

app.MapPost("/fixture/session/{id}", async (string id, HttpContext context) =>
{
    if (id is not (owner or listener)) return Results.NotFound();
    var identity = new ClaimsIdentity([new Claim(ClaimTypes.Name, id)], cookieScheme);
    await context.SignInAsync(cookieScheme, new ClaimsPrincipal(identity));
    return Results.NoContent();
});

app.MapHub<MusicHub>("/music");
app.MapControllers();
var catalog = app.MapGroup("/fixture/catalog");
catalog.MapGet("/user/account", () => Results.Ok(new { profile = new { userId = 1 } }));
catalog.MapGet("/cloudsearch", (string keywords) =>
{
    object[] songs = keywords.StartsWith("Local catalog tone ", StringComparison.Ordinal)
        ? [new { id = 97, name = "Local catalog tone", dt = FixtureProvider.DurationMilliseconds - 1000,
            ar = new[] { new { id = 1, name = "Room fixture vocalist" } }, al = new { id = 3, name = "Other album" } },
            new { id = 99, name = "Local catalog tone", dt = FixtureProvider.DurationMilliseconds - 2933,
                ar = new[] { new { id = 1, name = "Room fixture vocalistOfficial" } }, al = new { id = 2, name = "Catalog album" } }]
        : [new { id = 98, name = "Unmatched local tone", dt = FixtureProvider.DurationMilliseconds - 2933,
            ar = new[] { new { id = 1, name = "Room fixture vocalist" } }, al = new { id = 3, name = "Wrong version" } }];
    return Results.Ok(new { code = 200, result = new { songs, songCount = songs.Length } });
});
catalog.MapGet("/lyric/new", (string id) => id switch
{
    "99" => Results.Ok(new { lrc = new { lyric = "[00:00.00]Catalog lyric" },
        yrc = new { lyric = "[0,1000](0,1000,0)Catalog lyric" }, tlyric = new { lyric = "[00:00.00]测试歌词" } }),
    "97" or "98" => Results.Ok(new { lrc = new { lyric = "[00:00.00]Lyrics for a different version" } }),
    _ => Results.NotFound()
});
var api = app.MapGroup("/api").RequireAuthorization();
api.MapGet("/profile", (HttpContext context, UserManager users) =>
{
    var user = users.FindUserById(context.User.Identity!.Name!)!;
    return Results.Ok(new { user.Id, user.Name });
});
api.MapGet("/musicservices", () => new[] { FixtureProvider.Name });
api.MapGet("/bindinfo", () => Array.Empty<object>());
var fixtureApi = api.MapGroup("/NeteaseCloudMusic");
fixtureApi.MapGet("/visitor", () => new { authenticated = false });
fixtureApi.MapGet("/like/{id}", () => new { liked = false });
fixtureApi.MapGet("/downloads", () => new { ids = Array.Empty<string>(), tracks = Array.Empty<object>() });
fixtureApi.MapGet("/search", async (string keyword, IMusicApi provider) =>
{
    var songs = (await provider.SearchMusicByNameAsync(keyword)).Select(music => new
    {
        music.Id, music.Name, music.Artists, music.Album, duration = FixtureProvider.DurationMilliseconds
    });
    return new { songs, hasMore = false };
});

var wav = FixtureProvider.MakeWav();
app.MapGet("/fixture/audio/{playbackId}.wav", (string playbackId) =>
    Guid.TryParseExact(playbackId, "N", out _)
        ? Results.File(wav, "audio/wav", enableRangeProcessing: true)
        : Results.NotFound());

await app.StartAsync();
var userManager = app.Services.GetRequiredService<UserManager>();
using var ownerSession = userManager.UseSession(owner);
using var listenerSession = userManager.UseSession(listener);
if (!await userManager.SaveNeteaseLoginAsync(owner, "fixture-only", ownerAccount, owner, generation: 1))
    throw new InvalidOperationException("Could not initialize the fixture owner.");
var address = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
Console.WriteLine($"ROOM_INTEGRATION_READY {address}");
await app.WaitForShutdownAsync();

sealed class LocalTrackControllerFeature : IApplicationFeatureProvider<ControllerFeature>
{
    public void PopulateFeature(IEnumerable<ApplicationPart> parts, ControllerFeature feature)
    {
        for (var i = feature.Controllers.Count - 1; i >= 0; i--)
            if (feature.Controllers[i].AsType() != typeof(LocalTracksController) && feature.Controllers[i].AsType()!=typeof(StudioController))
                feature.Controllers.RemoveAt(i);
    }
}

sealed class FixtureProvider(Uri publicOrigin) : IMusicApi
{
    public const string Name = "NeteaseCloudMusic";
    public const int DurationMilliseconds = 12000;
    private static readonly Music Song = new("42", "Room integration tone", ["Fixture artist"]);
    public string ServiceName => Name;

    public Task<bool> TrySetCredentialAsync(string credential) => throw new NotSupportedException();

    public Task<Music> GetMusicByIdAsync(string id, CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        return id == Song.Id ? Task.FromResult(Song) : throw new KeyNotFoundException(id);
    }

    public Task<IEnumerable<Music>> SearchMusicByNameAsync(string name) =>
        Task.FromResult<IEnumerable<Music>>(Song.Name.Contains(name, StringComparison.OrdinalIgnoreCase) ? [Song] : []);

    public Task<PlayableMusic> GetPlayableMusicAsync(Music music, CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (music.Id != Song.Id) throw new KeyNotFoundException(music.Id);
        var playback = new PlayableMusic(music) { Length = DurationMilliseconds, ServiceName = Name };
        return Task.FromResult(playback with { Url = new Uri(publicOrigin, $"/fixture/audio/{playback.PlaybackId}.wav").AbsoluteUri });
    }

    public Task<IEnumerable<MusicServiceUser>> SearchUserAsync(string keyword) => throw new NotSupportedException();
    public Task<IEnumerable<PlayList>> GetUserPlayListAsync(string userIdentifier) => throw new NotSupportedException();
    public Task<IEnumerable<Music>> GetMusicsByPlaylistAsync(string id, int offset = 0) => throw new NotSupportedException();

    public static byte[] MakeWav()
    {
        const int sampleRate = 8000;
        const int samples = sampleRate * DurationMilliseconds / 1000;
        const int dataLength = samples * sizeof(short);
        using var stream = new MemoryStream(44 + dataLength);
        using var writer = new BinaryWriter(stream);
        writer.Write("RIFF"u8);
        writer.Write(36 + dataLength);
        writer.Write("WAVEfmt "u8);
        writer.Write(16);
        writer.Write((short)1); // PCM
        writer.Write((short)1); // Mono
        writer.Write(sampleRate);
        writer.Write(sampleRate * sizeof(short));
        writer.Write((short)sizeof(short));
        writer.Write((short)16);
        writer.Write("data"u8);
        writer.Write(dataLength);
        for (var sample = 0; sample < samples; sample++)
            writer.Write((short)(400 * Math.Sin(2 * Math.PI * 440 * sample / sampleRate)));
        return stream.ToArray();
    }
}
