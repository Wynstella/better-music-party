using System.Globalization;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace MusicParty;

/// <summary>
/// Periodically creates atomic daily backups of allowlisted MusicParty state files
/// using China Standard Time (UTC+8) day boundaries.
/// </summary>
public sealed class DailyBackup : BackgroundService
{
    private const string DayFormat = "yyyy-MM-dd";
    private const string CompletionMarkerFileName = ".musicparty-backup-complete";
    private const int RetentionDays = 30;
    private static readonly TimeSpan ChinaOffset = TimeSpan.FromHours(8);
    private static readonly TimeSpan CheckInterval = TimeSpan.FromHours(1);

    private static readonly string[] AllowedRootFiles =
    {
        "users.dat",
        "listening-totals.json",
        "room-reports.json", "listening-journal.json",
        "download-history.json",
        "playback-history.json",
        "studio.json",
        "library-overrides.json",
        "download-catalog.json",
        "room-state.json",
        "download-jobs.json",
    };

    private readonly IConfiguration _config;
    private readonly ILogger<DailyBackup> _logger;

    public DailyBackup(IConfiguration config, ILogger<DailyBackup> logger)
    {
        ArgumentNullException.ThrowIfNull(config);
        ArgumentNullException.ThrowIfNull(logger);
        _config = config;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        RunSafely(stoppingToken);

        using var timer = new PeriodicTimer(CheckInterval);
        while (await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false))
        {
            RunSafely(stoppingToken);
        }
    }

    /// <summary>
    /// Runs a single idempotent daily backup and retention pass for the China calendar day of <paramref name="now"/>.
    /// </summary>
    public static void Run(string root, DateTimeOffset now)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(root);

        var rootFullPath = Path.GetFullPath(root);
        if (!Directory.Exists(rootFullPath))
        {
            return;
        }

        var chinaDay = GetChinaDay(now);
        var dayName = chinaDay.ToString(DayFormat, CultureInfo.InvariantCulture);
        var backupsDir = Path.Combine(rootFullPath, "backups");
        var backupsDirInfo = new DirectoryInfo(backupsDir);

        if (File.Exists(backupsDir))
        {
            throw new IOException("Backup root path is blocked by a file.");
        }

        if (backupsDirInfo.Exists)
        {
            if (IsReparsePoint(backupsDirInfo))
            {
                throw new IOException("Backup root directory cannot be a link.");
            }

            var existingTargetPath = Path.Combine(backupsDir, dayName);
            if (File.Exists(existingTargetPath))
            {
                throw new IOException("Daily backup target path is blocked by a file.");
            }

            var existingTargetInfo = new DirectoryInfo(existingTargetPath);
            if (existingTargetInfo.Exists)
            {
                if (IsReparsePoint(existingTargetInfo))
                {
                    throw new IOException("Daily backup target cannot be a link.");
                }

                // Never overwrite an already-present dated backup directory.
                PruneExpiredBackups(backupsDirInfo, chinaDay);
                return;
            }
        }

        var sources = CollectAllowlistedSources(rootFullPath);
        if (sources.Count == 0)
        {
            if (backupsDirInfo.Exists)
            {
                PruneExpiredBackups(backupsDirInfo, chinaDay);
            }

            return;
        }

        Directory.CreateDirectory(backupsDir);
        backupsDirInfo.Refresh();
        if (IsReparsePoint(backupsDirInfo))
        {
            throw new IOException("Backup root directory cannot be a link.");
        }

        var targetDir = Path.Combine(backupsDir, dayName);
        var stagingDir = Path.Combine(backupsDir, $".staging-{dayName}-{Guid.NewGuid():N}");
        Directory.CreateDirectory(stagingDir);

        try
        {
            foreach (var (sourcePath, relativePath) in sources)
            {
                var sourceInfo = new FileInfo(sourcePath);
                if (!sourceInfo.Exists || IsReparsePoint(sourceInfo))
                {
                    throw new IOException($"Allowlisted source '{relativePath}' is unavailable or a link.");
                }

                var destPath = Path.Combine(stagingDir, relativePath);
                var destParent = Path.GetDirectoryName(destPath);
                if (!string.IsNullOrEmpty(destParent))
                {
                    Directory.CreateDirectory(destParent);
                }

                CopyFile(sourcePath, destPath);
            }

            var markerPath = Path.Combine(stagingDir, CompletionMarkerFileName);
            WriteMarker(markerPath, dayName);

            var targetInfo = new DirectoryInfo(targetDir);
            if (targetInfo.Exists)
            {
                if (IsReparsePoint(targetInfo))
                {
                    throw new IOException("Daily backup target cannot be a link.");
                }

                return;
            }

            Directory.Move(stagingDir, targetDir);
        }
        finally
        {
            TryDeleteStagingDirectory(stagingDir);
        }

        PruneExpiredBackups(backupsDirInfo, chinaDay);
    }

    private void RunSafely(CancellationToken stoppingToken)
    {
        if (stoppingToken.IsCancellationRequested)
        {
            return;
        }

        try
        {
            var root = ResolveDataRoot(_config);
            Run(root, DateTimeOffset.UtcNow);
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            _logger.LogError(
                "Daily backup failed ({ErrorType}): {Message}",
                ex.GetType().Name,
                SanitizeLogMessage(ex.Message));
        }
    }

    private static string ResolveDataRoot(IConfiguration config)
    {
        var configured = config["DataPath"];
        if (!string.IsNullOrWhiteSpace(configured))
        {
            return configured.Trim();
        }

        return Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "MusicParty");
    }

    private static DateOnly GetChinaDay(DateTimeOffset now)
    {
        var chinaNow = now.ToOffset(ChinaOffset);
        return DateOnly.FromDateTime(chinaNow.DateTime);
    }

    private static List<(string SourcePath, string RelativePath)> CollectAllowlistedSources(string rootFullPath)
    {
        var results = new List<(string SourcePath, string RelativePath)>();

        foreach (var fileName in AllowedRootFiles)
        {
            var candidate = Path.Combine(rootFullPath, fileName);
            var fileInfo = new FileInfo(candidate);
            if (fileInfo.Exists && !IsReparsePoint(fileInfo))
            {
                results.Add((candidate, fileName));
            }
        }

        var calendar=new DirectoryInfo(Path.Combine(rootFullPath,"listening-calendar"));
        if(calendar.Exists&&!IsReparsePoint(calendar))
            foreach(var f in calendar.EnumerateFiles("????-??-??.json"))
                if(!IsReparsePoint(f)&&DateOnly.TryParseExact(Path.GetFileNameWithoutExtension(f.Name),"yyyy-MM-dd",out _))
                    results.Add((f.FullName,Path.Combine("listening-calendar",f.Name)));
        var keysDirPath = Path.Combine(rootFullPath, "keys");
        var keysDirInfo = new DirectoryInfo(keysDirPath);
        if (keysDirInfo.Exists && !IsReparsePoint(keysDirInfo))
        {
            var options = new EnumerationOptions
            {
                AttributesToSkip = 0,
                IgnoreInaccessible = false,
                RecurseSubdirectories = false,
            };

            foreach (var keyFile in keysDirInfo.EnumerateFiles("key-*.xml", options))
            {
                if (!IsReparsePoint(keyFile))
                {
                    results.Add((keyFile.FullName, Path.Combine("keys", keyFile.Name)));
                }
            }
        }

        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if (string.Equals(rootFullPath, Path.Combine(local,"MusicParty"), StringComparison.OrdinalIgnoreCase))
        {
            var launcher = new DirectoryInfo(Path.Combine(local,"MusicPartyLauncher"));
            var settings = new FileInfo(Path.Combine(launcher.FullName,"settings.json"));
            if (launcher.Exists && !IsReparsePoint(launcher) && settings.Exists && !IsReparsePoint(settings))
                results.Add((settings.FullName, "launcher-settings.json"));
        }
        return results;
    }

    private static void CopyFile(string sourcePath, string destPath)
    {
        using var sourceStream = new FileStream(
            sourcePath,
            FileMode.Open,
            FileAccess.Read,
            FileShare.ReadWrite | FileShare.Delete);
        using var destStream = new FileStream(
            destPath,
            FileMode.CreateNew,
            FileAccess.Write,
            FileShare.None);

        sourceStream.CopyTo(destStream);
        destStream.Flush(flushToDisk: true);
    }

    private static void WriteMarker(string markerPath, string dayName)
    {
        using var stream = new FileStream(
            markerPath,
            FileMode.CreateNew,
            FileAccess.Write,
            FileShare.None);
        using var writer = new StreamWriter(stream);
        writer.WriteLine(dayName);
        writer.Flush();
        stream.Flush(flushToDisk: true);
    }

    private static void PruneExpiredBackups(DirectoryInfo backupsDirInfo, DateOnly today)
    {
        backupsDirInfo.Refresh();
        if (!backupsDirInfo.Exists || IsReparsePoint(backupsDirInfo))
        {
            return;
        }

        var cutoff = today.AddDays(1 - RetentionDays);
        var options = new EnumerationOptions
        {
            AttributesToSkip = 0,
            IgnoreInaccessible = false,
            RecurseSubdirectories = false,
        };

        foreach (var dir in backupsDirInfo.EnumerateDirectories("*", options))
        {
            if (IsReparsePoint(dir))
            {
                continue;
            }

            if (dir.Name.Length != DayFormat.Length ||
                !DateOnly.TryParseExact(
                    dir.Name,
                    DayFormat,
                    CultureInfo.InvariantCulture,
                    DateTimeStyles.None,
                    out var dirDate))
            {
                continue;
            }

            if (dirDate >= cutoff)
            {
                continue;
            }

            var markerInfo = new FileInfo(Path.Combine(dir.FullName, CompletionMarkerFileName));
            if (!markerInfo.Exists || IsReparsePoint(markerInfo))
            {
                continue;
            }

            if (File.ReadAllText(markerInfo.FullName).Trim() != dir.Name || ContainsReparsePoint(dir))
            {
                continue;
            }

            Directory.Delete(dir.FullName, recursive: true);
        }
    }

    private static bool ContainsReparsePoint(DirectoryInfo rootDir)
    {
        var options = new EnumerationOptions
        {
            AttributesToSkip = 0,
            IgnoreInaccessible = false,
            RecurseSubdirectories = true,
        };

        foreach (var entry in rootDir.EnumerateFileSystemInfos("*", options))
        {
            if (IsReparsePoint(entry))
            {
                return true;
            }
        }

        return false;
    }

    private static bool IsReparsePoint(FileSystemInfo info)
        => info.Exists && ((info.Attributes & FileAttributes.ReparsePoint) != 0 || info.LinkTarget is not null);

    private static void TryDeleteStagingDirectory(string stagingDir)
    {
        try
        {
            var info = new DirectoryInfo(stagingDir);
            if (info.Exists && !IsReparsePoint(info))
            {
                Directory.Delete(stagingDir, recursive: true);
            }
        }
        catch
        {
            // Best-effort cleanup of abandoned staging directory.
        }
    }

    private static string SanitizeLogMessage(string? message)
    {
        if (string.IsNullOrWhiteSpace(message))
        {
            return "Unknown error";
        }

        var cleaned = message.Replace('\r', ' ').Replace('\n', ' ').Trim();
        return cleaned.Length <= 240 ? cleaned : cleaned[..240];
    }
}
