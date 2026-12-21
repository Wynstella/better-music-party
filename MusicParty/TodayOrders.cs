using System.Text.Json;

namespace MusicParty;

public sealed class TodayOrders
{
    private readonly string path;
    private readonly Func<DateTimeOffset>? clock;
    public TodayOrders(string path, Func<DateTimeOffset>? clock = null) { this.path=path; this.clock=clock; }
    public record State(string Day, string[] Keys);
    private readonly object gate = new();
    private readonly HashSet<string> keys = new(StringComparer.Ordinal);
    private string day = "";
    private void Refresh()
    {
        var now = (clock?.Invoke() ?? DateTimeOffset.UtcNow).ToOffset(TimeSpan.FromHours(8)).ToString("yyyy-MM-dd");
        if (day == now) return;
        keys.Clear();
        if (day == "" && File.Exists(path))
        {
            var state = JsonSerializer.Deserialize<State>(File.ReadAllText(path));
            if (state?.Day == now && state.Keys != null) keys.UnionWith(state.Keys);
        }
        day = now;
    }
    public State Snapshot()
    {
        lock(gate) { Refresh(); return new(day,keys.ToArray()); }
    }
    public State Add(string service,string id,string? libraryId=null)
    {
        lock(gate)
        {
            Refresh();
            var changed = keys.Add(service+"/"+id);
            if(libraryId != null) changed |= keys.Add("Library/"+libraryId);
            var state = new State(day,keys.ToArray());
            if (changed) {
                Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);
                File.WriteAllText(path+".tmp",JsonSerializer.Serialize(state));
                File.Move(path+".tmp",path,true);
            }
            return state;
        }
    }
}
