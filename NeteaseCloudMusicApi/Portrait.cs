using System.Text.Json.Nodes;
namespace MusicParty.MusicApi.NeteaseCloudMusic;

public partial class NeteaseCloudMusicApi
{
    public async Task<object> MyMusic(string cookie,string uid,string section,CancellationToken ct)
    {
        if(await VisitorAccount(cookie,ct)!=uid)throw new VisitorSessionExpiredException();
        var timestamp=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        Task<JsonNode> Get(string path,object data)=>VisitorRequest(path+"?nonce="+Guid.NewGuid().ToString("N"),data,ct);
        static string? Picture(JsonNode? value)=>Uri.TryCreate(value?.ToString(),UriKind.Absolute,out var u)
            &&u.Host.EndsWith(".music.126.net",StringComparison.OrdinalIgnoreCase)?"https://"+u.Host+u.AbsolutePath:null;
        static IEnumerable<JsonObject> Rows(JsonNode? list)=>(list as JsonArray)?.OfType<JsonObject>().Take(100)??[];
        static object Track(JsonNode song,JsonNode? plays=null){
            var s=ReadSong(song);
            return new{s.Id,title=s.Name,s.Artists,s.Album,cover=Picture(song["al"]?["picUrl"]??song["album"]?["picUrl"]),
                published=song["publishTime"]?.ToString(),plays=plays?.ToString()};
        }
        switch(section){
            case "basic":{
                var data=await Get("user/detail",new{uid,cookie,timestamp});
                var p=data["profile"];
                if(p?["userId"]?.ToString()!=uid)throw new InvalidOperationException();
                return new{name=p["nickname"]?.ToString(),avatar=Picture(p["avatarUrl"]),background=Picture(p["backgroundUrl"]),
                    bio=p["signature"]?.ToString(),level=data["level"]?.ToString(),days=data["createDays"]?.ToString(),count=data["listenSongs"]?.ToString()};
            }
            case "week":case "all":{
                var data=await Get("user/record",new{cookie,uid,type=section=="week"?1:0,timestamp});
                return Rows(data[section=="week"?"weekData":"allData"]).Where(x=>x["song"]!=null).Select(x=>Track(x["song"]!,x["playCount"])).ToArray();
            }
            case "songs":case "albums":{
                var data=await Get(section=="songs"?"record/recent/song":"record/recent/album",new{cookie,limit=50,timestamp});
                return Rows(data["data"]?["list"]).Where(x=>x["data"]!=null).Select(x=>section=="songs"?Track(x["data"]!):
                    new{title=x["data"]!["name"]?.ToString(),cover=Picture(x["data"]!["picUrl"])}).ToArray();
            }
            case "lists":{
                var data=await Get("user/playlist",new{cookie,uid,limit=50,timestamp});
                return Rows(data["playlist"]).Select(x=>new{title=x["name"]?.ToString(),cover=Picture(x["coverImgUrl"]),plays=x["trackCount"]?.ToString(),tags=RowsOrStrings(x["tags"])}).ToArray();
            }
            case "hearts":{
                var ids=await GetVisitorFavoriteIdsAsync(cookie,ct);
                if(ids.Length==0)return new{count=0,tracks=Array.Empty<object>()};
                var data=await Get("song/detail",new{cookie,ids=string.Join(",",ids.Take(50)),timestamp});
                return new{count=ids.Length,tracks=Rows(data["songs"]).Select(x=>Track(x)).ToArray()};
            }
            default:throw new ArgumentException();
        }
    }
    private static string[] RowsOrStrings(JsonNode? data)=>(data as JsonArray)?.Take(8).Select(x=>x?.ToString()??"").ToArray()??[];
}
