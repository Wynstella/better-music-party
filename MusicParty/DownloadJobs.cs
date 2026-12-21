using Microsoft.AspNetCore.SignalR;
using MusicParty.Hub;
using MusicParty.MusicApi;
using MusicParty.MusicApi.NeteaseCloudMusic;
using System.Threading.Channels;
namespace MusicParty;

public sealed class DownloadJobs : BackgroundService
{
    private readonly DownloadLibrary _library;
    private readonly UserManager _users;
    private readonly IHubContext<MusicHub> _hub;
    private readonly NeteaseCloudMusicApi? _provider;
    private readonly IConfiguration _config;
    private readonly object _gate = new();
    private readonly Channel<Job> _queue = Channel.CreateBounded<Job>(101);
    public record Status(string Id,string Name,string Stage,string? Error=null);
    private record Job(string Owner,string[] Ids);
    private readonly Dictionary<(string Owner,string Id),Status> _items = new();
    private readonly string _jobsPath;
    private readonly Dictionary<(string Owner,string Id),bool> _pending = new();
    private void Persist()
    {
        var snapshot = _pending.Keys.GroupBy(x=>x.Owner)
            .SelectMany(g=>g.Select(x=>x.Id).Chunk(20).Select(ids=>new Job(g.Key,ids))).ToArray();
        StateFiles.Write(_jobsPath,System.Text.Json.JsonSerializer.SerializeToUtf8Bytes(snapshot));
    }

