using System.IO.Pipes;
using System.Text;

namespace MusicParty.Desktop;

internal sealed class LocalCommands : IDisposable
{
    private readonly string _name;
    private readonly CancellationTokenSource _shutdown = new();
    private Task? _listener;
    public LocalCommands(string name) => _name = name;

    public void Start(Action<string> received) => _listener = Task.Run(async () =>
    {
        while (!_shutdown.IsCancellationRequested)
        {
            try
            {
                await using var pipe = new NamedPipeServerStream(_name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
                    PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
                await pipe.WaitForConnectionAsync(_shutdown.Token);
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token);
                timeout.CancelAfter(TimeSpan.FromSeconds(4));
                using var reader = new StreamReader(pipe, new UTF8Encoding(false), false, 1024, true);
                await using var writer = new StreamWriter(pipe, new UTF8Encoding(false), 1024, true) { AutoFlush = true };
                var command = await reader.ReadLineAsync(timeout.Token);
                if (command is "show" or "open-room" or "restart" or "restart-open-room" or "exit") { received(command); await writer.WriteLineAsync("ok"); }
            }
            catch (OperationCanceledException) { }
            catch (IOException) { }
        }
    });

    public static async Task<bool> SendAsync(string name, string command)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        try
        {
            await using var pipe = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
            await pipe.ConnectAsync(timeout.Token);
            await using var writer = new StreamWriter(pipe, new UTF8Encoding(false), 1024, true) { AutoFlush = true };
            using var reader = new StreamReader(pipe, new UTF8Encoding(false), false, 1024, true);
            await writer.WriteLineAsync(command);
            return await reader.ReadLineAsync(timeout.Token) == "ok";
        }
        catch (Exception ex) when (ex is IOException or OperationCanceledException or UnauthorizedAccessException) { return false; }
    }
    public void Dispose() => _shutdown.Cancel();
}
