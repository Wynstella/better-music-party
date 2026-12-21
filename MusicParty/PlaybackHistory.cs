using System.Text.Json;
using MusicParty.MusicApi;

namespace MusicParty;

public record PlayedSong(string PlaybackId, Music Music, string ServiceName, string EnqueuerName, DateTimeOffset PlayedAt, DateTimeOffset? CompletedAt = null, double? HeardSeconds = null, string[]? Listeners = null, bool? Skipped = null);
public record PlaybackHistoryState(long Revision, PlayedSong[] Entries);

// Keep metadata only: signed audio URLs and account credentials never enter the history file.
public sealed class PlaybackHistory
{
    public const int Limit = 200;
    private readonly string _path;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly List<PlayedSong> _entries = new();
    private long _revision;
    private readonly Func<DateTimeOffset> _clock;
    private DateTime _day;
    private bool _dirty;
    private readonly string _archive;
    private static string DateKey(PlayedSong song) => BeijingDay(song.PlayedAt).ToString("yyyy-MM-dd");
    private string FileFor(string day) => Path.Combine(_archive,day+".json");
    public PlayedSong[] Day(string day)
    {
        if (!DateOnly.TryParseExact(day,"yyyy-MM-dd",out _)) return Array.Empty<PlayedSong>();
        var path=FileFor(day);
        return File.Exists(path) ? JsonSerializer.Deserialize<PlayedSong[]>(File.ReadAllBytes(path)) ?? Array.Empty<PlayedSong>() : Array.Empty<PlayedSong>();
    }
    public Dictionary<string,int> Calendar(int year) => Directory.Exists(_archive)
        ? Directory.EnumerateFiles(_archive,$"{year:D4}-??-??.json").Select(x=>Path.GetFileNameWithoutExtension(x)).ToDictionary(x=>x,x=>Day(x).Length) : new();
    public IEnumerable<PlayedSong> ForSong(string id) => Directory.Exists(_archive)
        ? Directory.EnumerateFiles(_archive,"????-??-??.json").SelectMany(file=>Day(Path.GetFileNameWithoutExtension(file))).Where(x=>x.ServiceName=="NeteaseCloudMusic" && x.Music.Id==id) : Enumerable.Empty<PlayedSong>();
    private void Archive(IEnumerable<PlayedSong> songs)
    {
        foreach(var group in songs.GroupBy(DateKey))
        {
            var existing=Day(group.Key);
            var merged=existing.Concat(group).DistinctBy(x=>x.PlaybackId).OrderByDescending(x=>x.PlayedAt).ToArray();
            if (merged.Length!=existing.Length) StateFiles.Write(FileFor(group.Key),JsonSerializer.SerializeToUtf8Bytes(merged));
        }
    }
    private void ImportBackups(string root)
    {
        var dirs=new List<string>{Path.Combine(root,"backups")};
        if(Path.GetFullPath(root)==Path.GetFullPath(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"MusicParty"))) dirs.Add(root+"-backups");
        foreach(var folder in dirs.Where(Directory.Exists))
        foreach(var sub in Directory.GetDirectories(folder).OrderByDescending(x=>x))
        {
            if((File.GetAttributes(sub)&FileAttributes.ReparsePoint)!=0)continue;
            var previous=Path.Combine(sub,"listening-calendar");
            if(Directory.Exists(previous)&&(File.GetAttributes(previous)&FileAttributes.ReparsePoint)==0)
                foreach(var backup in Directory.EnumerateFiles(previous,"????-??-??.json"))
                    if(!File.Exists(Path.Combine(_archive,Path.GetFileName(backup)))&&(File.GetAttributes(backup)&FileAttributes.ReparsePoint)==0)
                        try{Archive(JsonSerializer.Deserialize<PlayedSong[]>(File.ReadAllBytes(backup))??Array.Empty<PlayedSong>());}
                        catch(Exception ex)when(ex is IOException or JsonException or UnauthorizedAccessException){Console.Error.WriteLine("日历副本读取失败");}
            var file=Path.Combine(sub,"playback-history.json");
            if(!File.Exists(file)) continue;
            try { Archive(JsonSerializer.Deserialize<PlayedSong[]>(File.ReadAllBytes(file)) ?? Array.Empty<PlayedSong>()); }
            catch(Exception ex) when(ex is IOException or JsonException or UnauthorizedAccessException) { Console.Error.WriteLine("历史备份导入失败 "+Path.GetFileName(sub)); }
        }
    }
    private static DateTime BeijingDay(DateTimeOffset instant) => instant.ToOffset(TimeSpan.FromHours(8)).Date;

    public PlaybackHistory(string path, Func<DateTimeOffset>? clock = null)
    {
        _path = path;
        var root=Path.GetDirectoryName(Path.GetFullPath(path))!;
        _archive=Path.Combine(root,"listening-calendar");
        if(Path.GetFileName(path)=="playback-history.json") ImportBackups(root);
        _clock = clock ?? (() => DateTimeOffset.UtcNow);
        _day = BeijingDay(_clock());
        if (!File.Exists(path)) return;
        var saved = JsonSerializer.Deserialize<PlayedSong[]>(File.ReadAllText(path));
        if (saved is not null)
        {
            Archive(saved);
            _entries.AddRange(saved.Where(song => BeijingDay(song.CompletedAt ?? song.PlayedAt) == _day).Take(Limit));
            _dirty = _entries.Count != saved.Length;
        }
    }

    private void RollDay()
    {
        var day = BeijingDay(_clock());
        if (day == _day) return;
        _day = day;
        _entries.Clear();
        _revision++;
        _dirty = true;
    }

    private async Task Save()
    {
        if (!_dirty) return;
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(_path))!);
        await File.WriteAllTextAsync(_path + ".tmp", JsonSerializer.Serialize(_entries));
        File.Move(_path + ".tmp", _path, true);
        _dirty = false;
    }

    public async Task<PlaybackHistoryState> Snapshot()
    {
        await _gate.WaitAsync();
        try { RollDay(); return new(_revision, _entries.ToArray()); }
        finally { _gate.Release(); }
    }

    public async Task<PlaybackHistoryState> Maintain()
    {
        await _gate.WaitAsync();
        try { RollDay(); await Save(); return new(_revision, _entries.ToArray()); }
        finally { _gate.Release(); }
    }

    public async Task<PlaybackHistoryState> Add(PlayedSong entry)
    {
        await _gate.WaitAsync();
        try
        {
            RollDay();
            entry = entry with { CompletedAt = entry.CompletedAt ?? _clock() };
            Archive(new[]{ entry });
            if (BeijingDay(entry.CompletedAt.Value) == _day && !_entries.Any(song => song.PlaybackId == entry.PlaybackId))
            {
                _entries.Insert(0, entry);
                if (_entries.Count > Limit) _entries.RemoveRange(Limit, _entries.Count - Limit);
                _revision++;
                _dirty = true;
            }
            await Save();
            return new(_revision, _entries.ToArray());
        }
        finally { _gate.Release(); }
    }
}
