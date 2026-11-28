using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using MusicParty.Desktop;
using MusicPartyLauncher;

if (args.Contains("--background"))
{
    var stopped = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
    using var commands = new LocalCommands(Environment.GetEnvironmentVariable("MP_RESTART_TEST_PIPE")!);
    commands.Start(command =>
    {
        if (command == "exit" && Environment.GetEnvironmentVariable("MP_RESTART_TEST_STUCK") != "1")
            _ = Task.Run(async () => { await Task.Delay(100); stopped.TrySetResult(); });
    });
    using var listener = new HttpListener();
    listener.Prefixes.Add(Environment.GetEnvironmentVariable("MP_RESTART_TEST_ORIGIN")! + "/");
    listener.Start();
    while (!stopped.Task.IsCompleted)
    {
        var incoming = listener.GetContextAsync();
        if (await Task.WhenAny(incoming, stopped.Task) == stopped.Task) break;
        var context = await incoming;
        var data = JsonSerializer.SerializeToUtf8Bytes(new { name = "BetterMusicParty.Audio", processId = Environment.ProcessId });
        context.Response.ContentType = "application/json";
        await context.Response.OutputStream.WriteAsync(data);
        context.Response.Close();
    }
    return;
}

var endpoint = new TcpListener(IPAddress.Loopback, 0);
endpoint.Start();
var port = ((IPEndPoint)endpoint.LocalEndpoint).Port;
endpoint.Stop();
var pipe = "BetterMusicParty.RestartCheck." + Guid.NewGuid().ToString("N");
var origin = "http://127.0.0.1:" + port;
Environment.SetEnvironmentVariable("MP_RESTART_TEST_PIPE", pipe);
Environment.SetEnvironmentVariable("MP_RESTART_TEST_ORIGIN", origin);
var restart = new AudioHelperRestart(pipe, origin + "/v1/health", TimeSpan.FromMilliseconds(300));
var executable = Environment.ProcessPath!;
var output = new List<string>();
var children = new List<int>();
using var http = new HttpClient(new HttpClientHandler { UseProxy = false });
async Task<int> CurrentPid()
{
    using var json = JsonDocument.Parse(await http.GetStringAsync(origin + "/v1/health"));
    var pid = json.RootElement.GetProperty("processId").GetInt32();
    children.Add(pid);
    return pid;
}
static bool Gone(int pid)
{
    try { using var process = Process.GetProcessById(pid); return process.HasExited; }
    catch (ArgumentException) { return true; }
}
static void Check(bool condition, string description)
{
    if (!condition) throw new Exception(description);
    Console.WriteLine("PASS " + description);
}
try
{
    await restart.RestartAsync(executable, output.Add);
    var first = await CurrentPid();
    Check(first != Environment.ProcessId, "Starts a missing helper and verifies its process identity");
    Environment.SetEnvironmentVariable("MP_RESTART_TEST_STUCK", "1");
    await restart.RestartAsync(executable, output.Add);
    var second = await CurrentPid();
    Check(first != second && Gone(first), "Waits for the old helper to exit before replacing it");
    var backup = executable + ".before-restart-button-" + DateTime.Now.ToString("yyyyMMdd-HHmmss");
    File.Move(executable, backup);
    File.Copy(backup, executable);
    Environment.SetEnvironmentVariable("MP_RESTART_TEST_STUCK", null);
    await restart.RestartAsync(executable, output.Add);
    var third = await CurrentPid();
    Check(second != third && Gone(second) && output.Any(line => line.Contains("未响应")), "Recovers a stuck helper, including a running version renamed during an update");
    await LocalCommands.SendAsync(pipe, "exit");
    using (var process = Process.GetProcessById(third)) await process.WaitForExitAsync();
    using var conflict = new TcpListener(IPAddress.Loopback, port);
    conflict.Start();
    try
    {
        await restart.RestartAsync(executable, output.Add);
        throw new Exception("Port conflict was accepted");
    }
    catch (InvalidOperationException ex) when (ex.Message.Contains("占用"))
    { Check(true, "Refuses to replace an unrelated listener on the helper port"); }
    finally { conflict.Stop(); }
    Console.WriteLine("All isolated audio restart checks passed.");
}
finally
{
    foreach (var process in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(executable)))
    {
        using (process)
        {
            if (process.Id != Environment.ProcessId && process.MainModule?.FileName == executable) children.Add(process.Id);
        }
    }
    foreach (var pid in children.Distinct())
    {
        try { using var process = Process.GetProcessById(pid); if (!process.HasExited) process.Kill(true); }
        catch (ArgumentException) { }
    }
}
