//! Private pipes to the Echo front end. Only UI metadata leaves the player.
use super::*;
#[path="../echo/frame.rs"] mod frame;
use raw_window_handle::{HasWindowHandle,RawWindowHandle};
#[link(name="user32")]
unsafe extern "system"{fn ShowWindow(hwnd:isize,cmd:i32)->i32;}
fn visible(w:&Window,on:bool){
 if let Ok(h)=HasWindowHandle::window_handle(w){
  if let RawWindowHandle::Win32(hwnd)=h.as_raw(){unsafe {ShowWindow(hwnd.hwnd.get(),if on{5}else{0});}}
 }
 if on{w.activate_window()}
}
fn reply(v:V){let _=writeln!(std::io::stdout().lock(),"{v}");}
pub fn forward(event:&V){
 let mut msg=json!({});
 for key in ["current","duration","pos","muted","paused","volume","mode","queue","history","favorites","liked","cursor","library","account","roomJoined","roomBy","roomQueueCount","tile","stalled","loading","results","busy","more","append","note","report","ink"]{
 if let Some(x)=event.get(key){msg[key]=x.clone()}
 }
 if let Some(x)=event.get("prefs"){msg["dark"]=x["dark"].clone()}
 if let Some(xs)=event.get("items").and_then(V::as_array){msg["items"]=V::Array(xs.iter().map(|t|{
 let mut v=json!({});
 for k in ["id","name","album","artist","dur","genre","year","date","format","fmt","albumartist","disc","track","rate","depth","count","mtime"]{if let Some(a)=t.get(k){v[k]=a.clone()}}
 v
 }).collect())}
 if msg.as_object().is_some_and(|o|!o.is_empty()){reply(msg)}
}
pub fn attach(win:&Window,cx:&mut Context<Player>){
 let (tx,rx)=channel::<V>();
 std::thread::spawn(move||{
 for line in std::io::stdin().lock().lines().map_while(Result::ok){
 if let Ok(v)=serde_json::from_str::<V>(&line){if tx.send(v).is_err(){return}}
 }
 let _=tx.send(json!(["exit"]));
 });
 cx.spawn_in(win,async move |this,app|{
 let mut showing=false;
 let mut overlay=false;
 loop{
 Timer::after(Duration::from_millis(35)).await;
 let events:Vec<_>=rx.try_iter().collect();
 if !showing&&events.is_empty(){continue}
 if app.update(|win,app|this.update(app,|p,c|{
 for a in events{
 match s(&a[0]){
 "exit"=>{p.send(json!(["quit"]));c.quit();return},
 "show"=>{
 let cmd=&a[1];overlay=cmd[0]!="hub";
 p.navigate(&json!(["hub","now"]),win,c);
 p.action(cmd.clone(),win,c);
 frame::apply(win,&a[2]);showing=true;visible(win,true);reply(json!({"stage":true}));
 },
 "mini"=>p.send(json!(["prefs","floating",!p.ui.mini_open])),
 "engine"=>p.send(a[1].clone()),
 _=>{}
 }
 }
 if showing && !p.shown && ((overlay && p.fade<=0.001 && p.hub.page.is_empty()) || (!p.hub.page.is_empty() && p.hub.page!="room")){
 let rect=frame::read(win);visible(win,false);showing=false;reply(json!({"stage":false,"bounds":rect,"route":p.hub.page}));
 }
 if showing{c.notify()}
 })).is_err(){return}
 }
 }).detach();
}

