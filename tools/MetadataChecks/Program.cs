using MusicParty;
using Api=MusicParty.MusicApi.NeteaseCloudMusic.NeteaseCloudMusicApi;
var test=new LibraryIndex.Track("a","Song (feat. Guest)",new[]{"Artist & Guest"},"",0,"flac",44100,16,1000,123,DateTime.UtcNow,false,false,200);
var hit=new Api.SearchSong("123","Song",new[]{"Artist"},null,200240){Album="Record"};
if(LibraryIndex.SelectMatch(test,new[]{hit})==null || LibraryIndex.SelectMatch(test,new[]{hit,hit with {Id="124"}})!=null ||
 LibraryIndex.SelectMatch(test,new[]{hit with {Name="Song (Live)"}})!=null ||
 LibraryIndex.SelectMatch(test,new[]{hit with {Duration=220000}})!=null ||
 LibraryIndex.SelectMatch(test,new[]{hit with {Artists=new[]{"Other"}}})!=null ||
 LibraryIndex.SelectMatch(test with {Album="Different"},new[]{hit})!=null)throw new Exception("matching regression");
if(LibraryIndex.HasContent(new Api.SongLyrics("{\"t\":0}\n[00:00.00]纯音乐，请欣赏","","")) ||
   !LibraryIndex.HasContent(new Api.SongLyrics("[00:01.00]hello","","")))throw new Exception("lyrics regression");
Console.WriteLine("matching checks passed");
if(args.Length<2)return;
using var library=new LibraryIndex(args[0],args[1]);
while(library.Scanning)await Task.Delay(300);
var api=new Api("http://127.0.0.1:3002","","","");
void Stats(){
 var a=library.Tracks;
 Console.WriteLine($"tracks={a.Length} noArt={a.Count(t=>!t.HasCover)} noLyrics={a.Count(t=>!t.HasLyrics)} noAlbum={a.Count(t=>t.Album.Length==0)} matched={a.Count(t=>t.CloudId!=null)} covers={a.Count(t=>t.Extra?.ArtFile!=null && library.Art(t.Id)?.Length>100)}");
 foreach(var t in a.Where(t=>t.Name.StartsWith("Innocent Prayer")))Console.WriteLine($"sample: album={t.Album.Length>0}, art={t.HasCover}, lyrics={t.HasLyrics}, match={t.CloudId!=null}");
}
Stats();
Console.WriteLine($"with translations={library.Tracks.Count(t=>!string.IsNullOrWhiteSpace(t.Extra?.Text?.Translated))} unprocessed={library.Tracks.Count(t=>(!t.HasLyrics||!t.HasCover||t.Album.Length==0)&&t.Extra==null)}");
if(args.Length==2)return;
int n=0,failed=0;
foreach(var t in library.Tracks.Where(t=>(!t.HasCover||!t.HasLyrics||t.Album.Length==0)&&t.Extra==null).OrderByDescending(t=>t.Name.StartsWith("Innocent Prayer")).ThenBy(t=>t.HasCover)){
 using var cts=new CancellationTokenSource(TimeSpan.FromSeconds(20));
 try{await library.Enrich(t,api,cts.Token);failed=0;}catch(Exception e){ Console.WriteLine(e.GetType().Name);if(++failed>=3)break;await Task.Delay(5000); }
 if(++n==1||n%20==0)Stats();
 await Task.Delay(1800);
}
Stats();
