using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;
static class Program {
 [STAThread] static void Main(){
  ApplicationConfiguration.Initialize();
  bool test=Environment.GetEnvironmentVariable("MP_TEST")!=null, roomTest=Environment.GetEnvironmentVariable("MP_ROOM_TEST")!=null;
  var f=new Form{Text="MP Studio WebView2",ClientSize=new Size(1650,1020),StartPosition=FormStartPosition.CenterScreen,FormBorderStyle=FormBorderStyle.FixedSingle};
  var v=new WebView2{Dock=DockStyle.Fill};f.Controls.Add(v);
  var bar=new Button{Text="← 返回独听",Width=110,Height=36,Left=16,Top=15,Visible=false};
  f.Controls.Add(bar);bar.BringToFront();
  const string home="https://player.localhost/",room="http://127.0.0.1:33671/";
  var timer=new System.Windows.Forms.Timer{Interval=100};
  string prev=""; int step=0;
  void send(string s)=>File.WriteAllText("command.txt",s);
  bar.Click+=(_,_)=>{v.CoreWebView2.Navigate(home+"index.html");bar.Hide();send("resume");};
  f.Shown+=async(_,_)=>{
   var env=await CoreWebView2Environment.CreateAsync(null,Path.GetFullPath("profile-studio"),new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required"+(roomTest||test?" --mute-audio":"")));
   await v.EnsureCoreWebView2Async(env);var core=v.CoreWebView2;
   core.SetVirtualHostNameToFolderMapping("player.localhost",Path.GetFullPath("ui"),CoreWebView2HostResourceAccessKind.DenyCors);
   core.NavigationStarting+=(_,a)=>a.Cancel=!(a.Uri.StartsWith(home)||a.Uri.StartsWith(room));
   core.NavigationCompleted+=async (_,e)=>{
    if(!roomTest || !core.Source.StartsWith(home) || step>=2)return;
    var id=step++==0?"create":"join";
    await Task.Delay(2200);
    if(core.Source.StartsWith(home))await core.ExecuteScriptAsync("document.getElementById('"+id+"').click()");
   };
   core.NewWindowRequested+=(_,a)=>a.Handled=true;
   core.WebMessageReceived+=(_,e)=>{
    if(!e.Source.StartsWith(home))return;
    var msg=e.TryGetWebMessageAsString();
    if(test&&msg=="ready")File.WriteAllText("ready.txt","ok");
    if(test&&msg.StartsWith("frames:")){File.WriteAllText("frames.txt",msg[7..]);f.WindowState=FormWindowState.Minimized;}
    if(!test&&msg is "pause" or "next")send(msg);
    if(!test&&msg is "create" or "join")send(msg);
   };
   timer.Tick+=(_,_)=>{
    try{
     if(File.Exists("room.go")&&core.Source.StartsWith(home)){
      var role=File.ReadAllText("room.go");File.Delete("room.go");
      core.Navigate(room+"?role="+(role=="create"?"owner":"listener")+(roomTest?"&test=1":""));bar.Show();
     }
     if(File.Exists("back.go")&&core.Source.StartsWith(room)){File.Delete("back.go");bar.PerformClick();}
     if(core.Source.StartsWith(home)&&File.Exists("clock.txt")){
      var t=File.ReadAllText("clock.txt");if(prev!=t){core.PostWebMessageAsString(t);prev=t;}
     }
    }catch(IOException){}
   };
   if(!test)timer.Start();
   core.Navigate(home+"index.html"+(test?"?test":""));
  };
  Application.Run(f);
 }
}



