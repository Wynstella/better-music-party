using System.Text.Json;
using MusicParty.MusicApi;
using Api=MusicParty.MusicApi.NeteaseCloudMusic.NeteaseCloudMusicApi;
namespace MusicParty;
public sealed class PrivateSync : BackgroundService
{
    public record Options(bool Enabled=false,int Limit=150,int Reserve=10,int Day=1,int Interval=6);
    public record Summary(DateTime Checked,int Total,int Owned,int Unclear,int New,int? Platform,string[] Review);
    readonly string folder,uid;
    readonly LibraryIndex library;
    readonly DownloadLibrary db;
    readonly PersonalFiles files;
    readonly Api? api;
    readonly LyricCare care;
    readonly SemaphoreSlim wake=new(0,1);
    readonly object gate=new();
    readonly JsonSerializerOptions json=new(JsonSerializerDefaults.Web);
    volatile Options options;
    volatile Summary? summary;
    volatile string state="等待检查",lyricState="未运行";
    volatile int done,total,updated,errors;
    volatile bool busy,working;
    string batch="";
    string? action;
    public PrivateSync(IConfiguration config,LibraryIndex index,DownloadLibrary downloads,PersonalFiles personal,IEnumerable<IMusicApi> apis)
    {
        uid=config["RoomOwnerNeteaseUserId"]??"";
        if(!uid.All(char.IsAsciiDigit))uid="";
        folder=Path.Combine(StateFiles.Root(config),"personal",uid==""?"none":uid);
        api=apis.OfType<Api>().FirstOrDefault();
        library=index;db=downloads;files=personal;care=new(StateFiles.Root(config));
        options=Read<Options>("settings")??new();
        summary=Read<Summary>("summary");
        batch=Read<string>("last")??"";
        if(File.Exists(Path.Combine(folder,"repair.request"))){action="repair";working=true;}
        var stats=Read<int[]>("lyrics-stats");
        if(stats is {Length:4}){done=stats[0];total=stats[1];updated=stats[2];errors=stats[3];lyricState="上次处理结果";}
    }
    T? Read<T>(string name){
        var path=Path.Combine(folder,name+".json");
        return File.Exists(path)?JsonSerializer.Deserialize<T>(File.ReadAllBytes(path),json):default;
    }
    void Write<T>(string name,T value)=>StateFiles.Write(Path.Combine(folder,name+".json"),JsonSerializer.SerializeToUtf8Bytes(value,json));
    public object Status(){
        var o=options;
        return new{options=o,summary,state,busy,used=files.Count(o.Day),lyricState,working,done,total,updated,errors,canUndo=batch.Length>0};
    }
    public bool Command(string op,Options o)
    {
        lock(gate){
            if(op=="settings"){
                if(o.Day is <1 or >28 || o.Limit is <0 or >5000 || o.Reserve<0 || o.Reserve>o.Limit||o.Interval is <1 or >168)return false;
                Write("settings",o);options=o;
            }else if(op=="check"){if(busy)return false;}
            else if(op is "repair" or "undo"){
                if(working||op=="undo"&&batch.Length==0)return false;
                working=true;action=op;return true;
            }else return false;
            if(wake.CurrentCount==0)wake.Release();
            return true;
        }
    }
    protected override Task ExecuteAsync(CancellationToken ct)=>Task.WhenAll(Sync(ct),Lyrics(ct));
    async Task Sync(CancellationToken ct)
    {
        if(api==null||uid=="")return;
        await Task.Delay(4000,ct);
        bool run=options.Enabled;
        while(!ct.IsCancellationRequested){
            if(run){
                busy=true;
                try{await Inspect(ct);}
                catch(Exception)when(!ct.IsCancellationRequested){state="检查或下载未完成，保留任务，等待下次检查";}
                finally{busy=false;}
            }
            run=await wake.WaitAsync(TimeSpan.FromHours(options.Interval),ct)||options.Enabled;
        }
    }
    async Task Inspect(CancellationToken ct)
    {
        state="核对红心与本地文件";
        for(var i=0;i<120&&library.Scanning;i++)await Task.Delay(500,ct);
        if(library.Scanning||library.Error!=null||library.Tracks.Length==0){state="曲库尚未就绪，暂停下载";return;}
        var ids=await api!.Hearts(uid,ct);
        if(ids.Length==0){state="未读取到红心，保留原基线";return;}
        var baseline=Read<string[]>("baseline");
        if(baseline==null){baseline=ids;Write("baseline",ids);}
        var held=baseline.ToHashSet();
        // Only owner-reviewed IDs can cross the initial snapshot boundary.
        var approved=(Read<string[]>("backfill")??Array.Empty<string>()).ToHashSet();
        int? platform=null;
        try{platform=await api.MonthRecords(ct);}catch(Exception)when(!ct.IsCancellationRequested){}
        var list=new Dictionary<string,Api.Choice>();
        foreach(var chunk in ids.Chunk(200)){
            foreach(var item in await api.Details(chunk,ct))list[item.Song.Id]=item;
            await Task.Delay(900,ct);
        }
        var tracks=library.Tracks;
        var review=new List<string>();
        var todo=new List<Music>();
        int owned=0;
        // Stable partition preserves the service order inside each group.
        foreach(var id in ids.OrderBy(held.Contains)){
            if(!list.TryGetValue(id,out var pick)){review.Add(id+" · 信息不完整");continue;}
            var song=pick.Song;
            if(library.Match(song) is {} match&&library.Resolve(match.Id)!=null||tracks.Any(t=>t.CloudId==id&&library.Resolve(t.Id)!=null)){owned++;continue;}
            var name=song.Name+" · "+string.Join(" / ",song.Artists);
            if(db.Contains(id)||db.Matches(song)||PersonalFiles.Exists(tracks,song)){review.Add(name+" · 曾下载或疑似已有");continue;}
            if(held.Contains(id)&&!approved.Contains(id)){review.Add(name+" · 旧红心保护");continue;}
            if(!held.Contains(id)&&tracks.Any(t=>Math.Abs(t.Seconds-song.DurationMs/1000d)<1.5 && t.Artists.Intersect(song.Artists,StringComparer.OrdinalIgnoreCase).Any())){review.Add(name+" · 时长和歌手相近");continue;}
            if(!pick.CanDownload||song.DurationMs<=0||song.Artists.Length==0){review.Add(name+" · 无损权限待确认");continue;}
            todo.Add(song);
        }
        var result=new Summary(DateTime.UtcNow,ids.Length,owned,review.Count,todo.Count,platform,review.ToArray());
        Write("summary",result);summary=result;
        state=options.Enabled?"已同步":"仅检查，自动下载已关闭";
        var completed=0;
        var period=PersonalFiles.Period(options.Day);
        var startOptions=options;
        if(platform==null&&todo.Count>0&&options.Enabled){state="无法核对会员下载记录，已暂停本轮";return;}
        var initial=files.Count(options.Day);
        foreach(var song in todo){
            if(!options.Enabled||startOptions!=options||period!=PersonalFiles.Period(options.Day))break;
            if(completed>0&&completed%10==0){
                var refreshed=await api.MonthRecords(ct);
                if(refreshed==null){state="会员记录暂不可用，已暂停本轮";break;}
                platform=Math.Max(refreshed.Value,Math.Max(platform??0,initial)+Math.Max(0,files.Count(options.Day)-initial));
                initial=files.Count(options.Day);
                var current=await api.Hearts(uid,ct);
                if(!ids.SequenceEqual(current)){state="红心已变化，重新核对";lock(gate){if(wake.CurrentCount==0)wake.Release();}break;}
            }
            bool Budget()=>files.IsPending(song.Id)||Math.Max(platform??0,initial)+Math.Max(0,files.Count(options.Day)-initial)<options.Limit-options.Reserve;
            if(!Budget()){state="已到预留线，等待下一周期";break;}
            state=(held.Contains(song.Id)?"正在补齐旧红心 · ":"正在下载新增红心 · ")+song.Name;
            for(int i=0;i<30&&library.Scanning;i++)await Task.Delay(500,ct);
            try{await files.Save(api,song,ct,()=>options.Enabled&&options==startOptions&&period==PersonalFiles.Period(options.Day)&&Budget()&&!PersonalFiles.Exists(library.Tracks,song));}
            catch(Api.Denied){state="无损下载未获许可，已暂停本轮";break;}
            if(!db.Contains(song.Id)){state="曲库已变化，等待下次核对";break;}
            completed++;
            summary=result with{Owned=owned+completed,New=todo.Count-completed};
            Write("summary",summary);
            state="已同步";
            await Task.Delay(4000,ct);
        }
        if(completed>0){summary=result with{Owned=owned+completed,New=todo.Count-completed};Write("summary",summary);}
    }
    async Task Lyrics(CancellationToken ct)
    {
        while(!ct.IsCancellationRequested){
            await Task.Delay(1000,ct);
            string? op;
            lock(gate){op=action;action=null;}
            if(op==null)continue;
            try{
                while(library.Scanning)await Task.Delay(500,ct);
                if(library.Error!=null||library.Tracks.Length==0){lyricState="曲库未就绪，未改动";continue;}
                var tracks=library.Tracks;
                if(op=="undo"){
                    var count=care.Undo(batch,tracks.Select(t=>library.Resolve(t.Id)).OfType<string>());
                    lyricState=$"已还原 {count} 首，手动修改过的文件保持原样";continue;
                }
                done=updated=errors=0;total=tracks.Length;
                var resuming=File.Exists(Path.Combine(folder,"repair.request"))&&batch.Length>0;
                if(!resuming){batch=DateTime.UtcNow.ToString("yyyyMMddHHmmssfff");Write("last",batch);}
                else updated=care.Backups(batch);
                lyricState="核验本地与红心歌词";
                lyricState="检查全库歌词";
                var blocked=false;
                var manual=!File.Exists(Path.Combine(folder,"repair.request"));
                if(manual)File.WriteAllText(Path.Combine(folder,"repair.request"),"manual");
                var checkedIds=new List<string>();
                var skipped=new List<string>();
                var remote=new List<LibraryIndex.Track>();
                foreach(var t in tracks){
                    if(library.Resolve(t.Id) is not {} audio){done++;continue;}
                    if(care.HasBackup(batch,audio)){checkedIds.Add(t.Id);done++;continue;}
                    try{
                        var candidate=care.Cached(audio);
                        if(candidate==null&&t.Extra?.Text is {} supplement&&t.CloudId!=null)
                            candidate=new(t.Size,t.CloudId,supplement.Original,supplement.Translated,supplement.Roman,supplement.WordByWord);
                        if(!manual && candidate!=null){
                            if((t.CloudId==null||candidate.Id==t.CloudId)&&care.Apply(batch,audio,candidate,t.Seconds)){updated++;checkedIds.Add(t.Id);}
                            else skipped.Add(t.Id);
                            done++;continue;
                        }
                        if(!manual){
                            using var file=TagLib.File.Create(audio,TagLib.ReadStyle.None);
                            if(file.Tag.Lyrics is {Length:>0 and <=32000} local){
                                var embedded=new LyricCare.Candidate(t.Size,"",local,"","","");
                                if(care.Apply(batch,audio,embedded,t.Seconds)){updated++;checkedIds.Add(t.Id);done++;continue;}
                            }
                        }
                    }catch(Exception)when(!ct.IsCancellationRequested){errors++;}
                    remote.Add(t);
                }
                Write("lyrics-stats",new[]{done,total,updated,errors});
                lyricState="全库本地核对完成，正在补查网易云";
                foreach(var t in remote){
                    ct.ThrowIfCancellationRequested();
                    try{
                        if(library.Resolve(t.Id) is not {} path)continue;
                        var c=care.Cached(path);
                        if(manual&&c!=null&&api!=null&&!blocked){
                            await Task.Delay(1800,ct);
                            var fresh=await api.GetLyricsAsync(c.Id,ct);
                            if(fresh.Original.Length>0){
                                c=new(t.Size,c.Id,fresh.Original,fresh.Translated,fresh.Roman,fresh.WordByWord);
                                StateFiles.Write(care.Cache(path),JsonSerializer.SerializeToUtf8Bytes(c,json));
                            }
                        }
                        if(c==null && t.Extra?.Text is {} known && t.CloudId!=null)
                            c=new(t.Size,t.CloudId,known.Original,known.Translated,known.Roman,known.WordByWord);
                        if(c==null&&api!=null&&!blocked){
                            await Task.Delay(1500,ct);
                            var id=t.CloudId??LibraryIndex.SelectMatch(t,await LibraryIndex.Candidates(t,api,ct))?.Id;
                            if(id==null){skipped.Add(t.Id);continue;}
                            var l=await api.GetLyricsAsync(id,ct);
                            c=new(t.Size,id,l.Original,l.Translated,l.Roman,l.WordByWord);
                            if(c.Original.Length>0)StateFiles.Write(care.Cache(path),JsonSerializer.SerializeToUtf8Bytes(c,json));
                        }
                        if(c!=null&&(c.Id==""||t.CloudId==null||t.CloudId==c.Id)&&care.Apply(batch,path,c,t.Seconds)){updated++;checkedIds.Add(t.Id);}
                        else skipped.Add(t.Id);
                    }catch(HttpRequestException){blocked=true;errors++;}
                    catch(Exception)when(!ct.IsCancellationRequested){errors++;}
                    finally{done++;if(done%10==0)Write("lyrics-stats",new[]{done,total,updated,errors});}
                }
                Write("lyrics-stats",new[]{done,total,updated,errors});
                Write("lyrics-report",new{batch,checkedIds,skipped,blocked});
                File.Delete(Path.Combine(folder,"repair.request"));
                lyricState=blocked?"请求受限，已处理缓存，其余保留":"已完成，未匹配、纯音乐或质量不足的保留原件";
            }catch(Exception)when(!ct.IsCancellationRequested){lyricState="处理中断，可重试";}
            finally{working=false;}
        }
    }
}
