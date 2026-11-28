using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace MusicParty.Audio;

internal static class MpvInstaller
{
    internal const string Repository = "https://api.github.com/repos/shinchiro/mpv-winbuild-cmake/releases/latest";

    public static string? Find(string directory, string? configured)
    {
        var candidates = new[] { configured, Path.Combine(directory, "mpv", "mpv.exe"),
            Path.Combine(AppContext.BaseDirectory, "mpv", "mpv.exe") }
            .Concat((Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator)
                .Where(p => !string.IsNullOrWhiteSpace(p)).Select(p => Path.Combine(p.Trim('"'), "mpv.exe")));
        return candidates.FirstOrDefault(p => p is not null && File.Exists(p));
    }

    public static async Task<string> InstallAsync(string directory, Action<string> report, CancellationToken cancellationToken)
    {
        if (System.Runtime.InteropServices.RuntimeInformation.OSArchitecture != System.Runtime.InteropServices.Architecture.X64)
            throw new InvalidOperationException("自动安装目前支持 Windows x64；请在助手中手动选择适合本机的 mpv.exe。");
        report("正在查询 mpv 便携版…");
        using var http = new HttpClient { Timeout = TimeSpan.FromMinutes(10) };
        http.DefaultRequestHeaders.UserAgent.ParseAdd("BetterMusicParty-Audio/1.0");
        using var metadata = JsonDocument.Parse(await http.GetStringAsync(Repository, cancellationToken));
        var asset = metadata.RootElement.GetProperty("assets").EnumerateArray().FirstOrDefault(a =>
            Regex.IsMatch(a.GetProperty("name").GetString() ?? "", @"^mpv-x86_64-\d{8}-git-[a-f0-9]+\.7z$"));
        if (asset.ValueKind == JsonValueKind.Undefined) throw new InvalidOperationException("未找到兼容的 mpv Windows 便携版，请手动选择 mpv.exe。");
        var digest = asset.GetProperty("digest").GetString();
        if (digest is null || !Regex.IsMatch(digest, "^sha256:[a-f0-9]{64}$"))
            throw new InvalidOperationException("下载源没有提供 SHA-256，已停止自动安装。请手动选择 mpv.exe。");
        var url = new Uri(asset.GetProperty("browser_download_url").GetString()!);
        if (url.Scheme != "https" || url.Host != "github.com" || !url.AbsolutePath.StartsWith("/shinchiro/mpv-winbuild-cmake/releases/download/"))
            throw new InvalidOperationException("mpv 下载地址不符合预期。");
        Directory.CreateDirectory(directory);
        var stage = Path.Combine(directory, "install-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(stage);
        try
        {
            var archive = Path.Combine(stage, "mpv.7z");
            report("正在下载 mpv；完成后自动校验并解压…");
            using (var response = await http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, cancellationToken))
            {
                response.EnsureSuccessStatusCode();
                await using var output = File.Create(archive);
                await response.Content.CopyToAsync(output, cancellationToken);
            }
            await using (var input = File.OpenRead(archive))
            {
                var actual = Convert.ToHexString(await SHA256.HashDataAsync(input, cancellationToken)).ToLowerInvariant();
                if (actual != digest[7..]) throw new InvalidOperationException("mpv 下载文件校验失败，未安装。");
            }
            report("校验通过，正在安装 mpv 便携版…");
            var extracted = Path.Combine(stage, "files");
            Directory.CreateDirectory(extracted);
            // Windows 10/11's bsdtar supports 7z; no administrator rights or additional installer required.
            var info = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "tar.exe")) { UseShellExecute = false, CreateNoWindow = true };
            foreach (var arg in new[] { "-xf", archive, "-C", extracted }) info.ArgumentList.Add(arg);
            using var process = Process.Start(info) ?? throw new InvalidOperationException("无法运行 Windows 解压工具。");
            await process.WaitForExitAsync(cancellationToken);
            if (process.ExitCode != 0 || !File.Exists(Path.Combine(extracted, "mpv.exe")))
                throw new InvalidOperationException("Windows 无法解压 mpv。请手动解压并在助手中选择 mpv.exe。");
            var destination = Path.Combine(directory, "mpv");
            if (Directory.Exists(destination)) throw new InvalidOperationException("mpv 安装目录已存在，请在助手中选择已有播放器。");
            Directory.Move(extracted, destination);
            report("mpv 便携版已安装：" + metadata.RootElement.GetProperty("tag_name").GetString());
            return Path.Combine(destination, "mpv.exe");
        }
        finally { try { Directory.Delete(stage, true); } catch (IOException) { } }
    }
}
