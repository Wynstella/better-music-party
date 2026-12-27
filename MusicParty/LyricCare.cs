using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Security.Cryptography;
using Api=MusicParty.MusicApi.NeteaseCloudMusic.NeteaseCloudMusicApi;
namespace MusicParty;

public sealed class LyricCare(string data)
{
    public record Candidate(long Size,string Id,string Original,string Translated,string Roman,string WordByWord);
    public record Change(string Audio,string? Before,string After,Candidate Info);
    private readonly string root=Path.Combine(data,"lyrics31");
    private static readonly JsonSerializerOptions json=new(JsonSerializerDefaults.Web);
    private static string Hash(byte[] bytes)=>Convert.ToHexStringLower(SHA256.HashData(bytes));
    static string Key(string audio)=>Hash(Encoding.UTF8.GetBytes(audio));
    public string Cache(string audio)=>Path.Combine(root,"candidates",Key(audio)+".json");
    public Candidate? Cached(string audio)
    {
        var file=Cache(audio);
        if(!File.Exists(file))return null;
        var c=JsonSerializer.Deserialize<Candidate>(File.ReadAllBytes(file),json);
        return c?.Size==new FileInfo(audio).Length?c:null;
    }
    static readonly Regex stamp=new(@"\[(\d{1,3}):([0-5]\d)(?:[.:](\d{1,3}))?\]",RegexOptions.Compiled);
    static List<(int ms,string line)> Parse(string s)
    {
        var result=new List<(int,string)>();
        foreach(var line in s.Split('\n')){
            var value=stamp.Replace(line,"").Trim();
            if(value==""||value.Contains("纯音乐")||value.Contains("暂无歌词"))continue;
            foreach(Match m in stamp.Matches(line))
                result.Add(((int.Parse(m.Groups[1].Value)*60+int.Parse(m.Groups[2].Value))*1000+int.Parse(m.Groups[3].Value.PadRight(3,'0')),value));
        }
        return result.OrderBy(v=>v.Item1).Distinct().ToList();
    }
    public static string? Format(Candidate c,double duration,string old="")
    {
        var lines=Parse(c.Original);
        var trans=Parse(c.Translated);
        var previous=Parse(old);
        if(!LibraryIndex.HasContent(new(c.Original,c.Translated,c.WordByWord,c.Roman)))return null;
        if(lines.Select(x=>x.ms).Distinct().Count()<5 || lines[^1].ms>duration*1000+1500 ||
           c.Original.Contains('�') || c.Translated.Contains('�') || old.Contains("[offset:",StringComparison.OrdinalIgnoreCase) ||
           old.Contains("<00:") || old.Contains("[by:",StringComparison.OrdinalIgnoreCase))return null;
        var output=new List<string>();
        foreach(var (ms,line) in lines){
            var time=$"[{ms/60000:00}:{ms/1000%60:00}.{ms%1000:000}]";
            output.Add(time+line);
            if(trans.Count==0)continue;
            var tr=trans.MinBy(x=>Math.Abs(x.ms-ms));
            if(tr.line!=null && tr.line!=line && Math.Abs(tr.ms-ms)<=80)output.Add(time+tr.line);
        }
        if(previous.Count>output.Count*1.1 || previous.Select(x=>x.ms).Distinct().Count()>lines.Count*1.15)return null;
        if(previous.Count>=8 && previous.Select(x=>x.line).Intersect(lines.Select(x=>x.line)).Count()<previous.Select(x=>x.line).Distinct().Count()*.35)return null;
        var text=string.Join("\r\n",output.Distinct())+"\r\n";
        return text.Length<=32000?text:null;
    }
    public static bool Safe(string path)=>!File.Exists(path)||(new FileInfo(path) is var f && f.Length<1024*1024 && !f.Attributes.HasFlag(FileAttributes.ReparsePoint));
    public bool HasBackup(string batch,string audio)=>File.Exists(Path.Combine(root,"backups",batch,Key(audio)+".json"));
    public int Backups(string batch){
        var dir=Path.Combine(root,"backups",batch);
        return Directory.Exists(dir)?Directory.EnumerateFiles(dir,"*.json").Count():0;
    }
    public bool Apply(string batch,string audio,Candidate c,double seconds)
    {
        var file=Path.ChangeExtension(audio,".lrc");
        if(!Safe(file)||new FileInfo(audio).Length!=c.Size)return false;
        var before=File.Exists(file)?File.ReadAllBytes(file):null;
        var old=before==null?"":new UTF8Encoding(false,true).GetString(before);
        var text=Format(c,seconds,old);
        if(text==null || text==old)return false;
        var bytes=Encoding.UTF8.GetBytes(text);
        var log=Path.Combine(root,"backups",batch,Key(audio)+".json");
        if(File.Exists(log))return false;
        var change=new Change(audio,before==null?null:Convert.ToBase64String(before),Hash(bytes),c);
        StateFiles.Write(log,JsonSerializer.SerializeToUtf8Bytes(change,json));
        var tmp=file+"."+Guid.NewGuid().ToString("N")+".tmp";
        try{
            File.WriteAllBytes(tmp,bytes);
            if(before!=null && (!Safe(file)||!File.ReadAllBytes(file).SequenceEqual(before)))return false;
            File.Move(tmp,file,before!=null);
            return Hash(File.ReadAllBytes(file))==change.After;
        }finally{File.Delete(tmp);}
    }
    public int Undo(string batch,IEnumerable<string> allowed)
    {
        var files=allowed.ToHashSet(StringComparer.OrdinalIgnoreCase);
        var folder=Path.Combine(root,"backups",batch);
        if(!Directory.Exists(folder))return 0;
        int count=0;
        foreach(var log in Directory.EnumerateFiles(folder,"*.json")){
            var change=JsonSerializer.Deserialize<Change>(File.ReadAllBytes(log),json)!;
            if(!files.Contains(change.Audio))continue;
            var file=Path.ChangeExtension(change.Audio,".lrc");
            if(!File.Exists(file)||!Safe(file)||Hash(File.ReadAllBytes(file))!=change.After)continue;
            if(change.Before==null)File.Delete(file);
            else{
                var tmp=file+"."+Guid.NewGuid().ToString("N")+".tmp";
                File.WriteAllBytes(tmp,Convert.FromBase64String(change.Before));
                File.Move(tmp,file,true);
            }
            count++;
        }
        return count;
    }
}
