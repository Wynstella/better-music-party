using System.Text.Json;
using MusicParty.MusicApi;
using Api=MusicParty.MusicApi.NeteaseCloudMusic.NeteaseCloudMusicApi;
namespace MusicParty;

public sealed class PersonalFiles(IConfiguration config,DownloadLibrary downloads,LibraryIndex library)
{
    readonly string root=Path.Combine(StateFiles.Root(config),"personal",config["RoomOwnerNeteaseUserId"]??"none");
    readonly string music=config["MusicDownloadPath"]??Path.Combine(StateFiles.Root(config),"music");
    static readonly HttpClient pictures=new(new HttpClientHandler{AllowAutoRedirect=false}){MaxResponseContentBufferSize=12000000};
    public static string Period(int day){
        var date=DateTime.UtcNow.AddHours(8);
        return (date.Day<day?date.AddMonths(-1):date).ToString("yyyy-MM");
    }
    public int Count(int day)=>Directory.Exists(root)?Directory.EnumerateFiles(root,"*.done").Count(f=>File.GetLastWriteTimeUtc(f).AddHours(8)>=DateTime.ParseExact($"{Period(day)}-{day:00}","yyyy-MM-dd",null)):0;
    public bool IsPending(string id)=>File.Exists(Path.Combine(root,id+".flac"));
    public static bool Exists(LibraryIndex.Track[] tracks,Music song)=>tracks.Any(t=>t.CloudId==song.Id ||
        string.Equals(t.Name.Trim(),song.Name.Trim(),StringComparison.OrdinalIgnoreCase) &&
        (Math.Abs(t.Seconds-song.DurationMs/1000d)<2 || t.Artists.Intersect(song.Artists,StringComparer.OrdinalIgnoreCase).Any()));
    public static void Verify(string path,Music song,bool tagged)
    {
        using(var f=File.OpenRead(path)){
            Span<byte> b=stackalloc byte[4];
            if(f.Read(b)!=4||!b.SequenceEqual("fLaC"u8))throw new InvalidDataException();
        }
        using var audio=TagLib.File.Create(path);
        if(audio.Properties.AudioSampleRate<=0||song.DurationMs<=0||Math.Abs(audio.Properties.Duration.TotalMilliseconds-song.DurationMs)>1600 ||
            tagged && (audio.Tag.Title!=song.Name||audio.Tag.Album!=(string.IsNullOrEmpty(song.Album)?null:song.Album)||
            !audio.Tag.Performers.SequenceEqual(song.Artists)))throw new InvalidDataException();
    }
    public async Task Save(Api api, Music song,CancellationToken ct,Func<bool>? permitted=null)
    {
        if(!long.TryParse(song.Id,out var n)||n<=0||!song.Id.All(char.IsAsciiDigit))throw new InvalidDataException();
        await downloads.DownloadGate.WaitAsync(ct);
        try{
            if(downloads.Contains(song.Id)||File.Exists(Path.Combine(root,song.Id+".done")))return;
            if(permitted!=null&&!permitted())throw new InvalidOperationException();
            if(library.Match(song)!=null)return;
            if(permitted!=null && (library.Error!=null||library.Scanning||!Directory.Exists(music)))throw new IOException();
            Directory.CreateDirectory(root);
            Directory.CreateDirectory(music);
            var staged=Path.Combine(root,song.Id+".flac");
            var work=Path.Combine(root,song.Id);
            if(!File.Exists(staged)){
                Directory.CreateDirectory(work);
                var source=Directory.EnumerateFiles(work,"*.flac").FirstOrDefault();
                if(source==null)source=await api.DownloadAuthorizedSongAsync(song.Id,work,ct,song);
                Verify(source,song,false);
                File.Move(source,staged);
            }
            Verify(staged,song,false);
            var detail=await api.Metadata(song.Id,ct);
            var title=string.Join(" & ",song.Artists)+" - "+song.Name;
            foreach(var ch in Path.GetInvalidFileNameChars())title=title.Replace(ch,'_');
            if(title.Length>165)title=title[..165];
            var dest=Path.Combine(music,title+".flac");
            if(File.Exists(dest)||File.Exists(Path.ChangeExtension(dest,".lrc")))dest=Path.Combine(music,title+" ["+song.Id+"].flac");
            if(File.Exists(dest)||File.Exists(Path.ChangeExtension(dest,".lrc")))throw new IOException();
            var tmp=Path.Combine(music,"."+Guid.NewGuid().ToString("N")+".part");
            try{
                File.Copy(staged,tmp);
                string? text=null;
                try{
                    var l=await api.GetLyricsAsync(song.Id,ct);
                    text=LyricCare.Format(new(0,song.Id,l.Original,l.Translated,l.Roman,l.WordByWord),song.DurationMs/1000d);
                }catch(Exception)when(!ct.IsCancellationRequested){}
                byte[]? cover=null;
                if(Uri.TryCreate(song.CoverUrl,UriKind.Absolute,out var url)&&url.Host.EndsWith(".music.126.net",StringComparison.OrdinalIgnoreCase)){
                    try{cover=await pictures.GetByteArrayAsync(new UriBuilder(url){Scheme="https",Port=-1}.Uri,ct);}
                    catch(Exception)when(!ct.IsCancellationRequested){}
                }
                using(var f=new TagLib.Flac.File(tmp)){
                    f.Tag.Title=song.Name; f.Tag.Performers=song.Artists; f.Tag.Album=song.Album;
                    if(detail.Year>0)f.Tag.Year=detail.Year;
                    if(detail.Track>0)f.Tag.Track=detail.Track;
                    if(detail.Disc>0)f.Tag.Disc=detail.Disc;
                    if(detail.Artists.Length>0)f.Tag.AlbumArtists=detail.Artists;
                    if(text!=null)f.Tag.Lyrics=text;
                    if(cover is [0xff,0xd8,..] or [137,80,78,71,..])f.Tag.Pictures=[new TagLib.Picture(new TagLib.ByteVector(cover)){Type=TagLib.PictureType.FrontCover}];
                    var x=(TagLib.Ogg.XiphComment)f.GetTag(TagLib.TagTypes.Xiph,true);
                    x.SetField("NETEASE_ID",song.Id);
                    if(song.AlbumId!=null)x.SetField("NETEASE_ALBUM_ID",song.AlbumId);
                    f.Save();
                }
                using(var f=new TagLib.Flac.File(tmp)){
                    if(f.Tag.Title!=song.Name || (f.Tag.Album??"")!=song.Album || !f.Tag.Performers.SequenceEqual(song.Artists) ||
                       text!=null&&f.Tag.Lyrics!=text || ((TagLib.Ogg.XiphComment)f.GetTag(TagLib.TagTypes.Xiph,false)).GetFirstField("NETEASE_ID")!=song.Id)throw new InvalidDataException();
                }
                ct.ThrowIfCancellationRequested();
                File.Move(tmp,dest);
                StateFiles.Write(Path.Combine(root,song.Id+".done"),JsonSerializer.SerializeToUtf8Bytes(Path.GetFileName(dest)));
                downloads.RecordTrack(song);
                downloads.Remember([song.Id]);
                if(text!=null){
                    using var output=new FileStream(Path.ChangeExtension(dest,".lrc"),FileMode.CreateNew);
                    output.Write(System.Text.Encoding.UTF8.GetBytes(text));
                }
                File.Delete(staged);
            }finally{File.Delete(tmp);}
        }finally{downloads.DownloadGate.Release();}
    }
}
