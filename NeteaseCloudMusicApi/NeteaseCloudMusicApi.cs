using System.ComponentModel.DataAnnotations;
using System.Text.Json;
using System.Text.Json.Nodes;
using QRCoder;
using System;
using System.Net;
using System.Collections.Concurrent;
using System.Net.Http.Json;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace MusicParty.MusicApi.NeteaseCloudMusic;

public partial class NeteaseCloudMusicApi : IMusicApi
{
    private const string PrivateRadarPlaylistId = "3136952023";
    private readonly HttpClient _http = new HttpClient(new HttpClientHandler() { UseCookies = false });
    private readonly HttpClient _visitorHttp = new(new HttpClientHandler() { UseCookies = false });
    private readonly ConcurrentDictionary<string, SemaphoreSlim> _visitorGates = new();
    private readonly ConcurrentDictionary<string, (DateTime At, HashSet<string> Ids)> _visitorLikes = new();
    private readonly string _url;
    private readonly string _phoneNo;
    private readonly string _cookie;

    private readonly string _password;
    private static readonly TimeSpan VisitorQrLifetime = TimeSpan.FromMinutes(10);
    private readonly ConcurrentDictionary<string, VisitorQrSession> _visitorQrKeys = new();
    private long _visitorQrGeneration;
    private long _lastQrSweep;

    public NeteaseCloudMusicApi(string url, string phoneNo, string cookie, string password)
    {
        _url = url;
        _phoneNo = phoneNo;
        _cookie = cookie;
        _password = password;
    }

    public string ServiceName => "NeteaseCloudMusic";

    public void Login()
    {
        Console.WriteLine("You are going to login your Netease Cloud Music Account...");

        if (!string.IsNullOrEmpty(_cookie))
        {
            if (!CheckCookieAsync(_cookie).Result)
                throw new LoginException("Login failed, check your cookie.");
            _http.DefaultRequestHeaders.Add("Cookie", _cookie);
        }
        else
        {
            try
            {
                if (string.IsNullOrEmpty(_phoneNo) || string.IsNullOrEmpty(_password))
                {
                    throw new LoginException(
                        "The phone number or password of your Netease Cloud Music Account is null, please set it in appsettings.json");
                }
                var cookie = PhoneNumberLogin(_phoneNo, _password);
                _http.DefaultRequestHeaders.Add("Cookie", cookie);
            }
            catch (Exception ex)
            {
                throw new LoginException("Login failed.", ex);
            }
        }

        Console.WriteLine("Login success!");
    }

    public string GetOwnerNeteaseUserId()
    {
        var json = _http.GetStringAsync(_url + $"/user/account?cookie={GetCookieEncoded()}&timestamp={GetTimestamp()}").GetAwaiter().GetResult();
        return JsonNode.Parse(json)?["profile"]?["userId"]?.ToString()
            ?? throw new LoginException("无法读取启动器网易云账号 ID。");
    }

    public async Task<string> DownloadAuthorizedSongAsync(string id, string directory, CancellationToken cancellationToken, Music? metadata = null)
    {
        if (id.Length > 20 || !id.All(c => c >= '0' && c <= '9') || !long.TryParse(id, out var numericId) || numericId <= 0)
            throw new ArgumentException("Invalid song ID.", nameof(id));
        var music = metadata ?? await GetMusicByIdAsync(id);
        var responseText = await _http.GetStringAsync(_url + $"/song/download/url/v1?id={id}&level=lossless&cookie={GetCookieEncoded()}&timestamp={GetTimestamp()}", cancellationToken);
        var data = JsonNode.Parse(responseText)?["data"];
        var url = data?["url"]?.GetValue<string>();
        var type = data?["type"]?.GetValue<string>()?.ToLowerInvariant();
        if(type!="flac" || string.IsNullOrEmpty(url) || data?["level"]?.ToString()!="lossless") throw new Denied();
        var extension = type switch { "flac" => ".flac", "mp3" => ".mp3", "m4a" => ".m4a", "ogg" => ".ogg", "wav" => ".wav", "ncm" => ".ncm", _ => "" };
        if (string.IsNullOrWhiteSpace(url) || extension.Length == 0)
            throw new InvalidOperationException("The owner's account cannot download this song in the requested quality.");

        // The signed audio URL is fetched without forwarding the account cookie to its CDN host.
        using var audioClient = new HttpClient { Timeout = TimeSpan.FromMinutes(3) };
        using var response = await audioClient.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
        response.EnsureSuccessStatusCode();
        Directory.CreateDirectory(directory);
        var title = SafeFileNamePart(music.Name);
        var artists = SafeFileNamePart(string.Join(" & ", music.Artists));
        var baseName = string.IsNullOrWhiteSpace(artists) ? title : $"{artists} - {title}";
        if (string.IsNullOrWhiteSpace(baseName)) baseName = id;
        var path = Path.Combine(directory, baseName + extension);
        if (File.Exists(path)) path = Path.Combine(directory, $"{baseName} ({id}){extension}");
        await using var source = await response.Content.ReadAsStreamAsync(cancellationToken);
        await using var destination = File.Create(path);
        await source.CopyToAsync(destination, cancellationToken);
        if (destination.Length < 1024 || (data?["size"]?.GetValue<long>() is long expected && expected>0 && destination.Length!=expected)) throw new InvalidOperationException("Downloaded audio is empty or incomplete.");
        return path;
    }

