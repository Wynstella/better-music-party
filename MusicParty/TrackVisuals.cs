using System.Diagnostics;
using MusicParty.MusicApi;
using MusicParty.MusicApi.NeteaseCloudMusic;

namespace MusicParty;

// At most one analysis per playback, shared by all clients. Never accept a URL from the browser.
public sealed class TrackVisuals
{
    private static readonly HttpClient Client = new(new HttpClientHandler {AllowAutoRedirect=false,UseCookies=false});
    private readonly Dictionary<string,Task<object>> _tasks=new();
    private readonly SemaphoreSlim _slot=new(1,1);
    private readonly string _exe;
    private readonly ListeningReports? _reports;
    private readonly LocalTracks? _local;
    public TrackVisuals(IConfiguration config,ListeningReports? reports=null,LocalTracks? local=null) { _exe=config["VisualFFmpeg"] ?? "ffmpeg.exe"; _reports=reports; _local=local; }
    public Task<object> Get(PlayableMusic track,string kind,NeteaseCloudMusicApi? api)
    {
        lock (_tasks)
        {
            var key=track.PlaybackId+kind;
            if(_tasks.TryGetValue(key,out var value)) return value;
            if(_tasks.Count>=6) _tasks.Remove(_tasks.Keys.First());
            return _tasks[key]=Generate(track,kind,api);
        }
    }
    private async Task<object> Generate(PlayableMusic track,string kind,NeteaseCloudMusicApi? api)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(kind=="cover"?6:45));
        var ct=timeout.Token;
        try
        {
            if(kind=="cover" && api!=null) return new {url=await api.DynamicCover(track.Id,ct)};
            if(kind!="audio" || track.Length is <=0 or >1200000) return new {};
            await _slot.WaitAsync(ct);
            try
            {
                using var process=Process.Start(new ProcessStartInfo(_exe,
                    "-hide_banner -loglevel quiet -protocol_whitelist pipe -threads 1 -i pipe:0 -vn -t 1200 -ac 1 -ar 4000 -f s16le pipe:1")
                    {UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true})!;
                try
                {
                    using var pcm=new MemoryStream();
                    var read=process.StandardOutput.BaseStream.CopyToAsync(pcm,ct);
                    if (track.ServiceName == LocalTracks.Name)
                    {
                        if (_local is null) return new {};
                        var entry=await _local.ReadAsync(track.Id,ct);
                        await using var media=_local.OpenMedia(entry,false).Stream;
                        await media.CopyToAsync(process.StandardInput.BaseStream,ct);
                    }
                    else
                    {
                        if(!Uri.TryCreate(track.Url,UriKind.Absolute,out var uri)
                            || uri.Scheme!="https" || !uri.IsDefaultPort || !uri.Host.EndsWith(".music.126.net",StringComparison.OrdinalIgnoreCase)) return new {};
                        using var response=await Client.GetAsync(uri,HttpCompletionOption.ResponseHeadersRead,ct);
                        if(!response.IsSuccessStatusCode || response.Content.Headers.ContentLength is not (>0 and <=160000000)) return new {};
                        await response.Content.CopyToAsync(process.StandardInput.BaseStream,ct);
                    }
                    process.StandardInput.Close();
                    await read;
                    await process.WaitForExitAsync(ct);
                    if(process.ExitCode==0 && Math.Abs(pcm.Length/8d-track.Length)<2000 && pcm.Length>=800)
                        return Measure(pcm.ToArray(),bpm=>_reports?.Tempo(track.PlaybackId,bpm));
                }
                finally { if(!process.HasExited) process.Kill(); }
            }
            finally { _slot.Release(); }
        }
        catch(Exception) { /* Optional effects must never interrupt audio. */ }
        return new {};
    }

    public static object Measure(byte[] pcm,Action<int>? tempo=null)
    {
        const int bins=120;
        var levels=new double[bins];
        var lows=new List<double>();
        double low=0,sum=0,energy=0,baseline=0;
        for(int i=0;i<pcm.Length/2;i++)
        {
            var x=BitConverter.ToInt16(pcm,i*2)/32768d;
            low+=.18*(x-low);
            var power=x*x;
            levels[(int)((long)i*bins/(pcm.Length/2))]+=power;
            sum+=power;
            energy+=low*low;
            if(i%200==199)
            {
                var bass=Math.Sqrt(energy/200);
                baseline+=.09*(bass-baseline);
                lows.Add(Math.Round(Math.Clamp((bass-baseline)*5,0,1),2));
                energy=0;
            }
        }
        var max=Math.Max(.00001,levels.Max());
        var peaks=levels.Select(v=>Math.Round(Math.Sqrt(v/max),3)).ToArray();
        var gain=Math.Clamp(.12/Math.Max(.001,Math.Sqrt(sum/(pcm.Length/2))),.2,1);
        if(tempo!=null&&lows.Count>400){
            var mean=lows.Average();
            var scores=Enumerable.Range(7,11).Select(lag=>(lag,score:lows.Skip(lag).Select((x,i)=>(x-mean)*(lows[i]-mean)).Sum())).MaxBy(x=>x.score);
            if(scores.score>0.17*lows.Sum(x=>(x-mean)*(x-mean)))tempo((int)Math.Round(1200d/scores.lag));
        }
        return new {peaks,bass=lows,gain};
    }
}
