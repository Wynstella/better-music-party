using System.Diagnostics;
using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using Track = MusicParty.LibraryIndex.Track;

namespace MusicParty;

// This is a local, explicitly requested scan. No filenames, audio or prints are
// published over the room API. Existing tags and the playback index stay intact.
public sealed class LibraryAudit : IDisposable
{
    public sealed record Pair(string A, string B, string Kind, int Similarity, int Samples, string Reason);
    public sealed record Result(string Phase, int Total, int Done, int Reused, int Skipped,
        int Comparisons, Pair[] Pairs, DateTimeOffset? At = null, string? Error = null, bool Truncated = false);
    private sealed record Print(long Size, long Ticks, byte[] Head, byte[]? Later, bool LateIntro = false);
    private sealed record Cache(int Version, Dictionary<string, Print> Prints, Result? Result);
    private const int Version = 4;
    private const int MaxPairs = 500;
    private readonly LibraryIndex _index;
    private readonly string _cachePath, _ffmpeg;
    private readonly object _gate = new();
    private volatile Result _status = new("idle", 0, 0, 0, 0, 0, Array.Empty<Pair>());
    private Task? _worker;
    private CancellationTokenSource? _cancel;
    private bool _disposed;
    private static readonly Regex Edition = new(
        @"[\(\[（【]\s*(?:live|remaster|radio edit|instrumental|acoustic|mix|remix|现场|伴奏|翻唱|纯音乐)[^\]\)）】]*[\]\)）】]|(?:\s+[-–·]\s+)(?:live|remaster|instrumental|acoustic|remix|现场|伴奏).*",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.Compiled, TimeSpan.FromMilliseconds(100));

    public LibraryAudit(LibraryIndex index, string dataPath, string ffmpeg)
    {
        _index = index;
        _ffmpeg = ffmpeg;
        _cachePath = Path.Combine(dataPath, "recording-checks.json");
        if (Load() is { Result: { Phase: "done" } result }) _status = result;
    }

    public Result Status => _status;
    public bool Start()
    {
        lock (_gate)
        {
            if (_disposed || _worker is { IsCompleted: false } || _index.Scanning) return false;
            _cancel?.Dispose();
            _cancel = new CancellationTokenSource();
            var token = _cancel.Token;
            var tracks = _index.Tracks;
            _status = new("reading", tracks.Length, 0, 0, 0, 0, Array.Empty<Pair>());
            _worker = Task.Run(() => Scan(tracks, token));
            return true;
        }
    }

    public void Cancel() { lock (_gate) { if (!_disposed) _cancel?.Cancel(); } }
    public void Dispose()
    {
        lock (_gate)
        {
            _disposed = true;
            _cancel?.Cancel();
        }
        try { _worker?.Wait(TimeSpan.FromSeconds(3)); } catch (AggregateException) { }
        _cancel?.Dispose();
    }

    private Cache? Load()
    {
        try
        {
            var file = new FileInfo(_cachePath);
            if (!file.Exists || file.Length > 256 * 1024 * 1024) return null;
            using var stream = file.OpenRead();
            var cache = JsonSerializer.Deserialize<Cache>(stream);
            return cache is { Version: Version, Prints: not null } ? cache : null;
        }
        catch (Exception e) when (e is IOException or JsonException or UnauthorizedAccessException) { return null; }
    }

    private void Save(Dictionary<string, Print> prints, Result? result)
    {
        var temp = _cachePath + ".tmp";
        using (var stream = File.Create(temp)) JsonSerializer.Serialize(stream, new Cache(Version, prints, result));
        File.Move(temp, _cachePath, true);
    }

    private static string Key(string s) => string.Concat(s.Normalize().ToLowerInvariant().Where(char.IsLetterOrDigit));
    private static bool SameArtist(Track a, Track b) =>
        a.Artists.Select(Key).Where(x => x.Length > 0).Intersect(b.Artists.Select(Key)).Any();