    private static string SafeFileNamePart(string value)
    {
        var invalid = Path.GetInvalidFileNameChars().ToHashSet();
        return new string(value.Select(c => invalid.Contains(c) || char.IsControl(c) ? '_' : c).ToArray()).Trim().TrimEnd('.');
    }

    private string GetCookieEncoded()
    {
        // Standalone public metadata lookup has no account session.
        if (!_http.DefaultRequestHeaders.TryGetValues("Cookie", out var cookies)) return "";
        var cookie = cookies.First();
        return WebUtility.UrlEncode(cookie);
    }

    private async Task<bool> CheckCookieAsync(string cookie)
    {
        var http = new HttpClient();
        http.DefaultRequestHeaders.Add("Cookie", cookie);
        var resp = await http.GetStringAsync($"{_url}/user/account?realIP=183.232.239.22&timestamp={GetTimestamp()}");
        var j = JsonNode.Parse(resp)!;
        return j["profile"].Deserialize<object>() is not null;
    }

    private string PhoneNumberLogin(string phoneNo,string password)
    {
        var rst = _http.GetStringAsync(_url + $"/login/cellphone?realIP=183.232.239.22&phone={phoneNo}&password={password}").Result;
        var cookie = JsonNode.Parse(rst)!["cookie"]!.GetValue<string>();
        return cookie;
    }
    private IEnumerable<string> QRCodeLogin(string url)
    {
        var keyJson = _http.GetStringAsync(url + $"/login/qr/key?realIP=183.232.239.22&timestamp={GetTimestamp()}").Result;
        var key = JsonNode.Parse(keyJson)!["data"]!["unikey"]!.GetValue<string>();
        var escapedKey = Uri.EscapeDataString(key);
        var qr = _http.GetStringAsync(url + $"/login/qr/create?realIP=183.232.239.22&key={escapedKey}&timestamp={GetTimestamp()}").Result;
        var qrUrl = JsonNode.Parse(qr)?["data"]?["qrurl"]?.GetValue<string>();
        if (string.IsNullOrWhiteSpace(qrUrl)) throw new LoginException("NetEase did not return a QR login URL.");
        Console.WriteLine("Scan your QR code:");
        PrintQRCode(qrUrl);
        while (true)
        {
            Task.Delay(3000).Wait();
            using var req = _http.GetAsync(url + $"/login/qr/check?realIP=183.232.239.22&key={escapedKey}&timestamp={GetTimestamp()}").Result;
            var code = JsonNode.Parse(req.Content.ReadAsStringAsync().Result)!["code"]!.GetValue<int>();
            if (code == 800)
                throw new Exception("Timeout.");
            if (code == 803)
                return req.Headers.GetValues("Set-Cookie").ToArray();
        }
    }

    private static void PrintQRCode(string qrUrl)
    {
        using var generator = new QRCodeGenerator();
        using var qrCode = new AsciiQRCode(generator.CreateQrCode(qrUrl, QRCodeGenerator.ECCLevel.L));
        try
        {
            foreach (var row in qrCode.GetGraphic(1, "A", "B", drawQuietZones: true).Split('\n'))
            {
                foreach (var module in row.TrimEnd('\r'))
                {
                    Console.BackgroundColor = module == 'A' ? ConsoleColor.Black : ConsoleColor.White;
                    Console.Write("  ");
                }
                Console.WriteLine();
            }
        }
        finally { Console.ResetColor(); }
    }

    private string GetTimestamp() => DateTimeOffset.Now.ToUnixTimeSeconds().ToString();

    public Task<PlayableMusic> GetPlayableMusicAsync(Music music, CancellationToken cancellationToken = default) =>
        GetPlayableMusicAsync(music, "lossless", cancellationToken);