    public DownloadJobs(DownloadLibrary library, UserManager users,IHubContext<MusicHub> hub,
        IEnumerable<IMusicApi> apis,IConfiguration config)
    {
        _library=library; _users=users; _hub=hub; _provider=apis.OfType<NeteaseCloudMusicApi>().FirstOrDefault(); _config=config;
        _jobsPath=Path.Combine(StateFiles.Root(config),"download-jobs.json");
        if (!File.Exists(_jobsPath)) return;
        try
        {
            var jobs=System.Text.Json.JsonSerializer.Deserialize<Job[]>(File.ReadAllBytes(_jobsPath));
            if(jobs==null || jobs.Length>101 || jobs.Any(j=>j?.Owner is not {Length:>0} ||
                j.Ids is not {Length:>0 and <=20} || j.Ids.Any(id=>id is not {Length:>0 and <=20} || !id.All(char.IsAsciiDigit))))
                throw new InvalidDataException();
            foreach(var job in jobs)
            {
                var ids=job.Ids.Where(id=>!_library.Contains(id) && _pending.TryAdd((job.Owner,id),true)).ToArray();
                foreach(var id in ids) _items[(job.Owner,id)]=new(id,id,"排队中");
                if(ids.Length>0) _queue.Writer.TryWrite(new(job.Owner,ids));
            }
        }
        catch(Exception ex) when (ex is IOException or UnauthorizedAccessException or System.Text.Json.JsonException or InvalidDataException)
        {
            _jobsPath += ".recovered";
            Console.Error.WriteLine("下载队列读取失败，已保留原文件。");
        }
    }
    public Status[] Read(string owner)
    {
        lock (_gate) return _items.Where(x=>x.Key.Owner==owner).Select(x=>x.Value).ToArray();
    }
    public int Enqueue(string owner,string[] ids)
    {
        lock (_gate)
        {
            var next=ids.Distinct().Where(id=>!_library.Contains(id) &&
                (!_items.TryGetValue((owner,id),out var item) || item.Error!=null)).ToArray();
            var groups=next.Chunk(20).ToArray();
            if (_queue.Reader.Count+groups.Length>100) return -1;
            if(next.Length==0) return 0;
            foreach(var id in next) _pending[(owner,id)] = true;
            try { Persist(); }
            catch(Exception ex) when(ex is IOException or UnauthorizedAccessException)
            {
                foreach(var id in next) _pending.Remove((owner,id));
                return -2;
            }
            foreach(var id in next) _items[(owner,id)] = new(id,id,"排队中");
            foreach(var group in groups) _queue.Writer.TryWrite(new(owner,group));
            return next.Length;
        }
    }
    private async Task Update(string owner,Status status)
    {
        lock (_gate)
        {
            _items[(owner,status.Id)]=status;
            if(status.Stage=="完成" || status.Error!=null)
            {
                _pending.Remove((owner,status.Id));
                try { Persist(); }
                catch(Exception ex) when(ex is IOException or UnauthorizedAccessException)
                { Console.Error.WriteLine("下载状态保存失败，重启时将重新核对曲库。"); }
            }
            if(status.Stage=="完成")
                foreach(var key in _items.Where(x=>x.Value.Stage=="完成").Select(x=>x.Key).Reverse().Skip(100).ToArray()) _items.Remove(key);
        }
        try
        {
            if (_users.IsRoomOwner(owner))
                await _hub.Clients.Clients(MusicHub.Connections(owner)).SendAsync("DownloadProgress",status);
        }
        catch(Exception) { /* The settings drawer also reads the current snapshot on open. */ }
    }
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        await foreach(var job in _queue.Reader.ReadAllAsync(ct))
            foreach(var id in job.Ids)
            {
                var owner=job.Owner;
                var name=id;
                try
                {
                    if (!_users.IsRoomOwner(owner)) throw new InvalidOperationException("房主授权已失效");
                    if (_provider==null) throw new InvalidOperationException("网易云未启用");
                    if (!_library.Contains(id))
                    {
                        var song=await _provider.GetMusicByIdAsync(id,ct);
                        name=song.Name;
                        if (!_library.Matches(song))
                        {
                            await Update(owner,new(id,name,"下载中"));
                            await ConvertTrack(owner,song,ct);
                        }
                        _library.RecordTrack(song);
                        _library.Remember(new[]{id});
                    }
                    await Update(owner,new(id,name,"完成"));
                }
                catch(OperationCanceledException) when(ct.IsCancellationRequested) { return; }
                catch(Exception e)
                {
                    await Update(owner,new(id,name,"失败",e is JobFailure ? e.Message : "请检查下载权限、网络或磁盘空间"));
                }
            }
    }
    private sealed class JobFailure : Exception { public JobFailure(string message):base(message){} }
    private async Task ConvertTrack(string owner,Music song,CancellationToken ct)
    {
        var destination=_config["MusicDownloadPath"] ?? @"E:\Music";
        var tool=ResolveMusicFlowPath(_config["MusicFlowPath"]) ?? throw new JobFailure("找不到 MusicFlow");
        var folder=Path.Combine(Path.GetTempPath(),"MusicParty-download-"+Guid.NewGuid().ToString("N"));
        await _library.DownloadGate.WaitAsync(ct);
        try
        {
            var source=await _provider!.DownloadAuthorizedSongAsync(song.Id,folder,ct,song);
            await Update(owner,new(song.Id,song.Name,"转换整理中"));
            var info=new System.Diagnostics.ProcessStartInfo(tool){UseShellExecute=false,CreateNoWindow=true};
            info.ArgumentList.Add("--process"); info.ArgumentList.Add(folder); info.ArgumentList.Add(destination);
            using var process=System.Diagnostics.Process.Start(info) ?? throw new JobFailure("无法启动 MusicFlow");
            using var limit=CancellationTokenSource.CreateLinkedTokenSource(ct);
            limit.CancelAfter(TimeSpan.FromMinutes(10));
            try { await process.WaitForExitAsync(limit.Token); }
            catch(OperationCanceledException) { if(!process.HasExited) process.Kill(true); throw; }
            using var report=System.Text.Json.JsonDocument.Parse(await File.ReadAllTextAsync(Path.Combine(destination,"_musicflow-report.json"),ct));
            if(process.ExitCode!=0 || !report.RootElement.GetProperty("records").EnumerateArray().Any(row =>
                row.GetProperty("status").GetString()=="success" &&
                string.Equals(row.GetProperty("source").GetString(),source,StringComparison.OrdinalIgnoreCase) &&
                File.Exists(row.GetProperty("target").GetString()))) throw new JobFailure("MusicFlow 未确认保存，请检查日志");
        }
        finally
        {
            _library.DownloadGate.Release();
            try { if(Directory.Exists(folder)) Directory.Delete(folder,true); } catch(IOException) { }
        }
    }
    private static string? ResolveMusicFlowPath(string? configuredPath)
    {
        if (!string.IsNullOrWhiteSpace(configuredPath) && System.IO.File.Exists(configuredPath)) return configuredPath;
        for (var directory = new DirectoryInfo(AppContext.BaseDirectory); directory is not null; directory = directory.Parent)
        {
            var candidates = new[]
            {
                Path.Combine(directory.FullName, "MusicFlow", "MusicFlow.exe"),
                Path.Combine(directory.FullName, "音乐整理器", "publish", "MusicFlow.exe")
            };
            var match = candidates.FirstOrDefault(System.IO.File.Exists);
            if (match is not null) return match;
        }
        return null;
    }

}
