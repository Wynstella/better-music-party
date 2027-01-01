using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using MusicParty.MusicApi;
using Api = MusicParty.MusicApi.NeteaseCloudMusic.NeteaseCloudMusicApi;

namespace MusicParty;

public sealed partial class LibraryIndex
{
    public record Supplement(long Size,long Stamp,string Title,string Artist,string AlbumKey,
        string? SongId,string? Album,bool Picture,Api.SongLyrics? Text,DateTime RetryAfter)
    {
        [JsonIgnore] public string? ArtFile {get;init;}
    }
    private readonly Dictionary<string,Supplement> _supplements = new();
    private string MetaRoot => Path.Combine(_dataPath,"library-metadata");
    private string PicturePath(string id,string song) => Path.Combine(MetaRoot,id+"-"+song+".cover");
    public static bool HasContent(Api.SongLyrics? lyrics)
    {
        if(lyrics==null)return false;
        var content=string.IsNullOrWhiteSpace(lyrics.Original)?lyrics.WordByWord:lyrics.Original;
        if(string.IsNullOrWhiteSpace(content))return false;
        foreach(var line in content.Split('\n'))
        {
            var plain=line.Trim();
            if(plain.StartsWith('{'))continue;
            plain=Regex.Replace(plain,@"\[[^\]]*\]|\(\d+,\d+,\d+\)","").Trim();
            if(plain.Length==0 || Regex.IsMatch(plain,@"^(作曲|作词|编曲|制作人|制作|混音|母带|录音|词|曲)\s*[:：]"))continue;
            if(!Regex.IsMatch(plain,@"^(纯音乐[，, ]*请欣赏|此歌曲为没有填词的纯音乐|暂无歌词|纯音乐|无歌词)[。.!！\s]*$"))return true;
        }
        return false;
    }
    private void LoadSupplements()
    {
        if(!Directory.Exists(MetaRoot))return;
        foreach(var path in Directory.EnumerateFiles(MetaRoot,"*.json"))
        {
            if(!TryNormalizeId(Path.GetFileNameWithoutExtension(path),out var id))continue;
            try
            {
                var item=JsonSerializer.Deserialize<Supplement>(File.ReadAllText(path),JsonOptions);
                if(item!=null && (item.SongId==null || Regex.IsMatch(item.SongId,@"^[0-9]{1,20}$")))
                    _supplements[id]=HasContent(item.Text)?item:item with { Text=null };
            }
            catch(Exception e) when(e is JsonException or IOException or UnauthorizedAccessException) {}
        }
    }
    private Track WithSupplement(Track track,CacheEntry entry)
    {
        if(!_supplements.TryGetValue(track.Id,out var extra)||extra.Size!=entry.Size||extra.Stamp!=entry.LastWriteUtcTicks
            ||extra.Title!=track.Name||extra.Artist!=string.Join("/",track.Artists)||extra.AlbumKey!=track.Album)return track;
        var art=extra.Picture && extra.SongId!=null ? PicturePath(track.Id,extra.SongId) : null;
        if(!File.Exists(art))art=null;
        return track with {
            Extra=extra with { ArtFile=art },CloudId=extra.SongId,
            Album=track.Album.Length==0?extra.Album??"":track.Album,
            HasCover=track.HasCover||art!=null,HasLyrics=track.HasLyrics||extra.Text!=null
        };
    }
    private byte[]? SupplementArt(string id)
    {
        var path=Volatile.Read(ref _snapshot).Tracks.FirstOrDefault(t=>t.Id==id)?.Extra?.ArtFile;
        return path!=null && File.Exists(path) ? File.ReadAllBytes(path) : null;
    }
    private static readonly HttpClient Pictures = new(new HttpClientHandler {
        AllowAutoRedirect=false,UseCookies=false
    }) { Timeout=TimeSpan.FromSeconds(9), MaxResponseContentBufferSize=3145728 };
    private async Task<bool> FetchPicture(string id,Api.SearchSong song,CancellationToken ct)
    {
        if(!Uri.TryCreate(song.CoverUrl,UriKind.Absolute,out var url)||url.Scheme!="https"||
           !url.IsDefaultPort||!url.Host.EndsWith(".music.126.net",StringComparison.OrdinalIgnoreCase))return false;
        var bytes=await Pictures.GetByteArrayAsync(url.GetLeftPart(UriPartial.Path)+"?param=800y800",ct);
        if(bytes.Length<64||!(bytes.AsSpan(0,8).SequenceEqual(PngSignature)||
            (bytes[0]==255 && bytes[1]==216 && bytes[2]==255)))return false;
        Directory.CreateDirectory(MetaRoot);
        var path=PicturePath(id,song.Id);
        await File.WriteAllBytesAsync(path+".tmp",bytes,ct);
        File.Move(path+".tmp",path,true);
        return true;
    }
    static string Key(string s)=>Regex.Replace(s.Normalize(NormalizationForm.FormKC).ToUpperInvariant(),@"[\s·・’'""“”]+","");
    static string WithoutOfficialSuffix(string artist) => artist.Length > "Official".Length && artist.EndsWith("Official", StringComparison.OrdinalIgnoreCase)
        ? artist[..^"Official".Length].TrimEnd() : artist;
    static string Title(string s)=>Key(Regex.Replace(s,@"\s*[\(（\[]?(?:feat\.?|ft\.)\s+[^()（）\[\]]+[\)）\]]?\s*$","",RegexOptions.IgnoreCase));
    static Api.SearchSong[] Compatible(Track t,IEnumerable<Api.SearchSong> candidates)
    {
        var artists=t.Artists.SelectMany(a=>ArtistSplitRegex.Split(a)).Select(Key).Where(a=>a.Length>0).ToHashSet();
        var name=Title(t.Name);
        if(artists.Count==0||name.Length==0)return Array.Empty<Api.SearchSong>();
        var matches=candidates.Where(x=>Regex.IsMatch(x.Id,@"^[0-9]{1,20}$") && x.Duration>0 &&
            Math.Abs(t.Seconds-x.Duration/1000d)<=1.0 && Title(x.Name)==name &&
            x.Artists.SelectMany(a=>ArtistSplitRegex.Split(a)).Select(Key).Any(artists.Contains) &&
            (t.Album.Length==0||Key(t.Album)==Key(x.Album??"")) &&
            (t.CloudId==null||t.CloudId==x.Id)).DistinctBy(x=>x.Id).ToArray();
        return matches;
    }
    static Api.SearchSong[] CompatibleAutomatic(Track t,IEnumerable<Api.SearchSong> candidates)
    {
        var artists=t.Artists.SelectMany(a=>ArtistSplitRegex.Split(a)).Select(Key).Where(a=>a.Length>0).ToHashSet();
        var aliases=artists.Select(WithoutOfficialSuffix).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var name=Title(t.Name);
        if(artists.Count==0||name.Length==0)return Array.Empty<Api.SearchSong>();
        return candidates.Where(x=>Regex.IsMatch(x.Id,@"^[0-9]{1,20}$") && x.Duration>0
                && Math.Abs(t.Seconds-x.Duration/1000d)<=1.5 && Title(x.Name)==name
                && x.Artists.SelectMany(a=>ArtistSplitRegex.Split(a)).Select(Key).Any(a=>artists.Contains(a)||aliases.Contains(WithoutOfficialSuffix(a))))
            .DistinctBy(x=>x.Id).ToArray();
    }
    public static Api.SearchSong? SelectMatch(Track t,IEnumerable<Api.SearchSong> candidates)
    {
        var matches=Compatible(t,candidates);
        if(matches.Length>1)matches=matches.Where(x=>Key(x.Name)==Key(t.Name)).ToArray();
        return matches.Length==1?matches[0]:null;
    }
    public static async Task<Api.SearchSong[]> Candidates(Track t,Api api,CancellationToken ct)
    {
        if(t.Artists.Length==0)return Array.Empty<Api.SearchSong>();
        var query=Regex.Replace(t.Name,@"\s*[\(（]feat\..*$","",RegexOptions.IgnoreCase);
        var artist=ArtistSplitRegex.Split(t.Artists[0])[0];
        var search=await api.SearchSongsAsync(query+" "+artist,0,ct);
        if(search.Songs.Length==0)search=await api.SearchSongsAsync(t.Name,0,ct);
        return Compatible(t,search.Songs);
    }
    static async Task<Api.SearchSong[]> AutomaticCandidates(Track t,Api api,CancellationToken ct)
    {
        if(t.Artists.Length==0)return Array.Empty<Api.SearchSong>();
        var query=Regex.Replace(t.Name,@"\s*[\(（]feat\..*$","",RegexOptions.IgnoreCase);
        var artist=ArtistSplitRegex.Split(t.Artists[0])[0];
        var search=await api.SearchSongsAsync(query+" "+artist,0,ct);
        if(search.Songs.Length==0)search=await api.SearchSongsAsync(t.Name,0,ct);
        return CompatibleAutomatic(t,search.Songs);
    }
    static Api.SearchSong? SelectAutomaticMatch(Track t,IEnumerable<Api.SearchSong> candidates)
    {
        var matches=CompatibleAutomatic(t,candidates);
        if(matches.Length==0)return null;
        var localAlbum=Key(t.Album);
        var ranked=matches.OrderByDescending(x=>localAlbum.Length>0&&Key(x.Album??"")==localAlbum)
            .ThenBy(x=>Math.Abs(t.Seconds-x.Duration/1000d)).ToArray();
        if(ranked.Length==1)return ranked[0];
        var first=ranked[0];
        var second=ranked[1];
        var firstDelta=Math.Abs(t.Seconds-first.Duration/1000d);
        var secondDelta=Math.Abs(t.Seconds-second.Duration/1000d);
        var sameAlbum=localAlbum.Length>0&&Key(first.Album??"")==localAlbum;
        return sameAlbum || secondDelta-firstDelta>=0.25 ? first : null;
    }
    private readonly SemaphoreSlim enrichmentLock=new(1,1);
    public async Task<bool> Enrich(Track t,Api api,CancellationToken ct,string? choice=null)
    {
        await enrichmentLock.WaitAsync(ct);
        try {return await EnrichOne(t,api,ct,choice,false);}
        finally {enrichmentLock.Release();}
    }
    public async Task<bool> EnsureMatched(Track t,Api api,CancellationToken ct)
    {
        if(t.CloudId is not null)return true;
        await enrichmentLock.WaitAsync(ct);
        try {return await EnrichOne(t,api,ct,null,true);}
        finally {enrichmentLock.Release();}
    }
    private async Task<bool> EnrichOne(Track t,Api api,CancellationToken ct,string? choice,bool automatic)
    {
        CacheEntry? src;
        lock(_stateLock) if(!_baseEntries.TryGetValue(t.Id,out src))return false;
        if(t.Artists.Length==0 || Resolve(t.Id)==null)return false;
        var candidates=automatic ? await AutomaticCandidates(t,api,ct) : await Candidates(t,api,ct);
        var hit=choice==null ? (automatic ? SelectAutomaticMatch(t,candidates) : SelectMatch(t,candidates)) : candidates.SingleOrDefault(x=>x.Id==choice);
        if(choice!=null && hit==null)return false;
        var prior=t.Extra;
        var art=prior?.ArtFile!=null;
        var lyrics=prior?.Text;
        var album=prior?.Album;
        if(hit!=null)
        {
            if(string.IsNullOrEmpty(t.Album))album=CleanTag(hit.Album,200);
            if(!t.HasCover)
                try{art=await FetchPicture(t.Id,hit,ct);}
                catch(Exception e) when(!ct.IsCancellationRequested && e is HttpRequestException or TaskCanceledException or IOException){}
            if(!t.HasLyrics)
            {
                var l=await api.GetLyricsAsync(hit.Id,ct);
                if(HasContent(l))
                    lyrics=l;
            }
        }
        ct.ThrowIfCancellationRequested();
        var next=new Supplement(src.Size,src.LastWriteUtcTicks,t.Name,string.Join("/",t.Artists),
            prior?.AlbumKey??t.Album,hit?.Id??prior?.SongId,album,art,lyrics,DateTime.UtcNow.AddDays(7));
        lock(_stateLock)
        {
            if(_disposed||!_baseEntries.TryGetValue(t.Id,out var now)||now!=src||
               !_snapshot.Tracks.Any(x=>x.Id==t.Id&&x.CloudId==t.CloudId&&x.Name==t.Name&&x.Album==t.Album&&x.Artists.SequenceEqual(t.Artists)))return false;
            WriteJsonAtomic(Path.Combine(MetaRoot,t.Id+".json"),next);
            _supplements[t.Id]=next;
            Volatile.Write(ref _snapshot, BuildSnapshot(_baseEntries,_overrides));
        }
        return (!t.HasCover&&art)||(!t.HasLyrics&&lyrics!=null)||(t.Album.Length==0&&!string.IsNullOrEmpty(album));
    }
}