    public async Task<PlayableMusic> GetPlayableMusicAsync(Music music, string quality,
        CancellationToken cancellationToken = default)
    {
        var normalizedQuality = NormalizeQuality(quality);
        var bitrate = normalizedQuality switch
        {
            "standard" => 128000,
            "higher" => 192000,
            "exhigh" => 320000,
            _ => 999000
        };
        var requests = new[]
        {
            $"{_url}/song/url/v1?level={normalizedQuality}&id={Uri.EscapeDataString(music.Id)}&cookie={GetCookieEncoded()}",
            $"{_url}/song/url?br={bitrate}&realIP=183.232.239.22&id={Uri.EscapeDataString(music.Id)}&cookie={GetCookieEncoded()}"
        };
        JsonNode? songData = null;
        string? lastResponse = null;
        foreach (var request in requests)
        {
            try
            {
                var response = await _http.GetStringAsync(request, cancellationToken);
                lastResponse = response;
                var parsed = JsonNode.Parse(response);
                var candidate = parsed?["data"]?.AsArray().FirstOrDefault();
                if (parsed?["code"]?.GetValue<int>() == 200 && candidate?["url"]?.GetValue<string>() is { Length: > 0 })
                {
                    songData = candidate;
                    break;
                }
            }
            catch (Exception ex) when (!cancellationToken.IsCancellationRequested)
            {
                lastResponse = ex.Message;
            }
        }
        if (songData is null)
            throw new Exception($"Unable to get playable music, message: {lastResponse}");
        var url = songData["url"]!.GetValue<string>();
        var length = songData["time"]?.GetValue<long>() ?? 0;
        var lyrics = await GetLyricsAsync(music.Id, cancellationToken);
        return new PlayableMusic(music)
        {
            Url = url.StartsWith("http://") ? "https://" + url[7..] : url,
            Length = length,
            Lyrics = lyrics.Original,
            TranslatedLyrics = lyrics.Translated,
            WordLyrics = lyrics.WordByWord, RomanLyrics = lyrics.Roman,
            Quality = normalizedQuality
        };
    }

    public record SongLyrics(string Original, string Translated, string WordByWord, string Roman = "");

