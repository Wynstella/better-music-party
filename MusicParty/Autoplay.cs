using MusicParty.Hub;
using MusicParty.MusicApi;
using MusicParty.MusicApi.NeteaseCloudMusic;

namespace MusicParty;

public partial class MusicBroadcaster
{
    internal ListeningReports? Reports { get; }
    private const string AutoUser = "room:autoplay";
    private volatile bool _autoplay;
    private volatile bool _radio;
    public bool Radio { get=>_radio; set=>_radio=value; }
    private string? _audience;
    private readonly System.Collections.Concurrent.ConcurrentDictionary<string,string> _reasons=new();
    public string? Reason=>NowPlaying is {} v && v.enqueuerId==AutoUser?_reasons.GetValueOrDefault(v.music.Id):null;
    private string[] RadioMembers()=>MusicHub.Members().Where(x=>!Studio.Options.Personal||_userManager.IsRoomOwner(x)).ToArray();
    private string Audience() => (Radio ? "radio:"+string.Join(",",RadioMembers().OrderBy(x=>x)) : "similar")+Studio.Options.Explore+Studio.Options.Personal;
    public bool Autoplay { get => _autoplay; set => _autoplay = value; }
    private Task<Music?>? _recommendation;
    private string? _seedPlayback;
    private long _retryAt;
    private readonly HashSet<string> _skipped = new();
    private bool CanContinue()
    {
        if (!Autoplay || !MusicHub.Occupied) return false;
        lock (_queueGate) return _musicQueue.Count == 0 && _pendingLookups == 0;
    }
    // Only the playback loop consumes these tasks. Fetch outside the publication/queue locks.
    private void PrepareRecommendation(PlayableMusic? current, bool paused)
    {
        if (!Autoplay) { _recommendation = null; return; }
        if (paused || !CanContinue() || Environment.TickCount64 < _retryAt) return;
        var audience=Audience();
        if (audience!=_audience) { _recommendation=null; _audience=audience; }
        if (_recommendation != null && (current == null || current.PlaybackId == _seedPlayback)) return;
        _seedPlayback = current?.PlaybackId;
        _recommendation = Recommend(current, _skipped.ToArray());
    }
    private async Task<Music?> Recommend(PlayableMusic? current, string[] skipped)
    {
        try
        {
            var api = _apis.OfType<NeteaseCloudMusicApi>().FirstOrDefault();
            if (api == null) return null;
            var history = (await GetPlaybackHistory()).Entries.Where(e=>e.ServiceName=="NeteaseCloudMusic").ToList();
            var seeds = history.Where(e=>e.EnqueuerName!="自动续播").Select(e=>e.Music.Id);
            if (current?.ServiceName=="NeteaseCloudMusic" && NowPlaying?.enqueuerId!=AutoUser)
                seeds = seeds.Prepend(current.Id);
            if (Radio && Reports is not null)
            {
                var shared=Reports.RadioSeeds(RadioMembers().Select(_userManager.ListeningIds).ToArray());
                seeds=Studio.Options.Personal?shared:shared.Concat(seeds).Distinct().Take(3);
            }
            var members=(Radio?RadioMembers():MusicHub.Members()).Select(x=>_userManager.ListeningIds(x)[0]).ToArray();
            bool Allowed(string id)=>members.All(x=>!Studio.Read(x,id).Blocked);
            var known=Reports?.RadioSeeds(members.Select(x=>new[]{x}).ToArray()).ToHashSet()??new HashSet<string>();
            known.UnionWith(history.Select(h=>h.Music.Id));
            var avoid = history.Take(60).Select(e=>e.Music.Id).Concat(skipped).ToHashSet();
            if (current != null) avoid.Add(current.Id);
            using var timeout = new CancellationTokenSource(LookupTimeout);
            foreach (var seed in seeds.Distinct().Take(5).OrderBy(_=>Random.Shared.Next()).Take(3))
            {
                if(!Allowed(seed))continue;
                var choices = (await api.Similar(seed, timeout.Token)).Where(s=>!avoid.Contains(s.Id)&&Allowed(s.Id)).ToArray();
                var familiar=known;
                var likedArtists=history.Where(x=>!Radio||!Studio.Options.Personal||x.EnqueuerName==_userManager.FindUserById(members.FirstOrDefault()??"")?.Name).SelectMany(x=>x.Music.Artists).ToHashSet(StringComparer.OrdinalIgnoreCase);
                var explore=Random.Shared.Next(100)<Studio.Options.Explore;
                var preferred=choices.Where(s=>explore!=(familiar.Contains(s.Id)||s.Artists.Any(likedArtists.Contains))).ToArray();
                if(preferred.Length>0)choices=preferred;
                if(choices.Length>0){
                    var source=history.FirstOrDefault(x=>x.Music.Id==seed)?.Music.Name;
                    var chosen=choices[Random.Shared.Next(choices.Length)];
                    if(_reasons.Count>250)_reasons.Clear();
                    _reasons[chosen.Id]=(Radio?(Studio.Options.Personal?"私人电台":"房间电台"):"相似续播")+(source==null?" · 根据点播与点赞":" · 因为听过《"+source+"》");
                    return chosen.AsMetadata();
                }
            }
        }
        catch (Exception) { _logger.LogDebug("No similar track available"); }
        return null;
    }
    private MusicOrderAction? TakeRecommendation()
    {
        if (_recommendation?.IsCompletedSuccessfully != true || !CanContinue() || Audience()!=_audience) return null;
        var song = _recommendation.Result;
        _recommendation = null;
        if (song!=null && RadioMembers().Any(x=>Studio.Read(_userManager.ListeningIds(x)[0],song.Id).Blocked))return null;
        if (song == null) { _retryAt = Environment.TickCount64 + 30000; return null; }
        if (_skipped.Count >= 100) _skipped.Clear();
        _skipped.Add(song.Id);
        return new(Guid.NewGuid().ToString("N"),song,"NeteaseCloudMusic",AutoUser,"自动续播");
    }
}
