using System.Text.Json;
using System.Text.RegularExpressions;
using MusicParty.MusicApi;

namespace MusicParty;

public sealed class DownloadLibrary
{
    public record Track(string Name, string[] Artists, string Album);
    public record Snapshot(string[] Ids, Track[] Tracks);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly string historyPath;
    private readonly string catalogPath;
    private readonly Dictionary<string,Track> catalog;
    public void RecordTrack(Music song){
        lock(history){
            catalog[song.Id]=new Track(song.Name,song.Artists,song.Album);
            StateFiles.Write(catalogPath,JsonSerializer.SerializeToUtf8Bytes(catalog,Json));
        }
    }
    public Track[] Known(){lock(history)return imported.Tracks.Concat(catalog.Values).DistinctBy(t=>Key(t.Name,t.Artists,t.Album)).ToArray();}
    private readonly HashSet<string> history;
    private readonly Snapshot imported;
    private readonly HashSet<string> keys;
    private readonly HashSet<string> importedIds;
    public SemaphoreSlim DownloadGate { get; } = new(1, 1);

    public DownloadLibrary(string directory)
    {
        catalogPath=Path.Combine(directory,"download-catalog.json");
        catalog=File.Exists(catalogPath)?JsonSerializer.Deserialize<Dictionary<string,Track>>(File.ReadAllBytes(catalogPath),Json)??new():new();
        historyPath = Path.Combine(directory, "download-history.json");
        var importPath = Path.Combine(directory, "download-import.json");
        imported = File.Exists(importPath) ? JsonSerializer.Deserialize<Snapshot>(File.ReadAllText(importPath), Json)! : new(Array.Empty<string>(), Array.Empty<Track>());
        history = File.Exists(historyPath) ? JsonSerializer.Deserialize<HashSet<string>>(File.ReadAllText(historyPath), Json)! : new();
        importedIds = imported.Ids.ToHashSet();
        keys = imported.Tracks.Select(t => Key(t.Name, t.Artists, t.Album)).ToHashSet();
    }

    private static string Key(string title, IEnumerable<string> artists, string album)
    {
        static string Norm(string text) => Regex.Replace(text.Normalize(System.Text.NormalizationForm.FormKC).Trim().ToLowerInvariant(), @"\s+", " ");
        var names = artists.SelectMany(a => Regex.Split(Norm(a), @"\s+&\s+|\s+/\s+|\s*;\s*")).Select(a => a.Trim()).Where(a => a.Length > 0).OrderBy(a => a, StringComparer.Ordinal);
        return string.Join("\u001f", Norm(title), Norm(album), string.Join("\u001e", names));
    }
    public bool Contains(string id) { lock (history) return importedIds.Contains(id) || history.Contains(id); }
    public bool Matches(Music song) => keys.Contains(Key(song.Name, song.Artists, song.Album));
    public Snapshot Read() { lock (history) return new(importedIds.Union(history).ToArray(), imported.Tracks); }
    public void Remember(IEnumerable<string> ids)
    {
        lock (history)
        {
            var next = history.Union(ids).ToHashSet();
            if (next.Count == history.Count) return;
            var temporary = historyPath + ".tmp";
            File.WriteAllText(temporary, JsonSerializer.Serialize(next, Json));
            File.Move(temporary, historyPath, true);
            history.UnionWith(next);
        }
    }
}
