using MusicParty.Hub;
using Microsoft.AspNetCore.SignalR;
using MusicParty.MusicApi;
using System.Text.Json;
namespace MusicParty;

public sealed class Studio
{
    public record Settings(bool Round=false,bool GuestsSkip=false,bool GuestsSeek=false,bool GuestsMove=false,bool GuestsDelete=false,int Limit=0,bool Local=false,int Explore=50,bool Personal=false,bool ShareLibrary=false);
    public record Entry(string At,string Name,string Action);
    public record Memo(string Note="",bool Blocked=false);
    private record Data(Settings Options,Dictionary<string,Memo> Notes,List<Entry> Log);
    public readonly Dictionary<string,(string id,string playback)> Streams=new();
    public string? StreamId(string code,string playback)
    {
        lock(Streams)return Streams.TryGetValue(code,out var entry)&&entry.playback==playback ? entry.id:null;
    }
    public string Grant(string id,string playback)
    {
        lock(Streams){
            if(Streams.Count>32)Streams.Clear();
            var code=Guid.NewGuid().ToString("N");
            Streams[code]=(id,playback);
            return "/api/local-tracks/"+code+"/audio/"+playback;
        }
    }
    private readonly object gate=new();
    private readonly string path;
    private Data data;
    private readonly Dictionary<(string,string),DateTime> sanctions=new();
    public Studio(string folder)
    {
        path=Path.Combine(folder,"studio.json");
        data=File.Exists(path)?JsonSerializer.Deserialize<Data>(File.ReadAllBytes(path))! : new(new(),new(),new());
    }
    public Settings Options {get {lock(gate) return data.Options;}}
    public Entry[] Log {get {lock(gate) return data.Log.ToArray();}}
    public Memo Read(string user,string id){lock(gate)return data.Notes.GetValueOrDefault(user+"/"+id)??new();}
    public bool Restricted(string user,string action){lock(gate)return sanctions.GetValueOrDefault((user,action))>DateTime.UtcNow;}
    public void Restrict(string user,string action,bool on){lock(gate)sanctions[(user,action)]=on?DateTime.UtcNow.AddMinutes(10):DateTime.MinValue;}
    private void Save()=>StateFiles.Write(path,JsonSerializer.SerializeToUtf8Bytes(data));
    public void Change(Settings s){lock(gate){data=data with{Options=s with{Local=data.Options.Local}};Save();}}
    public void Local(bool enabled){lock(gate){data=data with{Options=data.Options with{Local=enabled}};Save();}}
    public void Edit(string user,string id,string? note=null,bool? blocked=null)
    {lock(gate){var old=Read(user,id);data.Notes[user+"/"+id]=new(note??old.Note,blocked??old.Blocked);Save();}}
    public void Record(string name,string action)
    {lock(gate){data.Log.Insert(0,new(DateTimeOffset.UtcNow.ToString("O"),name,action));if(data.Log.Count>300)data.Log.RemoveAt(300);try{Save();}catch(IOException){Console.Error.WriteLine("操作记录写入失败");}}}
}
public partial class MusicBroadcaster
{
    internal Music? ForMatching(string playback) {
        if(NowPlaying?.music is {} current && current.PlaybackId==playback)return current;
        lock(_queueGate)return _preparedPlayback?.PlaybackId==playback?_musicQueue.First?.Value.Music:null;
    }
    internal Studio Studio {get;}
    internal PlaybackHistory Calendar=>_history;
    private readonly Dictionary<string,(MusicOrderAction item,int index,DateTime until)> _undo=new();
    internal static MusicOrderAction[] Rotate(IEnumerable<MusicOrderAction> items,string? last)
    {
        var groups=items.GroupBy(x=>x.EnqueuerId).Select(g=>new Queue<MusicOrderAction>(g)).OrderBy(q=>q.Peek().EnqueuerId==last).ToList();
        var output=new List<MusicOrderAction>();
        while(groups.Count>0){foreach(var q in groups)output.Add(q.Dequeue());groups.RemoveAll(q=>q.Count==0);}
        return output.ToArray();
    }
    private bool Reorder()
    {
        var next=Rotate(_musicQueue,NowPlaying?.enqueuerId);
        if(next.SequenceEqual(_musicQueue))return false;
        var clear=next.FirstOrDefault()!=_musicQueue.First?.Value && InvalidatePreparation();
        _musicQueue.Clear();foreach(var item in next)_musicQueue.AddLast(item);
        return clear;
    }
    internal async Task<bool> UpdateQueue(Studio.Settings? settings,string user,string? actionId=null)
    {
        await _publicationGate.WaitAsync();
        try {
            bool clear=false;
            QueueState snapshot;
            var wasRound=Studio.Options.Round;
            if(settings!=null)Studio.Change(settings);
            lock(_queueGate){
                if(settings==null){
                    if(_musicQueue.Count+_pendingLookups>=QueueCapacity || !_undo.Remove(user+"/"+actionId,out var undo) || undo.until<DateTime.UtcNow)return false;
                    var before=_musicQueue.First?.Value;
                    var node=_musicQueue.Find(_musicQueue.ElementAtOrDefault(undo.index)!);
                    if(node==null)_musicQueue.AddLast(undo.item);else _musicQueue.AddBefore(node,undo.item);
                    if(before!=_musicQueue.First?.Value)clear=InvalidatePreparation();
                }
                if(Studio.Options.Round && (!wasRound || settings==null))clear|=Reorder();
                _queueRevision++;snapshot=QueueSnapshot();
            }
            if(clear)await ClearPreparation();
            await SendRoom("QueueChanged",snapshot);
            await SendRoom("StudioChanged",true);
            Studio.Record(UserName(user),settings==null?"撤销删除":"更新房间规则");
            return true;
        } finally{_publicationGate.Release();}
    }
    private PlayedSong WithAudience(PlayedSong entry,bool skipped)
    {
        Reports?.EndTrack(entry.PlaybackId,skipped);
        var stats=Reports?.Finish(entry.PlaybackId);
        return entry with {Listeners=stats?.names,HeardSeconds=stats?.seconds,Skipped=skipped};
    }
}
