using System.Diagnostics;
using System.Net.Http;
using System.Text.Json;
using MusicParty.Desktop;

namespace MusicPartyLauncher;

internal sealed class AudioHelperRestart
{
    private readonly string _pipe;
    private readonly Uri _health;
    private readonly TimeSpan _exitTimeout;

    internal AudioHelperRestart(string pipe = "BetterMusicParty.Audio.v1",
        string health = "http://127.0.0.1:47836/v1/health", TimeSpan? exitTimeout = null)
    {
        _pipe = pipe;
        _health = new Uri(health);
        _exitTimeout = exitTimeout ?? TimeSpan.FromSeconds(6);
    }

    internal async Task RestartAsync(string executable, Action<string> log)
    {
        executable = Path.GetFullPath(executable);
        if (!File.Exists(executable)) throw new FileNotFoundException("找不到音频助手，请使用完整的本机版启动器目录。", executable);
        var previous = new List<Process>();
        try
        {
            foreach (var process in Process.GetProcesses())
            {
                var keep = false;
                try
                {
                    var name = process.ProcessName;
                    if (process.Id != Environment.ProcessId && !process.HasExited
                        && (name.Equals(Path.GetFileNameWithoutExtension(executable), StringComparison.OrdinalIgnoreCase)
                            || name.StartsWith(Path.GetFileName(executable) + ".before-restart-button-", StringComparison.OrdinalIgnoreCase)))
                        keep = IsHelperPath(process.MainModule?.FileName, executable);
                }
                catch (InvalidOperationException) { }
                catch (System.ComponentModel.Win32Exception) { }
                if (keep) previous.Add(process); else process.Dispose();
            }
            if (previous.Count > 0)
            {
                log("正在退出旧音频助手并释放本机音频设备…");
                await LocalCommands.SendAsync(_pipe, "exit");
                foreach (var process in previous)
                {
                    if (await WaitForExitAsync(process, _exitTimeout)) continue;
                    log("旧音频助手未响应，正在结束对应进程…");
                    try { process.Kill(entireProcessTree: true); }
                    catch (InvalidOperationException) when (process.HasExited) { }
                    if (!await WaitForExitAsync(process, TimeSpan.FromSeconds(5)))
                        throw new TimeoutException("旧音频助手仍未退出，请稍后再试。");
                }
            }
        }
        finally { foreach (var process in previous) process.Dispose(); }

        // Do not stop or replace an unrelated program listening on the helper's port.
        if (System.Net.NetworkInformation.IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners()
            .Any(endpoint => endpoint.Port == _health.Port))
            throw new InvalidOperationException($"音频助手端口 {_health.Port} 仍被其他进程占用，未启动重复实例。请退出其他目录运行的助手后重试。");

        log("正在启动音频助手并检查连接…");
        var start = new ProcessStartInfo(executable)
        {
            WorkingDirectory = Path.GetDirectoryName(executable)!, UseShellExecute = false, CreateNoWindow = true
        };
        start.ArgumentList.Add("--background");
        using var current = Process.Start(start) ?? throw new InvalidOperationException("无法启动音频助手。");
        using var http = new HttpClient(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(1) };
        http.DefaultRequestHeaders.Add("Origin", "http://127.0.0.1:5000");
        var ready = false;
        try
        {
            var deadline = Stopwatch.StartNew();
            while (deadline.Elapsed < TimeSpan.FromSeconds(25))
            {
                if (current.HasExited) throw new InvalidOperationException("新音频助手启动后已退出，请检查是否存在其他目录运行的助手。");
                try
                {
                    using var response = await http.GetAsync(_health);
                    if (response.IsSuccessStatusCode)
                    {
                        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
                        var root = json.RootElement;
                        if (root.TryGetProperty("name", out var name) && name.GetString() == "BetterMusicParty.Audio"
                            && root.TryGetProperty("processId", out var pid) && pid.GetInt32() == current.Id)
                        { ready = true; return; }
                    }
                }
                catch (HttpRequestException) { }
                catch (OperationCanceledException) { }
                catch (JsonException) { }
                await Task.Delay(250);
            }
            throw new TimeoutException("等待新音频助手连接超时。请查看助手窗口后重试。");
        }
        finally
        {
            if (!ready && !current.HasExited)
            {
                current.Kill(entireProcessTree: true);
                await WaitForExitAsync(current, TimeSpan.FromSeconds(5));
            }
        }
    }

    private static bool IsHelperPath(string? path, string executable)
    {
        if (string.Equals(path, executable, StringComparison.OrdinalIgnoreCase)) return true;
        // Windows permits updating the executable by renaming the still-running old version.
        var prefix = executable + ".before-restart-button-";
        return path is not null && path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)
            && DateTime.TryParseExact(path[prefix.Length..], "yyyyMMdd-HHmmss",
                System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out _);
    }

    private static async Task<bool> WaitForExitAsync(Process process, TimeSpan timeout)
    {
        using var cancellation = new CancellationTokenSource(timeout);
        try { await process.WaitForExitAsync(cancellation.Token); return true; }
        catch (OperationCanceledException) { return false; }
    }
}
