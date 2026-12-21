using System.Text.Json;
using MusicParty.MusicApi;

namespace MusicParty;

public sealed partial class ListeningReports
{
    public sealed class Month
    {
        public Dictionary<string,double> Time { get; set; } = new();
        public Dictionary<string,double> Together { get; set; } = new();
        public Dictionary<string,string[]> Performers {get;set;}=new();
        public Dictionary<string,List<string>> Requests { get; set; } = new();
        public Dictionary<string,double> Orders { get; set; } = new();
        public Dictionary<string,double> Artists { get; set; } = new();
        public Dictionary<string,HashSet<string>> Likes { get; set; } = new();
        public Dictionary<string,string> Titles { get; set; } = new();
    }
    private sealed record Interval(string Playback, double Start, double End);
    private readonly object _gate = new();
    private readonly string _path;
    private readonly Dictionary<string,Month> _months;
    private readonly Dictionary<string,string> _names = new();
    private readonly Dictionary<string,List<Interval>> _recent = new();
    private bool _dirty;
    private static string Period => DateTimeOffset.UtcNow.ToOffset(TimeSpan.FromHours(8)).ToString("yyyy-MM");
    public ListeningReports(string folder)
    {
        _path = Path.Combine(folder,"room-reports.json");
        LoadBook();
        _months = new();
        try
        {
            if (File.Exists(_path))
            {
                var state = JsonSerializer.Deserialize<State>(File.ReadAllText(_path));
                if (state != null) { _months = state.Months; _names = state.Names; }
            }
        }
        catch (JsonException) { File.Move(_path, _path + ".invalid-" + Guid.NewGuid()); }
    }
    private record State(Dictionary<string,Month> Months, Dictionary<string,string> Names);
    private Month Current()
    {
        _dirty = true;
        var key = Period;
        if (!_months.TryGetValue(key, out var month)) _months[key] = month = new();
        return month;
    }
    private static void Add(Dictionary<string,double> map, string key, double n = 1) => map[key] = map.GetValueOrDefault(key) + n;
    private readonly Dictionary<string, Dictionary<string,(string Name,double Seconds)>> _heard = new();
    private readonly Dictionary<string,List<(double start,double end)>> _intervals=new();
    public (double seconds,string[] names) Finish(string playback)
    {
        lock(_gate)
        {
            if(!_heard.Remove(playback,out var heard)) return (0,Array.Empty<string>());
            double total=0,through=double.NegativeInfinity;
            if(_intervals.Remove(playback,out var spans))
                foreach(var span in spans.OrderBy(i=>i.start)){
                    total+=Math.Max(0,span.end-Math.Max(through,span.start));
                    through=Math.Max(through,span.end);
                }
            return (Math.Round(total,1),heard.Values.Select(v=>v.Name).Distinct().ToArray());
        }
    }
    public object Affinity(string[] me, IEnumerable<(string[] ids,string name)> others)
    {
        lock (_gate)
        {
            var months=_months.OrderByDescending(x=>x.Key).Take(3).Select(x=>x.Value).ToArray();
            HashSet<string> Songs(string[] ids)=>months.SelectMany(m=>ids.SelectMany(id=>m.Requests.GetValueOrDefault(id)??new List<string>()).Concat(m.Likes.Where(l=>l.Key.StartsWith("NeteaseCloudMusic/") && l.Value.Any(ids.Contains)).Select(l=>l.Key.Split('/').Last()))).ToHashSet();
            var mine=Songs(me);
            return others.Where(o=>!o.ids.Intersect(me).Any()).Select(o=>{
                var theirs=Songs(o.ids);var count=mine.Intersect(theirs).Count();
                IEnumerable<string> Names(HashSet<string> songs)=>months.SelectMany(m=>m.Performers.Where(x=>songs.Contains(x.Key)).SelectMany(x=>x.Value));
                var songs=mine.Intersect(theirs).Take(6).Select(id=>new{id,title=months.Select(m=>m.Titles.GetValueOrDefault("NeteaseCloudMusic/"+id)).FirstOrDefault(t=>t!=null)??"歌曲 "+id}).ToArray();
                var artists=Names(mine).Intersect(Names(theirs),StringComparer.OrdinalIgnoreCase).Take(8).ToArray();
                return new {o.name,count,total=mine.Union(theirs).Count(),songs,artists};
            }).ToArray();
        }
    }
    public void Credit(string user, string name, string playback, double start, double end)
    {
        lock (_gate)
        {
            if(!_heard.TryGetValue(playback,out var records)) {
                if(_heard.Count>=20){var old=_heard.Keys.First();_heard.Remove(old);_intervals.Remove(old);}
                _heard[playback]=records=new();_intervals[playback]=new();
            }
            _intervals[playback].Add((start,end));
            records[user]=(name,records.GetValueOrDefault(user).Seconds+Math.Max(0,end-start));
            var month = Current();
            _names[user] = name;
            Add(month.Time, user, end-start);
            if(_book.Plays.TryGetValue(playback,out var song)){Add(song.Time,user,end-start);_changed=true;}
            foreach (var (id, spans) in _recent.ToArray())
            {
                spans.RemoveAll(x => x.End < end-10);
                if (spans.Count == 0) _recent.Remove(id);
                if (id == user) continue;
                foreach (var span in spans.Where(x => x.Playback == playback))
                {
                    var overlap = Math.Min(span.End,end) - Math.Max(span.Start,start);
                    if (overlap <= 0) continue;
                    if(song!=null){Add(song.Pairs,user+"/"+id,overlap);Add(song.Pairs,id+"/"+user,overlap);}
                    Add(month.Together,user + "/" + id,overlap);
                    Add(month.Together,id + "/" + user,overlap);
                }
            }
            if (!_recent.ContainsKey(user)) _recent[user] = new();
            _recent[user].Add(new(playback,start,end));
        }
    }
    public string[] RadioSeeds(string[][] members)
    {
        lock (_gate)
        {
            var recent = _months.OrderByDescending(m=>m.Key).Take(3).Select(x=>x.Value).ToArray();
            var pools = members.Where(ids=>ids.Length>0).DistinctBy(ids=>ids[0]).OrderBy(_=>Random.Shared.Next())
                .Select(ids => recent.SelectMany(m => m.Likes.Where(l=>l.Key.StartsWith("NeteaseCloudMusic/") && ids.Any(l.Value.Contains))
                    .Select(l=>l.Key.Split('/')[1]).Reverse().Take(10)
                    .Concat(ids.SelectMany(id=>m.Requests.GetValueOrDefault(id) ?? new List<string>()).Take(10)))
                    .Where(id=>id.Length is >0 and <=20 && id.All(char.IsAsciiDigit)).Distinct()
                    .OrderBy(_=>Random.Shared.Next()).Take(10).ToArray()).ToArray();
            return Enumerable.Range(0,10).SelectMany(i=>pools.Where(p=>p.Length>i).Select(p=>p[i])).Distinct().ToArray();
        }
    }
    public void Order(string user,string name,Music song,string service="")
    {
        lock (_gate)
        {
            _names[user] = name;
            var month = Current();
            Add(month.Orders,user);
            if (service=="NeteaseCloudMusic")
            {
                month.Performers[song.Id]=song.Artists;
                month.Titles[service+"/"+song.Id]=song.Name+" · "+string.Join(" / ",song.Artists);
                if (!month.Requests.TryGetValue(user,out var ids)) month.Requests[user]=ids=new();
                ids.Remove(song.Id);
                ids.Insert(0,song.Id);
                if (ids.Count>32) ids.RemoveAt(32);
            }
            foreach (var artist in song.Artists.Distinct()) Add(month.Artists,artist);
        }
    }
    public void Like(string user,PlayableMusic song)
    {
        lock (_gate)
        {
            var month = Current();
            if(song.ServiceName=="NeteaseCloudMusic")month.Performers[song.Id]=song.Artists;
            var key = song.ServiceName + "/" + song.Id;
            month.Titles[key] = song.Name + " · " + string.Join(" / ",song.Artists);
            if (!month.Likes.ContainsKey(key)) month.Likes[key] = new();
            month.Likes[key].Add(user);
            if(_book.Plays.TryGetValue(song.PlaybackId,out var e)){e.Likes.Add(user);_changed=true;}
        }
    }
    public object Read(string user,string period, string[]? aliases = null)
    {
        lock (_gate)
        {
            var ids = (aliases ?? new[] { user }).ToHashSet();
            var months = _months.Where(m => m.Key.StartsWith(period,StringComparison.Ordinal)).Select(m => m.Value).ToArray();
            string Name(string id) => _names.GetValueOrDefault(id,"访客");
            object Top(IEnumerable<KeyValuePair<string,double>> items, Func<string,string> label) =>
                items.GroupBy(x => x.Key).Select(g => new { name=label(g.Key), value=g.Sum(x=>x.Value) })
                    .OrderByDescending(x=>x.value).Take(5).ToArray();
            return new {
                seconds = months.Sum(m=>ids.Sum(id=>m.Time.GetValueOrDefault(id))),
                partners = Top(months.SelectMany(m=>m.Together)
                    .Select(x=>(pair:x.Key.Split('/',2), x.Value))
                    .Where(x=>x.pair.Length==2 && ids.Contains(x.pair[0]) && !ids.Contains(x.pair[1]))
                    .Select(x=>KeyValuePair.Create(x.pair[1],x.Value)),Name),
                orders = Top(months.SelectMany(m=>m.Orders),Name),
                artists = Top(months.SelectMany(m=>m.Artists),k=>k),
                shared = months.SelectMany(m=>m.Likes).GroupBy(x=>x.Key)
                    .Select(g=>new { name=months.First(m=>m.Titles.ContainsKey(g.Key)).Titles[g.Key], value=g.SelectMany(x=>x.Value).Distinct().Count() })
                    .Where(x=>x.value>=2).OrderByDescending(x=>x.value).Take(5).ToArray()
            };
        }
    }
    public void Save(bool force=true)
    {
        SaveBook(force);
        string json;
        lock (_gate)
        {
            if (!_dirty) return;
            json=JsonSerializer.Serialize(new State(_months,_names));
            _dirty=false;
        }
        try { File.WriteAllText(_path+".tmp",json); File.Move(_path+".tmp",_path,true); }
        catch { lock (_gate) _dirty=true; throw; }
    }
}
