using System.Text.Json;
using MusicParty.MusicApi;
namespace MusicParty;

public sealed partial class ListeningReports
{
    public sealed record Privacy(bool Basic=true,bool Charts=false,bool Recent=false,bool Portrait=false,bool Visible=false,bool Compare=false,bool Collection=false,bool Offline=false);
    public sealed class Entry
    {
        public string Id {get;set;}="";
        public string Title {get;set;}="";
        public string[] Artists {get;set;}=Array.Empty<string>();
        public string Album {get;set;}="";
        public string? Cover {get;set;}
        public string By {get;set;}="";
        public string Author {get;set;}="";
        public string Language {get;set;}="";
        public int Bpm {get;set;}
        public long At {get;set;}
        public double Length {get;set;}
        public bool? Skip {get;set;}
        public Dictionary<string,double> Time {get;set;}=new();
        public Dictionary<string,double> Pairs {get;set;}=new();
        public HashSet<string> Likes {get;set;}=new();
        public HashSet<string> Hearts {get;set;}=new();
    }
    private sealed record Diary(Dictionary<string,Entry> Plays,Dictionary<string,Privacy> Options);
    private Diary _book=new(new(),new());
    private string Journal=>Path.Combine(Path.GetDirectoryName(_path)!,"listening-journal.json");
    private bool _changed;
    private void LoadBook()
    {
        try { if(File.Exists(Journal)) _book=JsonSerializer.Deserialize<Diary>(File.ReadAllText(Journal))??_book; }
        catch(JsonException){File.Move(Journal,Journal+".invalid-"+Guid.NewGuid());}
    }
    private readonly object _writer=new();
    private long _nextSave;
    private void SaveBook(bool force=true)
    {
        lock(_writer){
            if(!force&&Environment.TickCount64<_nextSave)return;
            string data;
            lock(_gate){if(!_changed)return;data=JsonSerializer.Serialize(_book);_changed=false;}
            try {File.WriteAllText(Journal+".tmp",data);File.Move(Journal+".tmp",Journal,true);_nextSave=Environment.TickCount64+30000;}
            catch{lock(_gate)_changed=true;throw;}
        }
    }
    public Privacy Choices(string id){lock(_gate)return _book.Options.GetValueOrDefault(id)??new();}
    public void SetChoices(string id,Privacy value)
    {
        lock(_gate){
            _book.Options[id]=value with {Visible=value.Portrait&&value.Visible};
            _changed=true;
        }
        SaveBook();
    }
    public void Begin(PlayableMusic song,string author,string by)
    {
        lock(_gate){
            if(_book.Plays.ContainsKey(song.PlaybackId))return;
            var text=string.Join(" ",song.Lyrics.Split('\n').Take(60).Select(x=>x.Split(']').Last()));
            var language=text.Any(x=>x>='ぁ'&&x<='ヿ')?"日语":text.Any(x=>x>='가'&&x<='힣')?"韩语":
                text.Count(x=>x>='一'&&x<='鿿')>6?"中文":text.Count(char.IsAsciiLetter)>40?"拉丁字母":"未识别";
            var cloud=song.ServiceName=="NeteaseCloudMusic";
            _book.Plays[song.PlaybackId]=new(){Id=cloud?song.Id:"",Title=song.Name,Artists=song.Artists,Album=song.Album,
                Cover=cloud&&Uri.TryCreate(song.CoverUrl,UriKind.Absolute,out var u)&&u.Host.EndsWith(".music.126.net")?u.GetLeftPart(UriPartial.Path):null,
                At=song.StartAt.ToUnixTimeMilliseconds(),Length=song.Length/1000d,Author=author,By=by,Language=language};
            _changed=true;
        }
    }
    public void Tempo(string playback,int bpm){lock(_gate)if(_book.Plays.TryGetValue(playback,out var e)){e.Bpm=bpm;_changed=true;}}
    public void EndTrack(string playback,bool skipped){lock(_gate)if(_book.Plays.TryGetValue(playback,out var e)){e.Skip=skipped;_changed=true;}}
    public void Heart(string id,string song)
    {
        lock(_gate){
            var track=_book.Plays.Values.LastOrDefault(x=>x.Id==song&&x.Time.ContainsKey(id));
            if(track!=null){track.Hearts.Add(id);_changed=true;}
        }
    }
    public object Personal(string[] ids)
    {
        lock(_gate){
            var mine=Choices(ids[0]);
            return _book.Plays.Values.Where(e=>ids.Any(e.Time.ContainsKey)).Select(e=>new{
                e.Id,e.Title,e.Artists,e.Album,e.Cover,e.At,e.By,e.Length,e.Skip,e.Bpm,e.Language,
                own=ids.Contains(e.Author),seconds=Math.Round(ids.Sum(id=>e.Time.GetValueOrDefault(id)),2),
                liked=ids.Any(e.Likes.Contains),heart=ids.Any(e.Hearts.Contains),
                peers=e.Time.Keys.Except(ids).Where(other=>ids.Any(id=>e.Pairs.ContainsKey(id+"/"+other))).Select(other=>{
                    var compare=mine.Compare&&Choices(other).Compare;
                    return new {name=_names.GetValueOrDefault(other,"听友"),seconds=Math.Round(ids.Sum(id=>e.Pairs.GetValueOrDefault(id+"/"+other)),2),
                       compare,like=compare&&e.Likes.Contains(other),heart=compare&&e.Hearts.Contains(other)};
                }).ToArray()
            }).ToArray();
        }
    }
    public object Shared(string[][] online)
    {
        lock(_gate)return online.Where(x=>x.Length>0&&Choices(x[0]).Visible).DistinctBy(x=>x[0]).Select(x=>new{
            name=_names.GetValueOrDefault(x[0],"听友"),
            artists=_book.Plays.Values.Where(e=>x.Any(e.Time.ContainsKey)).SelectMany(e=>e.Artists).GroupBy(a=>a).OrderByDescending(g=>g.Count()).Take(3).Select(g=>g.Key).ToArray()
        }).ToArray();
    }
}
