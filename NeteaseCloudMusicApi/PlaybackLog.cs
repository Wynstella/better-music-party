using System.Numerics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace MusicParty.MusicApi.NeteaseCloudMusic;

// NetEase WEAPI wire format, shared with the bundled provider's util/crypto.js.
// This client never holds default account headers or follows redirects.
internal static class PlaybackLog
{
    private static readonly HttpClient Client = new(new HttpClientHandler { UseCookies = false, AllowAutoRedirect = false });
    private const string Endpoint = "https://clientlogusf.music.163.com/weapi/feedback/weblog";
    private const string PublicKey = "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDgtQn2JZ34ZC28NWYpAUd98iZ37BUrX/aKzmFbt7clFSs6sXqHauqKWqdtLkF2KexO40H1YTX8z2lSgBBOAxLsvaklV8k4cBFK9snQXE9/DDaFt6Rr7iVZMldczhC0JNgTz+SHXT6CBHuX3e9SdB1Ua44oncaTWz7OBGLbCiK45wIDAQAB";
    private static readonly BigInteger Modulus = ReadModulus();

    private static BigInteger ReadModulus()
    {
        using var key = RSA.Create();
        key.ImportSubjectPublicKeyInfo(Convert.FromBase64String(PublicKey), out _);
        return new BigInteger(key.ExportParameters(false).Modulus!, true, true);
    }

    private static string Encrypt(string text, string key)
    {
        using var aes = Aes.Create();
        aes.Key = Encoding.ASCII.GetBytes(key);
        return Convert.ToBase64String(aes.EncryptCbc(Encoding.UTF8.GetBytes(text), "0102030405060708"u8));
    }

    private static FormUrlEncodedContent Encode(string payload, string key)
    {
        var encrypted = Encrypt(Encrypt(payload, "0CoJUm6Qyw8W8jud"), key);
        // The protocol reverses the 16 ASCII bytes before unsigned big-endian RSA.
        var number = new BigInteger(Encoding.ASCII.GetBytes(key), isUnsigned: true, isBigEndian: false);
        var wrapped = BigInteger.ModPow(number, 65537, Modulus).ToByteArray(true, true);
        return new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["params"] = encrypted,
            ["encSecKey"] = Convert.ToHexStringLower(wrapped).PadLeft(256, '0')
        });
    }

    public static async Task SendAsync(string cookie, string action, JsonObject data, CancellationToken token)
    {
        var csrf = cookie.Split(';', StringSplitOptions.TrimEntries)
            .FirstOrDefault(value => value.StartsWith("__csrf=", StringComparison.Ordinal))?["__csrf=".Length..] ?? "";
        var logs = JsonSerializer.Serialize(new[] { new { action, json = data } });
        var payload = JsonSerializer.Serialize(new { logs, csrf_token = csrf });
        using var request = new HttpRequestMessage(HttpMethod.Post, Endpoint + "?csrf_token=" + Uri.EscapeDataString(csrf));
        request.Headers.Add("Cookie", cookie);
        request.Headers.Referrer = new Uri("https://music.163.com/");
        request.Content = Encode(payload, RandomNumberGenerator.GetString("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", 16));
        using var response = await Client.SendAsync(request, token);
        response.EnsureSuccessStatusCode();
        var result = JsonNode.Parse(await response.Content.ReadAsStringAsync(token));
        if (result?["code"]?.GetValue<int>() != 200) throw new InvalidOperationException("Playback event rejected.");
    }
}