public sealed class LibraryMetadata : BackgroundService
{
    private readonly LibraryIndex library;
    private readonly Api? api;
    private readonly SemaphoreSlim wake=new(0,1);
    private int busy;
    private int done,total,updated,failed;
    public object Status=>new { enabled=api!=null,running=busy==1,done,total,updated,failed };
    public LibraryMetadata(LibraryIndex library,IEnumerable<IMusicApi> services)
    {this.library=library;api=services.OfType<Api>().FirstOrDefault();}
    public bool Request()
    {
        if(api==null||Interlocked.CompareExchange(ref busy,1,0)!=0)return false;
        wake.Release();return true;
    }
    public Task<bool> EnsureMatched(LibraryIndex.Track track,Api api,CancellationToken ct) => library.EnsureMatched(track,api,ct);
    protected override async Task ExecuteAsync(CancellationToken ct)
    {
        if(api==null)return;
        bool force=false;
        while(!ct.IsCancellationRequested)
        {
            while(library.Scanning)await Task.Delay(500,ct);
            // A complete local tag set still needs a cloud identity. Without
            // this branch those tracks never became clickable from the local
            // library because details, favorites and catalog links all need a
            // confirmed NetEase song id.
            var work=library.Tracks.Where(t=>(t.CloudId is null||!t.HasLyrics||!t.HasCover||string.IsNullOrEmpty(t.Album))
                && t.Artists.Length>0 && (force||t.Extra==null||t.Extra.RetryAfter<=DateTime.UtcNow)).ToArray();
            if(force||(work.Length>0&&Interlocked.CompareExchange(ref busy,1,0)==0))
            {
                done=updated=failed=0;total=work.Length;int consecutive=0;
                foreach(var t in work)
                {
                    try{
                        using var timeout=CancellationTokenSource.CreateLinkedTokenSource(ct);
                        timeout.CancelAfter(TimeSpan.FromSeconds(22));
                        if(await library.Enrich(t,api,timeout.Token))updated++;
                        consecutive=0;
                    }
                    catch(Exception)when(!ct.IsCancellationRequested){failed++;consecutive++;}
                    done++;
                    if(consecutive>=3)break;
                    await Task.Delay(consecutive>0?5000:1800,ct);
                }
                Interlocked.Exchange(ref busy,0);
            }
            force=await wake.WaitAsync(TimeSpan.FromMinutes(failed>0?15:2),ct);
        }
    }
}
