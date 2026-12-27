using System.Text.Json.Nodes;
namespace MusicParty.MusicApi.NeteaseCloudMusic;

public partial class NeteaseCloudMusicApi
{
    private async Task<JsonNode> OwnerData(string endpoint,CancellationToken ct)
    {
        if(GetCookieEncoded()=="")throw new InvalidOperationException();
        var json=await _http.GetStringAsync($"{_url}/{endpoint}&timestamp={GetTimestamp()}",ct);
        var root=JsonNode.Parse(json)!;
        if(root["code"]?.ToString()!="200")throw new InvalidDataException();
        return root;
    }
    public async Task<string[]> Hearts(string uid,CancellationToken ct)
    {
        var account=await OwnerData("user/account?check=1",ct);
        if(account["profile"]?["userId"]?.ToString()!=uid)throw new InvalidOperationException();
        var data=await OwnerData("likelist?uid="+uid,ct);
        return data["ids"]!.AsArray().Select(x=>x!.ToString()).Where(x=>x.Length is >0 and <=20 && x.All(char.IsAsciiDigit)).Distinct().ToArray();
    }
    public async Task<int?> MonthRecords(CancellationToken ct)
    {
        var data=await OwnerData("song/monthdownlist?limit=1000&offset=0",ct);
        return data["info"] is JsonArray a ? a.Count:null;
    }
    public record Choice(SearchSong Song,bool CanDownload);
    public async Task<Choice[]> Details(string[] ids,CancellationToken ct)
    {
        var data=await OwnerData("song/detail?ids="+string.Join(',',ids),ct);
        var rights=data["privileges"]!.AsArray().ToDictionary(x=>x!["id"]!.ToString());
        return data["songs"]!.AsArray().Select(x=>{
            var song=ReadSong(x!);
            rights.TryGetValue(song.Id,out var r);
            return new Choice(song,r?["st"]?.ToString()=="0" && (r["dl"]?.GetValue<long>()??0)>=999000);
        }).ToArray();
    }
    public async Task<(uint Year,uint Track,uint Disc,string[] Artists)> Metadata(string id,CancellationToken ct)
    {
        var song=(await OwnerData("song/detail?ids="+id,ct))["songs"]![0]!;
        var date=song["publishTime"]?.GetValue<long>()??0;
        uint.TryParse(song["no"]?.ToString(),out var track);
        uint.TryParse(song["cd"]?.ToString(),out var disc);
        var artists=song["al"]?["artists"]?.AsArray().Select(a=>a?["name"]?.ToString()??"").Where(n=>n.Length>0).ToArray()??Array.Empty<string>();
        return (date>0?(uint)DateTimeOffset.FromUnixTimeMilliseconds(date).AddHours(8).Year:0,track,disc,artists);
    }
    public sealed class Denied:Exception {}
}
