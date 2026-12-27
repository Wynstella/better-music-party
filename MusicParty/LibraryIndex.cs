using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using MusicParty.MusicApi;

namespace MusicParty;

public sealed partial class LibraryIndex : IDisposable
{
    public record Track(
        string Id,
        string Name,
        string[] Artists,
        string Album,
        uint Year,
        string Format,
        int Rate,
        int Bits,
        int Kbps,
        long Size,
        DateTime Added,
        bool HasCover,
        bool HasLyrics,
        double Seconds)
    {
        public string? CloudId { get; init; }
        public string Folder { get; init; } = "根目录";
        [System.Text.Json.Serialization.JsonIgnore] public Supplement? Extra { get; init; }
    }

    private const int CacheVersion = 1;
    private const int MaxCoverBytes = 16 * 1024 * 1024;
    private const int MaxArtists = 32;
    private const double MatchDurationToleranceSeconds = 0.35;
    private const double FloatingPointEpsilon = 1e-9;
    private static readonly TimeSpan DebounceDelay = TimeSpan.FromMilliseconds(750);

    private static readonly HashSet<string> AllowedExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".mp3", ".flac", ".wav", ".m4a", ".ogg", ".opus"
    };

    private static readonly StringComparison PathComparison =
        OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private static readonly Regex WhitespaceRegex = new(@"\s+", RegexOptions.Compiled);
    private static readonly Regex ArtistSplitRegex = new(@"\s+&\s+|\s*/\s*|\s*;\s*", RegexOptions.Compiled);

    private static readonly byte[] PngSignature = { 137, 80, 78, 71, 13, 10, 26, 10 };

    private readonly string _root;
    private readonly string _dataPath;
    private readonly string _cachePath;
    private readonly string _overridesPath;
    private readonly object _stateLock = new();
    private readonly CancellationTokenSource _disposeCts = new();
    private readonly Timer _debounceTimer;
    private readonly FileSystemWatcher? _watcher;

    private volatile bool _disposed;
    private volatile bool _scanning;
    private bool _rescanRequested;
    private volatile string? _error;
    private Task? _activeScan;

    private Dictionary<string, CacheEntry> _baseEntries;
    private Dictionary<string, OverrideEntry> _overrides;
    private LibrarySnapshot _snapshot;

    public LibraryIndex(string root, string dataPath)
    {
        if (string.IsNullOrWhiteSpace(root))
            throw new ArgumentException("Library root path is required.", nameof(root));
        if (string.IsNullOrWhiteSpace(dataPath))
            throw new ArgumentException("Data path is required.", nameof(dataPath));

        _root = NormalizeRoot(root);
        _dataPath = Path.TrimEndingDirectorySeparator(Path.GetFullPath(dataPath));
        _cachePath = Path.Combine(_dataPath, "library-cache.json");
        _overridesPath = Path.Combine(_dataPath, "library-overrides.json");

        LoadSupplements();
        _baseEntries = LoadCache();
        _overrides = LoadOverrides();
        _snapshot = BuildSnapshot(_baseEntries, _overrides);

        _debounceTimer = new Timer(_ => Scan(), null, Timeout.Infinite, Timeout.Infinite);
        _watcher = TryCreateWatcher();

        Scan();
    }

    public Track[] Tracks
    {
        get
        {
            var snapshot = Volatile.Read(ref _snapshot);
            if (snapshot.Tracks.Length == 0) return Array.Empty<Track>();

            var copy = new Track[snapshot.Tracks.Length];
            for (var i = 0; i < copy.Length; i++)
            {
                var track = snapshot.Tracks[i];
                copy[i] = track with { Artists = (string[])track.Artists.Clone() };
            }
            return copy;
        }
    }

    public bool Scanning => _scanning;

    public string? Error => _error;

    public void Scan()
    {
        if (_disposed) return;

        lock (_stateLock)
        {
            if (_disposed) return;
            if (_scanning)
            {
                _rescanRequested = true;
                return;
            }

            _scanning = true;
            _rescanRequested = false;
            _activeScan = Task.Run(RunScanLoop);
        }
    }

    public string? Resolve(string id)
    {
        if (_disposed || !TryNormalizeId(id, out var normalizedId)) return null;

        var snapshot = Volatile.Read(ref _snapshot);
        if (!snapshot.RelativePathsById.TryGetValue(normalizedId, out var relativePath)) return null;

        return ResolveRelativeSafe(relativePath);
    }

    public byte[]? Art(string id)
    {
        var fullPath = Resolve(id);
        if (fullPath is null) return null;

        try
        {
            using var tagged = OpenReadOnly(fullPath, TagLib.ReadStyle.None);
            return ExtractValidPictureBytes(tagged.Tag?.Pictures) ?? SupplementArt(id);
        }
        catch (Exception ex) when (IsReadableMediaException(ex))
        {
            return null;
        }
    }

    public bool Tags(string id, string name, string artist, string album)
    {
        if (_disposed || !TryNormalizeId(id, out var normalizedId)) return false;

        var cleanName = CleanTag(name, 200);
        if (cleanName.Length == 0) return false;

        var cleanArtists = SplitArtists(artist);
        var cleanAlbum = CleanTag(album, 200);

        if (Resolve(normalizedId) is null) return false;

        lock (_stateLock)
        {
            if (_disposed || !_baseEntries.ContainsKey(normalizedId)) return false;

            var nextOverrides = new Dictionary<string, OverrideEntry>(_overrides, StringComparer.Ordinal)
            {
                [normalizedId] = new OverrideEntry(cleanName, cleanArtists, cleanAlbum)
            };

            try
            {
                WriteJsonAtomic(_overridesPath, nextOverrides);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or NotSupportedException)
            {
                _error = "Failed to save metadata overrides.";
                return false;
            }

            _overrides = nextOverrides;
            Volatile.Write(ref _snapshot, BuildSnapshot(_baseEntries, _overrides));
            return true;
        }
    }

    public Track? Match(MusicParty.MusicApi.Music song)
    {
        if (song is null) return null;

        var songSeconds = song.DurationMs / 1000.0;
        if (!double.IsFinite(songSeconds) || songSeconds <= 0) return null;

        var key = BuildMatchKey(song.Name, song.Artists, song.Album);
        if (key is null) return null;

        var snapshot = Volatile.Read(ref _snapshot);
        if (!snapshot.TracksByMatchKey.TryGetValue(key, out var candidates)) return null;

        Track? best = null;
        foreach (var candidate in candidates)
        {
            if (!double.IsFinite(candidate.Seconds) || candidate.Seconds <= 0) continue;
            if (Math.Abs(candidate.Seconds - songSeconds) > MatchDurationToleranceSeconds + FloatingPointEpsilon) continue;

            if (best is null || IsHigherQuality(candidate, best))
                best = candidate;
        }

        return best is null ? null : best with { Artists = (string[])best.Artists.Clone() };
    }

    public void Dispose()
    {
        Task? activeScan;
        lock (_stateLock)
        {
            if (_disposed) return;
            _disposed = true;
            _rescanRequested = false;
            activeScan = _activeScan;
        }

        if (_watcher is not null)
        {
            try
            {
                _watcher.EnableRaisingEvents = false;
                _watcher.Created -= OnWatcherChanged;
                _watcher.Changed -= OnWatcherChanged;
                _watcher.Deleted -= OnWatcherChanged;
                _watcher.Renamed -= OnWatcherRenamed;
                _watcher.Error -= OnWatcherError;
                _watcher.Dispose();
            }
            catch (Exception ex) when (ex is IOException or ObjectDisposedException or InvalidOperationException)
            {
            }
        }

        try
        {
            _debounceTimer.Dispose();
        }
        catch (ObjectDisposedException)
        {
        }

        try
        {
            _disposeCts.Cancel();
        }
        catch (ObjectDisposedException)
        {
        }

        var completed = true;
        if (activeScan is not null)
        {
            try
            {
                completed = activeScan.Wait(TimeSpan.FromSeconds(5));
            }
            catch (AggregateException)
            {
                completed = true;
            }
        }

        if (completed)
            _disposeCts.Dispose();
    }

    private void RunScanLoop()
    {
        try
        {
            while (!_disposeCts.IsCancellationRequested)
            {
                ExecuteScanOnce(_disposeCts.Token);

                lock (_stateLock)
                {
                    if (_rescanRequested && !_disposeCts.IsCancellationRequested)
                    {
                        _rescanRequested = false;
                        continue;
                    }

                    _scanning = false;
                    _activeScan = null;
                    return;
                }
            }
        }
        catch (OperationCanceledException)
        {
        }
        catch (Exception)
        {
            _error = "Library scan failed.";
        }
        finally
        {
            lock (_stateLock)
            {
                _scanning = false;
                _activeScan = null;
            }
        }
    }

    private void ExecuteScanOnce(CancellationToken cancellationToken)
    {
        var previous = GetBaseEntriesSnapshot();
        var previousByPath = new Dictionary<string, CacheEntry>(StringComparer.FromComparison(PathComparison));
        foreach (var entry in previous.Values)
            previousByPath[entry.RelativePath] = entry;

        if (!Directory.Exists(_root))
        {
            PublishScanResult(new Dictionary<string, CacheEntry>(StringComparer.Ordinal), "Library directory is unavailable.");
            return;
        }

        if (IsReparsePoint(_root))
        {
            PublishScanResult(new Dictionary<string, CacheEntry>(StringComparer.Ordinal), "Library directory cannot be a symbolic link or junction.");
            return;
        }

        var nextEntries = new Dictionary<string, CacheEntry>(StringComparer.Ordinal);
        var skippedAny = false;
        var visitedDirs = new HashSet<string>(StringComparer.FromComparison(PathComparison));
        var pendingDirs = new Stack<DirectoryInfo>();
        pendingDirs.Push(new DirectoryInfo(_root));

        while (pendingDirs.Count > 0)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var dir = pendingDirs.Pop();

            string dirFullPath;
            try
            {
                dirFullPath = Path.TrimEndingDirectorySeparator(Path.GetFullPath(dir.FullName));
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
            {
                skippedAny = true;
                continue;
            }

            if (!visitedDirs.Add(dirFullPath)) continue;
            if (!IsWithinRootOrEqual(dirFullPath, _root) || IsReparsePoint(dirFullPath)) continue;

            IEnumerable<DirectoryInfo> subDirs;
            try
            {
                subDirs = dir.EnumerateDirectories();
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                skippedAny = true;
                continue;
            }

            foreach (var subDir in subDirs)
            {
                try
                {
                    if ((subDir.Attributes & FileAttributes.ReparsePoint) != 0) continue;
                    if (subDir.LinkTarget is not null) continue;
                    var subFullPath = Path.TrimEndingDirectorySeparator(Path.GetFullPath(subDir.FullName));
                    if (!IsWithinRoot(subFullPath, _root)) continue;
                    pendingDirs.Push(subDir);
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
                {
                    skippedAny = true;
                }
            }

            IEnumerable<FileInfo> files;
            try
            {
                files = dir.EnumerateFiles();
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                skippedAny = true;
                continue;
            }

            foreach (var file in files)
            {
                cancellationToken.ThrowIfCancellationRequested();

                try
                {
                    if ((file.Attributes & FileAttributes.ReparsePoint) != 0) continue;
                    if (file.LinkTarget is not null) continue;

                    var extension = Path.GetExtension(file.Name);
                    if (!AllowedExtensions.Contains(extension)) continue;

                    var fullPath = Path.GetFullPath(file.FullName);
                    if (!IsWithinRoot(fullPath, _root) || HasReparseAncestorOrSelf(fullPath)) continue;

                    var relativePath = NormalizeRelativePath(Path.GetRelativePath(_root, fullPath));
                    var id = ComputeTrackId(relativePath);
                    var size = file.Length;
                    var lastWriteTicks = file.LastWriteTimeUtc.Ticks;

                    if (previousByPath.TryGetValue(relativePath, out var cached)
                        && cached.Size == size
                        && cached.LastWriteUtcTicks == lastWriteTicks)
                    {
                        nextEntries[id] = cached;
                        continue;
                    }

                    var added = cached?.Added ?? SafeAddedTime(file);
                    var parsed = ReadCacheEntry(fullPath, relativePath, extension, size, lastWriteTicks, added);
                    if (parsed is not null)
                        nextEntries[id] = parsed;
                    else
                        skippedAny = true;
                }
                catch (OperationCanceledException)
                {
                    throw;
                }
                catch (Exception ex) when (IsReadableMediaException(ex))
                {
                    skippedAny = true;
                }
            }
        }

        string? error = skippedAny ? "Library scan completed with unreadable items skipped." : null;
        try
        {
            var payload = new CacheFile(CacheVersion, nextEntries.Values.ToArray());
            WriteJsonAtomic(_cachePath, payload);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or NotSupportedException)
        {
            error = "Failed to save library cache.";
        }

        PublishScanResult(nextEntries, error);
    }

    private void PublishScanResult(Dictionary<string, CacheEntry> nextEntries, string? error)
    {
        lock (_stateLock)
        {
            if (_disposed) return;
            _baseEntries = nextEntries;
            Volatile.Write(ref _snapshot, BuildSnapshot(_baseEntries, _overrides));
            _error = error;
        }
    }

    private Dictionary<string, CacheEntry> GetBaseEntriesSnapshot()
    {
        lock (_stateLock)
            return new Dictionary<string, CacheEntry>(_baseEntries, StringComparer.Ordinal);
    }

    private FileSystemWatcher? TryCreateWatcher()
    {
        if (!Directory.Exists(_root) || IsReparsePoint(_root)) return null;

        try
        {
            var watcher = new FileSystemWatcher(_root)
            {
                IncludeSubdirectories = true,
                NotifyFilter = NotifyFilters.FileName
                    | NotifyFilters.DirectoryName
                    | NotifyFilters.LastWrite
                    | NotifyFilters.Size
                    | NotifyFilters.CreationTime
            };

            watcher.Created += OnWatcherChanged;
            watcher.Changed += OnWatcherChanged;
            watcher.Deleted += OnWatcherChanged;
            watcher.Renamed += OnWatcherRenamed;
            watcher.Error += OnWatcherError;
            watcher.EnableRaisingEvents = true;
            return watcher;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException or PlatformNotSupportedException)
        {
            _error = "Library watcher could not be started.";
            return null;
        }
    }

    private void OnWatcherChanged(object sender, FileSystemEventArgs e)
    {
        if (ShouldTriggerScan(e.FullPath))
            ScheduleDebouncedScan();
    }

    private void OnWatcherRenamed(object sender, RenamedEventArgs e)
    {
        if (ShouldTriggerScan(e.OldFullPath) || ShouldTriggerScan(e.FullPath))
            ScheduleDebouncedScan();
    }

    private void OnWatcherError(object sender, ErrorEventArgs e)
    {
        ScheduleDebouncedScan();
    }

    private static bool ShouldTriggerScan(string? fullPath)
    {
        if (string.IsNullOrEmpty(fullPath)) return false;

        var ext = Path.GetExtension(fullPath);
        if (string.IsNullOrEmpty(ext)) return true;
        if (AllowedExtensions.Contains(ext)) return true;
        if (string.Equals(ext, ".lrc", StringComparison.OrdinalIgnoreCase)) return true;

        try
        {
            return Directory.Exists(fullPath);
        }
        catch
        {
            return false;
        }
    }

    private void ScheduleDebouncedScan()
    {
        if (_disposed) return;

        try
        {
            _debounceTimer.Change(DebounceDelay, Timeout.InfiniteTimeSpan);
        }
        catch (ObjectDisposedException)
        {
        }
    }

    private CacheEntry? ReadCacheEntry(
        string fullPath,
        string relativePath,
        string extension,
        long size,
        long lastWriteUtcTicks,
        DateTime added)
    {
        using var tagged = OpenReadOnly(fullPath, TagLib.ReadStyle.Average);
        var properties = tagged.Properties;
        if (properties is null
            || (properties.MediaTypes & TagLib.MediaTypes.Audio) == 0
            || (properties.MediaTypes & TagLib.MediaTypes.Video) != 0)
            return null;

        var seconds = properties.Duration > TimeSpan.Zero ? properties.Duration.TotalSeconds : 0;
        if (!double.IsFinite(seconds) || seconds <= 0) return null;

        var tag = tagged.Tag;
        var title = CleanTag(tag?.Title, 200);
        if (title.Length == 0)
            title = CleanTag(Path.GetFileNameWithoutExtension(fullPath), 200);

        var rawArtists = tag?.Performers is { Length: > 0 } performers && performers.Any(a => !string.IsNullOrWhiteSpace(a))
            ? performers
            : tag?.AlbumArtists ?? Array.Empty<string>();
        var artists = rawArtists
            .Select(a => CleanTag(a, 100))
            .Where(a => a.Length > 0)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .Take(MaxArtists)
            .ToArray();

        var lowerExt = extension.ToLowerInvariant();
        var waveInfo = lowerExt == ".wav" ? tagged.GetTag(TagLib.TagTypes.RiffInfo, false) as TagLib.Riff.InfoTag : null;
        var album = CleanTag(tag?.Album ?? waveInfo?.GetValuesAsStrings("IPRD").FirstOrDefault(), 200);
        var year = tag?.Year ?? 0;

        var rate = properties.AudioSampleRate > 0 ? properties.AudioSampleRate : 0;
        var bits = properties.BitsPerSample > 0 ? properties.BitsPerSample : 0;
        var kbps = properties.AudioBitrate > 0
            ? properties.AudioBitrate
            : EstimateKbps(size, seconds);

        var hasCover = ExtractValidPictureBytes(tag?.Pictures) is not null;
        var hasLyrics = !string.IsNullOrWhiteSpace(tag?.Lyrics) || HasSidecarLyrics(fullPath);

        return new CacheEntry(
            relativePath,
            size,
            lastWriteUtcTicks,
            added,
            title,
            artists,
            album,
            year,
            lowerExt.TrimStart('.'),
            rate,
            bits,
            kbps,
            hasCover,
            hasLyrics,
            seconds);
    }

    public LyricCare.Candidate? DetailedLyrics(string id,string? text)
    {
        if(text==null||Resolve(id) is not {} path)return null;
        try{
            var c=new LyricCare(_dataPath).Cached(path);
            return c!=null&&LyricCare.Format(c,double.MaxValue)==text?c:null;
        }catch{return null;}
    }
    public string? Sidecar(string id)
    {
        if(Resolve(id) is not {} path||!HasSidecarLyrics(path))return null;
        var lrc=Path.ChangeExtension(path,".lrc");
        return new FileInfo(lrc).Length<=32000?System.IO.File.ReadAllText(lrc):null;
    }

    private bool HasSidecarLyrics(string audioPath)
    {
        try
        {
            var lrcPath = Path.ChangeExtension(audioPath, ".lrc");
            if (!IsWithinRoot(lrcPath, _root)) return false;
            if (!System.IO.File.Exists(lrcPath) || HasReparseAncestorOrSelf(lrcPath)) return false;
            return new FileInfo(lrcPath).Length > 0;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
        {
            return false;
        }
    }

    private Dictionary<string, CacheEntry> LoadCache()
    {
        var result = new Dictionary<string, CacheEntry>(StringComparer.Ordinal);
        if (!System.IO.File.Exists(_cachePath)) return result;

        try
        {
            var json = System.IO.File.ReadAllText(_cachePath, Encoding.UTF8);
            var payload = JsonSerializer.Deserialize<CacheFile>(json, JsonOptions);
            if (payload is null || payload.Version != CacheVersion || payload.Entries is null) return result;

            foreach (var entry in payload.Entries)
            {
                if (entry is null || !IsValidRelativePath(entry.RelativePath)) continue;
                var normalized = NormalizeRelativePath(entry.RelativePath);
                var id = ComputeTrackId(normalized);
                result[id] = entry with
                {
                    RelativePath = normalized,
                    BaseArtists = entry.BaseArtists ?? Array.Empty<string>(),
                    BaseName = entry.BaseName ?? "",
                    BaseAlbum = entry.BaseAlbum ?? "",
                    Format = entry.Format ?? ""
                };
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException or ArgumentException)
        {
            return new Dictionary<string, CacheEntry>(StringComparer.Ordinal);
        }

        return result;
    }

    private Dictionary<string, OverrideEntry> LoadOverrides()
    {
        var result = new Dictionary<string, OverrideEntry>(StringComparer.Ordinal);
        if (!System.IO.File.Exists(_overridesPath)) return result;

        try
        {
            var json = System.IO.File.ReadAllText(_overridesPath, Encoding.UTF8);
            var loaded = JsonSerializer.Deserialize<Dictionary<string, OverrideEntry>>(json, JsonOptions);
            if (loaded is null) return result;

            foreach (var pair in loaded)
            {
                if (!TryNormalizeId(pair.Key, out var id) || pair.Value is null) continue;
                result[id] = new OverrideEntry(
                    CleanTag(pair.Value.Name, 200),
                    (pair.Value.Artists ?? Array.Empty<string>())
                        .Select(a => CleanTag(a, 100))
                        .Where(a => a.Length > 0)
                        .Distinct(StringComparer.OrdinalIgnoreCase)
                        .Take(MaxArtists)
                        .ToArray(),
                    CleanTag(pair.Value.Album, 200));
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException or ArgumentException)
        {
            return new Dictionary<string, OverrideEntry>(StringComparer.Ordinal);
        }

        return result;
    }

    private LibrarySnapshot BuildSnapshot(
        Dictionary<string, CacheEntry> baseEntries,
        Dictionary<string, OverrideEntry> overrides)
    {
        if (baseEntries.Count == 0) return LibrarySnapshot.Empty;

        var tracks = new List<Track>(baseEntries.Count);
        var relativePathsById = new Dictionary<string, string>(baseEntries.Count, StringComparer.Ordinal);
        var matchBuckets = new Dictionary<string, List<Track>>(StringComparer.Ordinal);

        foreach (var pair in baseEntries)
        {
            var id = pair.Key;
            var entry = pair.Value;
            var hasOverride = overrides.TryGetValue(id, out var over);

            var name = hasOverride && !string.IsNullOrWhiteSpace(over!.Name) ? over.Name : entry.BaseName;
            var artists = hasOverride && over is not null ? over.Artists : entry.BaseArtists;
            var album = hasOverride && over is not null ? over.Album : entry.BaseAlbum;

            var track = new Track(
                id,
                name,
                (string[])artists.Clone(),
                album,
                entry.Year,
                entry.Format,
                entry.Rate,
                entry.Bits,
                entry.Kbps,
                entry.Size,
                entry.Added,
                entry.HasCover,
                entry.HasLyrics,
                entry.Seconds);

            track = track with { Folder = FolderLabel(entry.RelativePath) };
            track = WithSupplement(track,entry);
            tracks.Add(track);
            relativePathsById[id] = entry.RelativePath;

            var matchKey = BuildMatchKey(track.Name, track.Artists, track.Album);
            if (matchKey is not null)
            {
                if (!matchBuckets.TryGetValue(matchKey, out var list))
                {
                    list = new List<Track>();
                    matchBuckets[matchKey] = list;
                }
                list.Add(track);
            }
        }

        tracks.Sort((a, b) =>
        {
            var byName = StringComparer.OrdinalIgnoreCase.Compare(a.Name, b.Name);
            return byName != 0 ? byName : StringComparer.Ordinal.Compare(a.Id, b.Id);
        });

        var tracksByMatchKey = new Dictionary<string, Track[]>(matchBuckets.Count, StringComparer.Ordinal);
        foreach (var pair in matchBuckets)
            tracksByMatchKey[pair.Key] = pair.Value.ToArray();

        return new LibrarySnapshot(tracks.ToArray(), relativePathsById, tracksByMatchKey);
    }

    private static string FolderLabel(string relativePath)
    {
        var normalized = NormalizeRelativePath(relativePath);
        var separator = normalized.LastIndexOf('/');
        return separator <= 0 ? "根目录" : normalized[..separator];
    }

    private string? ResolveRelativeSafe(string relativePath)
    {
        if (!IsValidRelativePath(relativePath)) return null;

        try
        {
            var nativeRelative = relativePath.Replace('/', Path.DirectorySeparatorChar);
            var fullPath = Path.GetFullPath(Path.Combine(_root, nativeRelative));
            if (!IsWithinRoot(fullPath, _root)) return null;
            if (HasReparseAncestorOrSelf(fullPath)) return null;
            if (!System.IO.File.Exists(fullPath)) return null;
            return fullPath;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
        {
            return null;
        }
    }

    private bool HasReparseAncestorOrSelf(string fullPath)
    {
        if (!IsWithinRoot(fullPath, _root)) return true;

        var current = fullPath;
        while (!string.IsNullOrEmpty(current))
        {
            if (!IsWithinRootOrEqual(current, _root)) break;
            if (IsReparsePoint(current)) return true;
            if (string.Equals(current, _root, PathComparison)) break;
            current = Path.GetDirectoryName(current);
        }

        return false;
    }

    private static bool IsReparsePoint(string path)
    {
        try
        {
            var attributes = System.IO.File.GetAttributes(path);
            return (attributes & FileAttributes.ReparsePoint) != 0;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
        {
            return true;
        }
    }

    private static string NormalizeRoot(string root)
    {
        return Path.TrimEndingDirectorySeparator(Path.GetFullPath(root));
    }

    private static bool IsWithinRoot(string candidate, string root)
    {
        if (string.Equals(candidate, root, PathComparison)) return false;
        var rootWithSep = Path.EndsInDirectorySeparator(root) ? root : root + Path.DirectorySeparatorChar;
        return candidate.StartsWith(rootWithSep, PathComparison);
    }

    private static bool IsWithinRootOrEqual(string candidate, string root)
    {
        return string.Equals(candidate, root, PathComparison) || IsWithinRoot(candidate, root);
    }

    private static string NormalizeRelativePath(string relativePath)
    {
        return relativePath.Replace('\\', '/');
    }

    private static bool IsValidRelativePath(string? relativePath)
    {
        if (string.IsNullOrWhiteSpace(relativePath)) return false;
        if (relativePath.IndexOf('\0') >= 0) return false;
        if (relativePath.StartsWith('/') || relativePath.StartsWith('\\')) return false;
        var native = relativePath.Replace('/', Path.DirectorySeparatorChar);
        if (Path.IsPathRooted(native)) return false;
        var segments = relativePath.Split(new[] { '/', '\\' }, StringSplitOptions.None);
        return !segments.Any(s => s == "..");
    }

    private static string ComputeTrackId(string normalizedRelativePath)
    {
        var key = OperatingSystem.IsWindows()
            ? normalizedRelativePath.ToLowerInvariant()
            : normalizedRelativePath;
        var bytes = SHA256.HashData(Encoding.UTF8.GetBytes(key));
        return Convert.ToHexString(bytes).ToLowerInvariant();
    }

    private static bool TryNormalizeId(string? id, out string normalized)
    {
        normalized = "";
        if (string.IsNullOrEmpty(id) || id.Length != 64) return false;

        for (var i = 0; i < id.Length; i++)
        {
            var c = id[i];
            var isHex = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
            if (!isHex) return false;
        }

        normalized = id.ToLowerInvariant();
        return true;
    }

    private static byte[]? ExtractValidPictureBytes(TagLib.IPicture[]? pictures)
    {
        if (pictures is null || pictures.Length == 0) return null;

        foreach (var picture in pictures.OrderBy(p => p is null || p.Type != TagLib.PictureType.FrontCover))
        {
            if (picture?.Data is null) continue;
            var count = picture.Data.Count;
            if (count < 8 || count > MaxCoverBytes) continue;

            var data = picture.Data.Data;
            if (data is null || data.Length < count) continue;

            var span = data.AsSpan(0, count);
            var isPng = span[..8].SequenceEqual(PngSignature);
            var isJpeg = span[0] == 0xFF && span[1] == 0xD8 && span[2] == 0xFF;
            if (!isPng && !isJpeg) continue;

            return data.Length == count ? data : span.ToArray();
        }

        return null;
    }

    private static TagLib.File OpenReadOnly(string fullPath, TagLib.ReadStyle readStyle)
    {
        return TagLib.File.Create(new ReadOnlyFileAbstraction(fullPath), readStyle);
    }

    private static void WriteJsonAtomic<T>(string path, T value)
    {
        var directory = Path.GetDirectoryName(path);
        if (!string.IsNullOrEmpty(directory))
            Directory.CreateDirectory(directory);

        var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            var json = JsonSerializer.Serialize(value, JsonOptions);
            System.IO.File.WriteAllText(temp, json, Encoding.UTF8);
            System.IO.File.Move(temp, path, overwrite: true);
        }
        catch
        {
            try
            {
                if (System.IO.File.Exists(temp))
                    System.IO.File.Delete(temp);
            }
            catch
            {
            }
            throw;
        }
    }

    private static string? BuildMatchKey(string? title, IEnumerable<string>? artists, string? album)
    {
        var normTitle = NormalizeText(title);
        var normAlbum = NormalizeText(album);
        var normArtists = NormalizeArtists(artists);

        if (normTitle.Length == 0 || normAlbum.Length == 0 || normArtists.Length == 0)
            return null;

        return string.Join("\u001f", normTitle, normAlbum, normArtists);
    }

    private static string NormalizeText(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return "";
        var normalized = value.Normalize(NormalizationForm.FormKC).Trim().ToLowerInvariant();
        return WhitespaceRegex.Replace(normalized, " ");
    }

    private static string NormalizeArtists(IEnumerable<string>? artists)
    {
        if (artists is null) return "";

        var parts = artists
            .Select(NormalizeText)
            .Where(a => a.Length > 0)
            .SelectMany(a => ArtistSplitRegex.Split(a))
            .Select(a => a.Trim())
            .Where(a => a.Length > 0)
            .Distinct(StringComparer.Ordinal)
            .OrderBy(a => a, StringComparer.Ordinal)
            .ToArray();

        return parts.Length == 0 ? "" : string.Join("\u001e", parts);
    }

    private static string[] SplitArtists(string? artist)
    {
        var cleaned = CleanTag(artist, 400);
        if (cleaned.Length == 0) return Array.Empty<string>();

        return ArtistSplitRegex.Split(cleaned)
            .Select(a => CleanTag(a, 100))
            .Where(a => a.Length > 0)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .Take(MaxArtists)
            .ToArray();
    }

    private static string CleanTag(string? value, int maxLength)
    {
        if (string.IsNullOrEmpty(value)) return "";
        return string.Concat(value.Take(maxLength).Select(c => char.IsControl(c) ? ' ' : c)).Trim();
    }

    private static int EstimateKbps(long size, double seconds)
    {
        if (size <= 0 || !double.IsFinite(seconds) || seconds <= 0) return 0;
        var estimated = size * 8.0 / 1000.0 / seconds;
        if (!double.IsFinite(estimated) || estimated <= 0) return 0;
        return estimated >= int.MaxValue ? int.MaxValue : (int)Math.Round(estimated);
    }

    private static DateTime SafeAddedTime(FileInfo file)
    {
        var created = file.CreationTimeUtc;
        if (created > DateTime.UnixEpoch && created <= DateTime.UtcNow.AddDays(1))
            return created;
        var modified = file.LastWriteTimeUtc;
        return modified > DateTime.UnixEpoch ? modified : DateTime.UtcNow;
    }

    private static bool IsHigherQuality(Track candidate, Track current)
    {
        var candLossless = LosslessRank(candidate.Format);
        var currLossless = LosslessRank(current.Format);
        if (candLossless != currLossless) return candLossless > currLossless;

        if (candidate.Bits != current.Bits) return candidate.Bits > current.Bits;
        if (candidate.Rate != current.Rate) return candidate.Rate > current.Rate;

        if (candLossless == 1)
        {
            var candFmt = FormatTieRank(candidate.Format);
            var currFmt = FormatTieRank(current.Format);
            if (candFmt != currFmt) return candFmt > currFmt;
            if (candidate.Kbps != current.Kbps) return candidate.Kbps > current.Kbps;
        }
        else
        {
            if (candidate.Kbps != current.Kbps) return candidate.Kbps > current.Kbps;
            var candFmt = FormatTieRank(candidate.Format);
            var currFmt = FormatTieRank(current.Format);
            if (candFmt != currFmt) return candFmt > currFmt;
        }

        if (candidate.Size != current.Size) return candidate.Size > current.Size;
        return StringComparer.Ordinal.Compare(candidate.Id, current.Id) < 0;
    }

    private static int LosslessRank(string format) =>
        format is "flac" or "wav" ? 1 : 0;

    private static int FormatTieRank(string format) => format switch
    {
        "flac" => 6,
        "wav" => 5,
        "opus" => 4,
        "m4a" => 3,
        "ogg" => 2,
        "mp3" => 1,
        _ => 0
    };

    private static bool IsReadableMediaException(Exception ex) =>
        ex is TagLib.CorruptFileException
            or TagLib.UnsupportedFormatException
            or IOException
            or UnauthorizedAccessException
            or ArgumentException
            or OverflowException
            or EndOfStreamException
            or IndexOutOfRangeException
            or NotSupportedException;

    private sealed record CacheFile(int Version, CacheEntry[] Entries);

    private sealed record CacheEntry(
        string RelativePath,
        long Size,
        long LastWriteUtcTicks,
        DateTime Added,
        string BaseName,
        string[] BaseArtists,
        string BaseAlbum,
        uint Year,
        string Format,
        int Rate,
        int Bits,
        int Kbps,
        bool HasCover,
        bool HasLyrics,
        double Seconds);

    private sealed record OverrideEntry(string Name, string[] Artists, string Album);

    private sealed class LibrarySnapshot
    {
        public static readonly LibrarySnapshot Empty = new(
            Array.Empty<Track>(),
            new Dictionary<string, string>(StringComparer.Ordinal),
            new Dictionary<string, Track[]>(StringComparer.Ordinal));

        public LibrarySnapshot(
            Track[] tracks,
            Dictionary<string, string> relativePathsById,
            Dictionary<string, Track[]> tracksByMatchKey)
        {
            Tracks = tracks;
            RelativePathsById = relativePathsById;
            TracksByMatchKey = tracksByMatchKey;
        }

        public Track[] Tracks { get; }
        public Dictionary<string, string> RelativePathsById { get; }
        public Dictionary<string, Track[]> TracksByMatchKey { get; }
    }

    private sealed class ReadOnlyFileAbstraction : TagLib.File.IFileAbstraction
    {
        private readonly string _path;

        public ReadOnlyFileAbstraction(string path)
        {
            _path = path;
        }

        public string Name => _path;

        public Stream ReadStream => new FileStream(
            _path,
            FileMode.Open,
            FileAccess.Read,
            FileShare.ReadWrite | FileShare.Delete);

        public Stream WriteStream => throw new NotSupportedException("LibraryIndex opens media files read-only.");

        public void CloseStream(Stream stream)
        {
            stream.Dispose();
        }
    }
}
