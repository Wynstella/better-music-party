using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;
static class Program {
 [STAThread] static void Main(){
  ApplicationConfiguration.Initialize();
  var f=new Form{Text="MP • C# benchmark",ClientSize=Environment.GetEnvironmentVariable("BENCH_MODE")=="full"?new Size(1440,900):new Size(960,600),StartPosition=FormStartPosition.CenterScreen,FormBorderStyle=FormBorderStyle.FixedSingle};
  var view=new WebView2{Dock=DockStyle.Fill};f.Controls.Add(view);
  f.Shown+=async(s,e)=>{
   var env=await CoreWebView2Environment.CreateAsync(null,Environment.GetEnvironmentVariable("BENCH_PROFILE"),new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required --mute-audio"));
   await view.EnsureCoreWebView2Async(env);
   view.CoreWebView2.NavigationStarting+=(_,a)=>a.Cancel=!a.Uri.StartsWith("http://127.0.0.1:33671/");
   view.CoreWebView2.NewWindowRequested+=(_,a)=>a.Handled=true;
   view.CoreWebView2.DocumentTitleChanged+=async (_,_)=>{
    if(view.CoreWebView2.DocumentTitle=="MP:hide"){f.WindowState=FormWindowState.Minimized;await Task.Delay(6000);f.Close();}
   };
   view.CoreWebView2.Navigate("http://127.0.0.1:33671/");
  };
  Application.Run(f);
 }
}