    private async Task Scan(Track[] input, CancellationToken stop)
    {
        var prints = Load()?.Prints ?? new();
        try
        {
            var tracks = input.Where(t => double.IsFinite(t.Seconds) && t.Seconds >= 4)
                .OrderBy(t => t.Seconds).ThenBy(t => t.Id, StringComparer.Ordinal).ToArray();
            var ids = tracks.Select(t => t.Id).ToHashSet();
            foreach (var id in prints.Keys.Where(k => !ids.Contains(k)).ToArray()) prints.Remove(id);
            int skipped = input.Length - tracks.Length, reused = 0, done = skipped;
            var available = new HashSet<string>();
            foreach (var track in tracks)
            {
                stop.ThrowIfCancellationRequested();
                var info = Source(track);
                if (info != null)
                {
                    if (prints.TryGetValue(track.Id, out var cached) && cached != null && cached.Ticks == info.LastWriteTimeUtc.Ticks
                        && cached.Size == info.Length && cached.Head != null) reused++;
                    else
                    {
                        var ticks = info.LastWriteTimeUtc.Ticks;
                        var size = info.Length;
                        var head = await Read(track, First(track.Seconds), stop);
                        var lateIntro = head is {Length: 0} && track.Seconds > 36;
                        if (lateIntro) head = await Read(track, Second(track.Seconds), stop);
                        if (head != null && Source(track) is { } same && same.LastWriteTimeUtc.Ticks == ticks && same.Length == size)
                            prints[track.Id] = new(size, ticks, head, null, lateIntro);
                        else prints.Remove(track.Id);
                    }
                    if (prints.TryGetValue(track.Id, out var p) && p.Head.Length > 0) available.Add(track.Id);
                }
                if (!available.Contains(track.Id)) skipped++;
                _status = _status with { Done = ++done, Reused = reused, Skipped = skipped };
                if (done % 100 == 0) Save(prints, null);
            }
            stop.ThrowIfCancellationRequested();
            _status = _status with { Phase = "comparing", Done = input.Length, Skipped = skipped };
            var pairs = new List<Pair>();
            var names = tracks.Select(t => Key(Edition.Replace(t.Name, ""))).ToArray();
            var related = new Dictionary<string, List<int>>();
            int count = 0;
            bool truncated = false;
            for (int i = 0; i < tracks.Length; i++)
            {
                stop.ThrowIfCancellationRequested();
                var a = tracks[i];
                if (!available.Contains(a.Id)) continue;
                var candidates = new HashSet<int>();
                // Near durations catch retagged files. Matching text and cloud IDs
                // also bring in live versions of very different lengths.
                for (var j = i - 1; j >= 0 && a.Seconds - tracks[j].Seconds <= 3; j--)
                    if (available.Contains(tracks[j].Id)) candidates.Add(j);
                foreach (var key in new[] { names[i], string.IsNullOrEmpty(a.CloudId) ? "" : "#" + a.CloudId })
                {
                    if (key.Length == 0) continue;
                    if (!related.TryGetValue(key, out var indices)) related[key] = indices = new();
                    foreach (var j in indices) candidates.Add(j);
                    indices.Add(i);
                }
                foreach (var j in candidates)
                {
                    stop.ThrowIfCancellationRequested();
                    var b = tracks[j];
                    var sameId = !string.IsNullOrEmpty(a.CloudId) && a.CloudId == b.CloudId;
                    var relatedTags = names[i].Length > 0 && names[i] == names[j] && SameArtist(a, b);
                    if (++count % 128 == 0) _status = _status with { Comparisons = count };
                    var score = AcousticPrint.Similarity(prints[a.Id].Head, prints[b.Id].Head);
                    if (score < .64 && !sameId && !relatedTags) continue;
                    int samples = 1;
                    if (a.Seconds >= 30 && b.Seconds >= 30)
                    {
                        var laterA = await Later(a, prints, stop);
                        var laterB = await Later(b, prints, stop);
                        if (laterA is { Length: > 0 } && laterB is { Length: > 0 })
                        {
                            score = Math.Min(score, AcousticPrint.Similarity(laterA, laterB));
                            samples++;
                        }
                    }
                    var sameAudio = score >= .74 && Math.Abs(a.Seconds - b.Seconds) <= 3;
                    if (!sameAudio && !sameId && !relatedTags) continue;
                    var differentTag = !relatedTags || (!string.IsNullOrEmpty(a.CloudId) && !string.IsNullOrEmpty(b.CloudId) && !sameId);
                    var kind = sameAudio ? differentTag ? "tags" : "same" : sameId ? "conflict" : "version";
                    var reason = kind switch
                    {
                        "same" => "录音相近，可比较音质",
                        "tags" => "录音相近，歌名、艺人或网易云编号有差异",
                        "conflict" => "同一网易云编号，录音或时长有差异",
                        _ => "同名同艺人，可能是不同录音或版本"
                    };
                    if (pairs.Count >= MaxPairs) { truncated = true; continue; }
                    pairs.Add(new(a.Id, b.Id, kind, (int)Math.Round(score * 100), samples, reason));
                }
            }
            var result = _status with { Phase = "done", Comparisons = count, At = DateTimeOffset.UtcNow,
                Pairs = pairs.OrderBy(p => p.Kind switch { "conflict" => 0, "tags" => 1, "same" => 2, _ => 3 })
                    .ThenByDescending(p => p.Similarity).ToArray(), Truncated = truncated };
            Save(prints, result);
            _status = result;
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested)
        {
            try { Save(prints, null); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            _status = _status with { Phase = "cancelled" };
        }
        catch (Exception e)
        {
            _status = _status with { Phase = "error", Error = e is System.ComponentModel.Win32Exception
                ? "未能启动 FFmpeg，请检查本机运行环境。" : "比对中断，请检查文件访问权限或磁盘空间。" };
        }
    }

    // Keep nearby track lengths on nearby sections of the recording, even
    // across common single/album cutoffs and encoder padding boundaries.
    private static double First(double seconds) => Math.Clamp((seconds - 13) * .5, 0, 16);
    private static double Second(double seconds) => Math.Clamp((seconds - 27) * .8 + 15, 16, 64);

    private async Task<byte[]?> Later(Track t, Dictionary<string, Print> prints, CancellationToken stop)
    {
        var item = prints[t.Id];
        if (item.Later != null) return item.Later;
        if (Source(t) is not { } file || file.Length != item.Size || file.LastWriteTimeUtc.Ticks != item.Ticks) return null;
        var offset = item.LateIntro ? Math.Min(110, t.Seconds - 13) : Second(t.Seconds);
        if (item.LateIntro && offset - Second(t.Seconds) < 10) return null;
        var later = await Read(t, offset, stop);
        prints[t.Id] = item with { Later = later };
        return later;
    }

    private FileInfo? Source(Track track)
    {
        if (_index.Resolve(track.Id) is not { } path) return null;
        var file = new FileInfo(path);
        return file.Exists && (file.Attributes & FileAttributes.ReparsePoint) == 0 ? file : null;
    }

    private async Task<byte[]?> Read(Track track, double offset, CancellationToken stop)
    {
        if (_index.Resolve(track.Id) is not { } path) return null;
        var start = new ProcessStartInfo(_ffmpeg) { UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true };
        var format = Path.GetExtension(path).ToLowerInvariant() switch
        {
            ".mp3" => "mp3", ".flac" => "flac", ".wav" => "wav", ".m4a" => "mov",
            ".opus" or ".ogg" => "ogg", _ => null
        };
        if (format == null) return null;
        foreach (var arg in new[] { "-nostdin", "-hide_banner", "-v", "error", "-threads", "1", "-protocol_whitelist", "file,pipe",
            "-ss", offset.ToString("F3", CultureInfo.InvariantCulture), "-f", format, "-i", path,
            "-map", "0:a:0", "-vn", "-t", "12", "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1" })
            start.ArgumentList.Add(arg);
        using var process = Process.Start(start) ?? throw new InvalidOperationException();
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
        timeout.CancelAfter(TimeSpan.FromSeconds(15));
        var token = timeout.Token;
        try
        {
            try { process.PriorityClass = ProcessPriorityClass.BelowNormal; } catch (Exception) { }
            var drain = process.StandardError.BaseStream.CopyToAsync(Stream.Null, token);
            var bytes = new byte[12 * 8000 * 2];
            var count = await process.StandardOutput.BaseStream.ReadAtLeastAsync(bytes, bytes.Length, false, token);
            await process.StandardOutput.BaseStream.CopyToAsync(Stream.Null, token);
            await drain;
            await process.WaitForExitAsync(token);
            if (process.ExitCode != 0 || count < 64000) return null;
            var samples = new short[count / 2];
            Buffer.BlockCopy(bytes, 0, samples, 0, samples.Length * 2);
            return AcousticPrint.Make(samples);
        }
        catch (OperationCanceledException) when (!stop.IsCancellationRequested) { return null; }
        catch (IOException) { return null; }
        finally { try { if (!process.HasExited) process.Kill(); } catch (InvalidOperationException) { } }
    }
}
