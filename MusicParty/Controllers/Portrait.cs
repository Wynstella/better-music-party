using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using MusicParty.Hub;
namespace MusicParty.Controllers;

public partial class ApiController
{
    [HttpGet("diary"),Authorize,ResponseCache(NoStore=true)]
    public IActionResult Diary([FromServices]ListeningReports reports)
    {
        var actor=User.Identity!.Name!;
        var (account,ids)=_userManager.DiaryIdentity(actor);
        return Ok(new{verified=account!=null,options=reports.Choices(ids[0]),
            tracks=reports.Personal(ids),shared=reports.Shared(MusicHub.Members().Select(_userManager.ListeningIds).ToArray())});
    }

    [HttpPost("diary/options"),Authorize,ResponseCache(NoStore=true)]
    public IActionResult Consent([FromBody]ListeningReports.Privacy value,[FromServices]ListeningReports reports)
    {
        var actor=User.Identity!.Name!;
        var (account,ids)=_userManager.DiaryIdentity(actor);
        if(Request.Headers["X-Party"]!="1"||account==null)return StatusCode(403);
        var id=ids[0];
        reports.SetChoices(id,value);
        return Ok(reports.Choices(id));
    }

    [HttpPost("diary/cloud/{section}"),Authorize,ResponseCache(NoStore=true)]
    public Task<IActionResult> MyCloud(string section,[FromServices]ListeningReports reports,CancellationToken ct)
    {
        var actor=User.Identity!.Name!;
        var login=_userManager.DiaryIdentity(actor);
        var key=login.Ids[0];
        var settings=reports.Choices(key);
        var allowed=section switch{"basic"=>settings.Basic,"all" or "week"=>settings.Charts,
            "albums" or "songs"=>settings.Recent,"hearts" or "lists"=>settings.Collection,_=>false};
        if(Request.Headers["X-Party"]!="1"||login.Account==null||!allowed||settings.Offline)
            return Task.FromResult<IActionResult>(StatusCode(403));
        return VisitorAction(null,async (api,cookie,id)=>{
            var data=await api.MyMusic(cookie,login.Account,section,ct);
            if(reports.Choices(key)!=settings||_userManager.ListeningLogin(id).Account!=login.Account)
                throw new InvalidOperationException();
            return data;
        },ct);
    }
}