    public async Task<SongLyrics> GetLyricsAsync(string id, CancellationToken cancellationToken = default)
    {
        var lyrics = "";
        var translation = "";
        var roman = "";
        var wordLyrics = "";
        foreach (var endpoint in new[] { "lyric/new", "lyric" })
        {
            try
            {
                var json = await _http.GetStringAsync(
                    _url + $"/{endpoint}?id={Uri.EscapeDataString(id)}&cookie={GetCookieEncoded()}", cancellationToken);
                var data = JsonNode.Parse(json);
                roman = data?["romalrc"]?["lyric"]?.GetValue<string>() ?? roman;
                wordLyrics = data?["yrc"]?["lyric"]?.GetValue<string>() ?? wordLyrics;
                translation = data?["tlyric"]?["lyric"]?.GetValue<string>() ?? translation;
                lyrics = data?["lrc"]?["lyric"]?.GetValue<string>() ?? "";
                if (lyrics.Length > 0 || wordLyrics.Length > 0) break;
            }
            catch (HttpRequestException) { }
            catch (System.Text.Json.JsonException) { }
            catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested) { break; }
        }
        return new SongLyrics(lyrics, translation, wordLyrics, roman);
    }

    public static string NormalizeQuality(string? quality) => quality?.ToLowerInvariant() switch
    {
        "standard" => "standard",
        "higher" => "higher",
        "exhigh" => "exhigh",
        "hires" => "hires",
        _ => "lossless"
    };

    public async Task<string> StartVisitorQrLoginAsync(string userId, CancellationToken cancellationToken = default)
    {
        var keyJson = await _visitorHttp.GetStringAsync($"{_url}/login/qr/key?timestamp={GetTimestamp()}", cancellationToken);
        var key = JsonNode.Parse(keyJson)?["data"]?["unikey"]?.GetValue<string>();
        if (string.IsNullOrEmpty(key)) throw new Exception("Unable to create NetEase QR login.");

        var qrJson = await _visitorHttp.GetStringAsync($"{_url}/login/qr/create?key={Uri.EscapeDataString(key)}&qrimg=true&timestamp={GetTimestamp()}", cancellationToken);
        var image = JsonNode.Parse(qrJson)?["data"]?["qrimg"]?.GetValue<string>();
        if (string.IsNullOrEmpty(image)) throw new Exception("NetEase did not return a QR image.");

        var now = DateTime.UtcNow;
        var lastSweep = Interlocked.Read(ref _lastQrSweep);
        if (now.Ticks - lastSweep >= TimeSpan.TicksPerMinute && Interlocked.CompareExchange(ref _lastQrSweep, now.Ticks, lastSweep) == lastSweep)
            foreach (var entry in _visitorQrKeys)
                if (now - entry.Value.Created >= VisitorQrLifetime) _visitorQrKeys.TryRemove(entry);

        var session = new VisitorQrSession(key, now, Interlocked.Increment(ref _visitorQrGeneration));
        _visitorQrKeys.AddOrUpdate(userId, session, (_, current) => current.Generation < session.Generation ? session : current);
        return image;
    }

    public async Task<VisitorQrLoginStatus> PollVisitorQrLoginAsync(string userId, CancellationToken cancellationToken = default)
    {
        if (!_visitorQrKeys.TryGetValue(userId, out var session))
            return new VisitorQrLoginStatus("expired");
        var entry = new KeyValuePair<string, VisitorQrSession>(userId, session);
        if (DateTime.UtcNow - session.Created >= VisitorQrLifetime)
            return Complete("expired");

        var json = await _visitorHttp.GetStringAsync($"{_url}/login/qr/check?key={Uri.EscapeDataString(session.Key)}&timestamp={GetTimestamp()}", cancellationToken);
        var result = JsonNode.Parse(json)!;
        var code = result["code"]?.GetValue<int>() ?? 0;
        if (code == 800) return Complete("expired");
        if (code != 803) return new VisitorQrLoginStatus(code == 802 ? "scanned" : "waiting");

        var cookie = NormalizeCookie(result["cookie"]?.GetValue<string>());
        if (string.IsNullOrWhiteSpace(cookie)) return Complete("failed");

        try
        {
            var account = await VisitorRequest("user/account", new { cookie, timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() }, cancellationToken);
            var profile = account["profile"];
            if (!long.TryParse(profile?["userId"]?.ToString(), NumberStyles.None, CultureInfo.InvariantCulture, out var uid) || uid <= 0)
                return Complete("failed");
            if (DateTime.UtcNow - session.Created >= VisitorQrLifetime) return Complete("expired");
            if (!_visitorQrKeys.TryRemove(entry)) return new VisitorQrLoginStatus("expired");
            var identifier = uid.ToString(CultureInfo.InvariantCulture);
            return new VisitorQrLoginStatus("authenticated", cookie, identifier, profile?["nickname"]?.GetValue<string>() ?? identifier, session.Generation);
        }
        catch (VisitorSessionExpiredException) { return Complete("failed"); }

        VisitorQrLoginStatus Complete(string state) => new(_visitorQrKeys.TryRemove(entry) ? state : "expired");
    }

    private static string? NormalizeCookie(string? rawCookie)
    {
        if (string.IsNullOrWhiteSpace(rawCookie)) return null;
        var ignoredAttributes = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "domain", "expires", "max-age", "path", "samesite", "secure", "httponly"
        };
        var values = rawCookie.Split(';', StringSplitOptions.RemoveEmptyEntries)
            .Select(part => part.Trim())
            .Where(part => part.Contains('=') && !ignoredAttributes.Contains(part[..part.IndexOf('=')].Trim()));
        return string.Join("; ", values);
    }

    public sealed class VisitorSessionExpiredException : Exception { }

    private async Task<JsonNode> VisitorRequest(string path, object body, CancellationToken cancellationToken = default)
    {
        // Visitor credentials go only in the request body, with no room-owner Cookie header.
        using var response = await _visitorHttp.PostAsJsonAsync($"{_url}/{path}", body, cancellationToken);
        if (path.StartsWith("history/recommend/") && response.StatusCode == HttpStatusCode.Forbidden) throw new HistoryAccessException();
        var root = JsonNode.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        var code = root?["code"]?.GetValue<int>() ?? 0;
        if (code is 301 or 302 || response.StatusCode is HttpStatusCode.Unauthorized)
            throw new VisitorSessionExpiredException();
        if (path.StartsWith("history/recommend/") && code == 403)
            throw new HistoryAccessException();
        if (!response.IsSuccessStatusCode || code != 200 || root is null)
            throw new InvalidOperationException("NetEase visitor request failed.");
        return root;
    }

    private async Task<string> VisitorAccount(string cookie, CancellationToken cancellationToken)
    {
        var root = await VisitorRequest($"user/account?nonce={Guid.NewGuid():N}", new { cookie, timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() }, cancellationToken);
        return root["profile"]?["userId"]?.ToString() ?? throw new VisitorSessionExpiredException();
    }

    // Use the listener's song-specific grant. The room's stream and the catalogue's
    // maximum bitrate say nothing about this listener's right to play the full song.
    private async Task<bool> CanReportPlayAsync(string cookie, string id, CancellationToken token)
    {
        var detail = await VisitorRequest($"song/detail?nonce={Guid.NewGuid():N}", new { cookie, ids = id }, token);
        if (detail["privileges"] is not JsonArray { Count: 1 } rows || rows[0] is not JsonObject grant ||
            grant["id"]?.ToString() != id || grant["st"]?.GetValue<int>() != 0 ||
            grant["pl"]?.GetValue<int>() is not > 0 || grant["code"]?.GetValue<int>() is not 0 ||
            grant["preSell"]?.GetValue<bool>() == true || grant["freeTrialInfo"] != null ||
            grant["freeTrialPrivilege"]?["userConsumable"]?.GetValue<bool>() == true ||
            grant["freeTimeTrialPrivilege"]?["userConsumable"]?.GetValue<bool>() == true)
            return false;

        return grant["fee"]?.GetValue<int>() switch
        {
            0 or 8 => grant["fl"]?.GetValue<int>() is > 0, // free streaming, possibly paid downloads
            1 or 4 => grant["payed"]?.GetValue<int>() == 1, // subscription or individual purchase
            _ => false
        };
    }

    public async Task<bool> ReportPlaybackAsync(string cookie, string account, string id, string album, int? seconds, bool completed,
        Func<bool> stillEnabled, CancellationToken token)
    {
        if (seconds is <= 0 || !stillEnabled()) return false;
        if (await VisitorAccount(cookie, token) != account) throw new VisitorSessionExpiredException();
        if (!stillEnabled() || !await CanReportPlayAsync(cookie, id, token) || !stillEnabled()) return false;
        var data = new JsonObject
        {
            ["id"] = long.Parse(id, CultureInfo.InvariantCulture), ["type"] = "song",
            ["content"] = "id=" + album, ["mainsite"] = "1", ["mainsiteWeb"] = "1"
        };
        if (seconds is int time)
        {
            data["time"] = time;
            data["end"] = completed ? "playend" : "ui";
            data["source"] = "album";
            data["sourceId"] = album;
            data["wifi"] = 0;
            data["download"] = 0;
        }
        await SubmitPlaybackAsync(cookie, seconds.HasValue ? "play" : "startplay", data, token);
        return true;
    }

    protected virtual Task SubmitPlaybackAsync(string cookie, string action, JsonObject data, CancellationToken token) =>
        PlaybackLog.SendAsync(cookie, action, data, token);

    public sealed class HistoryAccessException : Exception { }

    public async Task<string[]> HistoryDates(string cookie, CancellationToken cancellationToken)
    {
        await VisitorAccount(cookie, cancellationToken);
        var root = await VisitorRequest("history/recommend/songs", new { cookie, timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() }, cancellationToken);
        var dates = root["data"]?["dates"]?.AsArray() ?? throw new InvalidOperationException("History dates unavailable.");
        return dates.Select(x => x?.ToString() ?? "").Where(ValidHistoryDate).Distinct().OrderByDescending(d => d).ToArray();
    }

    public static bool ValidHistoryDate(string date) => DateOnly.TryParseExact(date, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out _);

    public async Task<DailyRecommendations> HistorySongs(string cookie, string date, CancellationToken cancellationToken)
    {
        await VisitorAccount(cookie, cancellationToken);
        var root = await VisitorRequest("history/recommend/songs/detail", new { cookie, date, timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() }, cancellationToken);
        var data = root["data"];
        var songs = (data?["songs"] ?? data?["dailySongs"] ?? data?["recommend"])?.AsArray() ?? throw new InvalidOperationException("History songs unavailable.");
        return new DailyRecommendations(date, songs.Where(song => song?["id"] is not null).Select(song => ReadSong(song!)).ToArray());
    }

    public record DailyRecommendations(string Date, SearchSong[] Songs);
    public record PrivateRadarRecommendations(string Name, SearchSong[] Songs);

    public async Task<DailyRecommendations> GetDailyRecommendationsForVisitorAsync(string cookie,
        CancellationToken cancellationToken = default)
    {
        await VisitorAccount(cookie, cancellationToken);
        var root = await VisitorRequest("recommend/songs",
            new { cookie, timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() }, cancellationToken);
        var songs = (root["data"]?["dailySongs"] ?? root["recommend"])?.AsArray()
            ?? throw new InvalidOperationException("Daily recommendations unavailable.");
        return new DailyRecommendations(DateTime.UtcNow.AddHours(8).ToString("yyyy-MM-dd"),
            songs.Where(song => song?["id"] is not null).Select(song => ReadSong(song!)).ToArray());
    }

    public async Task<PrivateRadarRecommendations> GetPrivateRadarForVisitorAsync(string cookie,
        CancellationToken cancellationToken = default)
    {
        await VisitorAccount(cookie, cancellationToken);
        var root = await VisitorRequest("playlist/detail",
            new { id = PrivateRadarPlaylistId, n = 1000, limit = 1000, cookie, timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() },
            cancellationToken);
        var playlist = root["playlist"] ?? throw new InvalidOperationException("Private radar unavailable.");
        var name = playlist["name"]?.GetValue<string>() ?? "私人雷达";
        var tracks = playlist["tracks"]?.AsArray()
            .Where(song => song?["id"] is not null)
            .Select(song => ReadSong(song!)).ToArray() ?? Array.Empty<SearchSong>();
        if (tracks.Length > 0)
            return new PrivateRadarRecommendations("私人雷达", tracks);

        var ids = playlist["trackIds"]?.AsArray()
            .Where(track => track?["id"] is not null)
            .Select(track => track!["id"]!.ToString())
            .Distinct().Take(1000).ToArray() ?? Array.Empty<string>();
        if (ids.Length == 0)
            return new PrivateRadarRecommendations(name, Array.Empty<SearchSong>());
        var details = await VisitorRequest("song/detail",
            new { cookie, ids = string.Join(",", ids), timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() },
            cancellationToken);
        var songs = details["songs"]?.AsArray()
            .Where(song => song?["id"] is not null)
            .Select(song => ReadSong(song!)).ToArray() ?? Array.Empty<SearchSong>();
        return new PrivateRadarRecommendations("私人雷达", songs);
    }

    public async Task<bool> AlbumSubscription(string cookie, string id, bool subscribe, CancellationToken ct)
    {
        await VisitorAccount(cookie, ct);
        var timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (subscribe)
        {
            await VisitorRequest("album/sub", new { id, t = 1, cookie, timestamp }, ct);
            return true;
        }
        var result = await VisitorRequest("album/detail/dynamic", new { id, cookie, timestamp }, ct);
        return result["isSub"]?.GetValue<bool>() ?? result["subscribed"]?.GetValue<bool>()
            ?? throw new InvalidOperationException("Album status unavailable");
    }

    public async Task<string?> DynamicCover(string id, CancellationToken ct)
    {
        var data=await GetCatalogAsync($"song/dynamic/cover?id={Uri.EscapeDataString(id)}",ct);
        var url=data["data"]?["videoPlayUrl"]?.GetValue<string>();
        if(!Uri.TryCreate(url,UriKind.Absolute,out var uri) || uri.Host!="dcover.music.126.net"
            || !uri.IsDefaultPort || uri.UserInfo!="" || uri.Scheme is not ("http" or "https")) return null;
        return new UriBuilder(uri){Scheme="https",Port=-1}.Uri.AbsoluteUri;
    }

    public async Task<SearchSong[]> Similar(string id, CancellationToken ct)
    {
        var data = await GetCatalogAsync($"simi/song?id={Uri.EscapeDataString(id)}", ct);
        return data["songs"]?.AsArray().Where(x => x?["id"] != null).Select(x => ReadSong(x!)).ToArray() ?? Array.Empty<SearchSong>();
    }

    public async Task<bool> IsArtistFollowedForVisitorAsync(string cookie, string id, CancellationToken cancellationToken = default)
    {
        await VisitorAccount(cookie, cancellationToken);
        var root = await VisitorRequest("artists", new { id, cookie, timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() }, cancellationToken);
        return root["artist"]?["followed"]?.GetValue<bool>()
            ?? throw new InvalidOperationException("Artist follow status unavailable.");
    }

    public async Task FollowArtistForVisitorAsync(string cookie, string id, CancellationToken cancellationToken = default)
    {
        await VisitorAccount(cookie, cancellationToken);
        await VisitorRequest("artist/sub", new { id, t = 1, cookie, timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() }, cancellationToken);
    }

    private static string VisitorKey(string cookie) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(cookie)));

    private async Task<HashSet<string>> VisitorLikedSongs(string cookie, string key, CancellationToken cancellationToken)
    {
        if (_visitorLikes.TryGetValue(key, out var cached) && DateTime.UtcNow - cached.At < TimeSpan.FromMinutes(1)) return cached.Ids;
        var uid = await VisitorAccount(cookie, cancellationToken);
        var root = await VisitorRequest("likelist", new { uid, cookie, timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() }, cancellationToken);
        var ids = root["ids"]?.AsArray().Select(id => id!.ToString()).ToHashSet()
            ?? throw new InvalidOperationException("Favorite status unavailable.");
        _visitorLikes[key] = (DateTime.UtcNow, ids);
        return ids;
    }

    public async Task<bool> IsLikedForVisitorAsync(string cookie, string songId, CancellationToken cancellationToken = default)
    {
        var key = VisitorKey(cookie);
        var gate = _visitorGates.GetOrAdd(key, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(cancellationToken);
        try { return (await VisitorLikedSongs(cookie, key, cancellationToken)).Contains(songId); }
        finally { gate.Release(); }
    }

    public async Task<string[]> GetVisitorFavoriteIdsAsync(string cookie, CancellationToken cancellationToken = default)
    {
        var key = VisitorKey(cookie);
        var gate = _visitorGates.GetOrAdd(key, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(cancellationToken);
        try { return (await VisitorLikedSongs(cookie, key, cancellationToken)).ToArray(); }
        finally { gate.Release(); }
    }

    // Returns true only when this operation newly adds a red heart.
    public async Task<bool> LikeForVisitorAsync(string cookie, string songId, CancellationToken cancellationToken = default)
    {
        var key = VisitorKey(cookie);
        var gate = _visitorGates.GetOrAdd(key, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(cancellationToken);
        try
        {
            var ids = await VisitorLikedSongs(cookie, key, cancellationToken);
            if (ids.Contains(songId)) return false;
            await VisitorRequest("like", new { id = songId, like = true, cookie }, cancellationToken);
            _visitorLikes[key] = (DateTime.UtcNow, new HashSet<string>(ids) { songId });
            return true;
        }
        finally { gate.Release(); }
    }

    public async Task<bool> TrySetCredentialAsync(string cred)
    {
        if (!await CheckCookieAsync(cred))
            return false;
        _http.DefaultRequestHeaders.Remove("Cookie");
        _http.DefaultRequestHeaders.Add("Cookie", cred);
        return true;
    }

    public async Task<Music> GetMusicByIdAsync(string id, CancellationToken cancellationToken = default)
    {
        var resp = await _http.GetStringAsync(
            _url + $"/song/detail?realIP=183.232.239.22&ids={Uri.EscapeDataString(id)}&cookie={GetCookieEncoded()}", cancellationToken);
        var j = JsonNode.Parse(resp)!;
        if ((int)j["code"]! != 200 || j["songs"]!.AsArray().Count == 0)
            throw new Exception($"Unable to get music, message: {resp}");
        return ReadSong(j["songs"]![0]!);
    }

    public async Task<IEnumerable<Music>> SearchMusicByNameAsync(string name) =>
        (await SearchSongsAsync(name, 0)).Songs;

    public record SearchSong(string Id, string Name, string[] Artists, string? CoverUrl,
        long Duration) : Music(Id, Name, Artists, CoverUrl);
    public record SongSearchResult(SearchSong[] Songs, bool HasMore);

    public async Task<SongSearchResult> SearchSongsAsync(string keyword, int offset,
        CancellationToken cancellationToken = default)
    {
        const int limit = 30;
        var response = await _http.GetStringAsync(
            $"{_url}/cloudsearch?type=1&limit={limit}&offset={offset}&keywords={Uri.EscapeDataString(keyword)}&cookie={GetCookieEncoded()}",
            cancellationToken);
        var root = JsonNode.Parse(response);
        if (root?["code"]?.GetValue<int>() != 200)
            throw new InvalidOperationException("NetEase search is unavailable.");
        var result = root?["result"];
        var songs = result?["songs"]?.AsArray().Where(song => song?["id"] is not null)
            .Select(song => ReadSong(song!)).ToArray() ?? Array.Empty<SearchSong>();
        var total = result?["songCount"]?.GetValue<int>() ?? 0;
        return new SongSearchResult(songs, songs.Length > 0 && offset + songs.Length < total);
    }

    // Both modern (ar/al/dt) and older (artists/album/duration) responses occur upstream.
    private static string? ImageUrl(JsonNode? value) => value?.GetValue<string>()?.Replace("http://", "https://");
    private static ArtistReference[] ReadArtists(JsonNode? values) => values?.AsArray()
        .Where(artist => artist is not null)
        .Select(artist => new ArtistReference(artist!["id"]?.ToString() ?? "0",
            artist["name"]?.GetValue<string>() ?? "未知歌手")).ToArray() ?? Array.Empty<ArtistReference>();

    private static SearchSong ReadSong(JsonNode song, JsonNode? albumFallback = null)
    {
        var artists = ReadArtists(song["ar"] ?? song["artists"]);
        var album = song["al"] ?? song["album"] ?? albumFallback;
        return new SearchSong(song["id"]!.ToString(), song["name"]?.GetValue<string>() ?? "未知歌曲",
            artists.Select(artist => artist.Name).ToArray(), ImageUrl(album?["picUrl"]),
            (song["dt"] ?? song["duration"])?.GetValue<long>() ?? 0)
        {
            DurationMs = (song["dt"] ?? song["duration"])?.GetValue<long>() ?? 0,
            ArtistRefs = artists,
            AlbumId = album?["id"]?.ToString(),
            Album = album?["name"]?.GetValue<string>() ?? ""
        };
    }

    public record ArtistDetail(string Id, string Name, string? CoverUrl, string Description,
        int SongCount, int AlbumCount, SearchSong[] Songs);
    public record AlbumSummary(string Id, string Name, string? CoverUrl, ArtistReference[] ArtistRefs,
        long PublishedAt, int SongCount, string Type);
    public record ArtistAlbums(AlbumSummary[] Albums, bool HasMore);
    public record AlbumDetail(AlbumSummary Album, string Description, SearchSong[] Songs);

    private static AlbumSummary ReadAlbum(JsonNode album)
    {
        var artists = ReadArtists(album["artists"]);
        if (artists.Length == 0 && album["artist"] is { } artist)
            artists = new[] { new ArtistReference(artist["id"]?.ToString() ?? "0", artist["name"]?.GetValue<string>() ?? "未知歌手") };
        return new AlbumSummary(album["id"]!.ToString(), album["name"]?.GetValue<string>() ?? "未知专辑",
            ImageUrl(album["picUrl"]), artists, album["publishTime"]?.GetValue<long>() ?? 0,
            album["size"]?.GetValue<int>() ?? 0, album["type"]?.GetValue<string>() ?? "专辑");
    }

    private async Task<JsonNode> GetCatalogAsync(string path, CancellationToken cancellationToken)
    {
        var response = await _http.GetStringAsync($"{_url}/{path}&cookie={GetCookieEncoded()}", cancellationToken);
        var root = JsonNode.Parse(response);
        if (root?["code"]?.GetValue<int>() != 200)
            throw new InvalidOperationException("NetEase catalog is unavailable.");
        return root;
    }

    public async Task<ArtistDetail> GetArtistAsync(string id, CancellationToken cancellationToken = default)
    {
        var root = await GetCatalogAsync($"artists?id={Uri.EscapeDataString(id)}", cancellationToken);
        var artist = root["artist"] ?? throw new InvalidOperationException("Artist not found.");
        return new ArtistDetail(artist["id"]!.ToString(), artist["name"]?.GetValue<string>() ?? "未知歌手",
            ImageUrl(artist["picUrl"] ?? artist["img1v1Url"]), artist["briefDesc"]?.GetValue<string>() ?? "",
            artist["musicSize"]?.GetValue<int>() ?? 0, artist["albumSize"]?.GetValue<int>() ?? 0,
            root["hotSongs"]?.AsArray().Where(song => song?["id"] is not null)
                .Select(song => ReadSong(song!)).ToArray() ?? Array.Empty<SearchSong>());
    }

    public async Task<ArtistAlbums> GetArtistAlbumsAsync(string id, int offset, CancellationToken cancellationToken = default)
    {
        var root = await GetCatalogAsync($"artist/album?id={Uri.EscapeDataString(id)}&limit=20&offset={offset}", cancellationToken);
        var albums = root["hotAlbums"]?.AsArray().Where(album => album?["id"] is not null)
            .Select(album => ReadAlbum(album!)).OrderByDescending(album => album.PublishedAt).ToArray()
            ?? Array.Empty<AlbumSummary>();
        return new ArtistAlbums(albums, albums.Length > 0 && (root["more"]?.GetValue<bool>() ?? false));
    }

    public async Task<AlbumDetail> GetAlbumAsync(string id, CancellationToken cancellationToken = default)
    {
        var root = await GetCatalogAsync($"album?id={Uri.EscapeDataString(id)}", cancellationToken);
        var album = root["album"] ?? throw new InvalidOperationException("Album not found.");
        return new AlbumDetail(ReadAlbum(album), album["description"]?.GetValue<string>() ?? "",
            root["songs"]?.AsArray().Where(song => song?["id"] is not null)
                .Select(song => ReadSong(song!, album)).ToArray() ?? Array.Empty<SearchSong>());
    }

    public async Task<IEnumerable<MusicServiceUser>> SearchUserAsync(string keyword)
    {
        var resp = await _http.GetStringAsync(_url + $"/search?realIP=183.232.239.22&type=1002&keywords={keyword}&cookie={GetCookieEncoded()}");
        var j = JsonNode.Parse(resp)!;
        if ((int)j["code"]! != 200)
            throw new Exception($"Unable to search user, message: {resp}");

        return j["result"]!["userprofiles"]!.AsArray()
            .Select(x => new MusicServiceUser(x!["userId"]!.GetValue<long>().ToString(), (string)x["nickname"]!));
    }

    public Task<IEnumerable<PlayList>> GetUserPlayListAsync(string userIdentifier) =>
        Playlists(userIdentifier, "", default);

    public async Task<IEnumerable<PlayList>> VisitorPlaylists(string cookie, CancellationToken ct) =>
        await Playlists(await VisitorAccount(cookie, ct), cookie, ct);

    private async Task<IEnumerable<PlayList>> Playlists(string uid, string cookie, CancellationToken ct)
    {
        if (uid.Length is < 1 or > 20 || !uid.All(char.IsAsciiDigit)) throw new ArgumentException(nameof(uid));
        var pages = new List<PlayList>();
        var seen = new HashSet<string>();
        const int limit = 100;
        for (int offset = 0; ; )
        {
            var root = await VisitorRequest($"user/playlist?nonce={Guid.NewGuid():N}", new {
                uid, cookie, offset, limit, includeVideo = true, timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
            }, ct);
            var rows = root["playlist"]!.AsArray();
            if (rows.Count == 0) break;
            var before = pages.Count;
            foreach (var row in rows)
            {
                var key = row?["id"]?.ToString();
                if (string.IsNullOrEmpty(key) || !seen.Add(key)) continue;
                pages.Add(new PlayList(key, row!["name"]?.ToString() ?? "", row["coverImgUrl"]?.ToString(),
                    row["trackCount"]?.GetValue<int>() ?? 0));
            }
            if (root["more"]?.GetValue<bool>() == false || (root["more"] == null && rows.Count < limit)) break;
            if (before == pages.Count || offset >= 20000) throw new InvalidOperationException("Incomplete playlist pagination.");
            offset += rows.Count;
        }
        return pages;
    }

    public Task<IEnumerable<Music>> GetMusicsByPlaylistAsync(string id, int offset = 0) =>
        PlaylistPage(id, offset, "", default);

    public async Task<IEnumerable<Music>> PlaylistPage(string id, int offset, string cookie, CancellationToken ct)
    {
        if (id.Length is < 1 or > 20 || !id.All(char.IsAsciiDigit) || offset < 0)
            throw new ArgumentException(nameof(id));
        var result = await VisitorRequest($"playlist/track/all?nonce={Guid.NewGuid():N}", new {
            id, cookie, offset, limit = 10, timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
        }, ct);
        return result["songs"]!.AsArray().Select(song => ReadSong(song!)).ToArray();
    }

    public sealed record VisitorQrLoginStatus(string State, string? Cookie = null, string? Identifier = null, string? Name = null, long Generation = 0);
    private sealed record VisitorQrSession(string Key, DateTime Created, long Generation);
}
