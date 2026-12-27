#![windows_subsystem="windows"]
// Use Windows 11's borderless DWM shadow. Older Windows ignores these hints.
#[cfg(windows)]
fn blend_frame(window:&gpui::Window){
 use raw_window_handle::{HasWindowHandle,RawWindowHandle};
 #[link(name="dwmapi")]
 unsafe extern "system"{fn DwmSetWindowAttribute(hwnd:isize,attribute:u32,value:*const u32,bytes:u32)->i32;}
 if let Ok(handle)=HasWindowHandle::window_handle(window){
   if let RawWindowHandle::Win32(h)=handle.as_raw(){
     for (attribute,value) in [(34,0xfffffffeu32),(33,2u32)]{
       // SAFETY: HWND is borrowed from the live window and DWM copies a DWORD.
       unsafe{DwmSetWindowAttribute(h.hwnd.get(),attribute,&value,4);}
     }
   }
 }
}
mod input;
mod controls;
mod prefs;
mod mini;
mod design;
mod icons;
mod stage;
mod dock;
mod workspace;
mod party;
mod lyrics;
mod view;
mod hub;
mod echo_link;
mod echo_grid;
mod preview;
mod panels;
mod rows;
mod discovery;
mod queue;
mod catalog;
mod reports;
mod portrait;
use gpui::*;
use serde_json::{Value as V,json};
use std::{time::{Duration,Instant},sync::{Arc,mpsc::*},fs,io::{BufReader,BufRead,Write},process::{Command,Stdio,ChildStdin},os::windows::process::CommandExt,borrow::Cow,collections::HashMap};
use base64::Engine;
type Pic=Arc<Image>;
fn picture(p:&str)->Option<Pic>{
 let bytes=fs::read(p).ok()?;
 Some(Arc::new(Image::from_bytes(if p.ends_with(".jpg"){ImageFormat::Jpeg}else{ImageFormat::Png},bytes)))
}
fn embedded_image(value:&V,format:ImageFormat)->Option<Pic>{
 base64::engine::general_purpose::STANDARD.decode(s(value)).ok().filter(|b|!b.is_empty()).map(|b|Arc::new(Image::from_bytes(format,b)))
}
fn s(x:&V)->&str{x.as_str().unwrap_or("")}
fn num(x:&V)->f32{x.as_f64().unwrap_or(0.) as f32}
fn arr(x:&V)->&[V]{x.as_array().map(|v|v.as_slice()).unwrap_or(&[])}
fn clock(v:f32)->String{format!("{}:{:02}",v as i32/60,v as i32%60)}
fn line_width(t:&str)->f32{t.chars().map(|c|if c==' '{0.34}else if c.is_ascii_uppercase(){0.76}else if c.is_ascii(){0.56}else{1.03}).sum()}
fn ease(t:f32)->f32{let u=t.clamp(0.,1.);u*u*(3.-2.*u)}
fn r(x:f32,y:f32,w:f32,h:f32)->Div{div().absolute().left(px(x)).top(px(y)).w(px(w)).h(px(h))}
fn text(x:f32,y:f32,w:f32,z:f32,t:impl Into<SharedString>)->Div{
 r(x,y,w,z*1.5).text_size(px(z)).line_height(px(z*1.45)).truncate().child(t.into())
}
fn glass(x:f32,y:f32,w:f32,h:f32)->Div{
 r(x,y,w,h).rounded(px(h.min(50.)/2.)).bg(rgba(0xfffaff74)).border_1().border_color(rgba(0xffffff99)).shadow_lg()
}
fn btn(x:f32,y:f32,w:f32,h:f32,t:impl Into<SharedString>,a:V,cx:&mut Context<Player>)->Stateful<Div>{
 glass(x,y,w,h).bg(rgba(0xffffff39)).shadow_none().id(SharedString::from(format!("{x}:{y}:{}",a[0]))).flex().justify_center().items_center().text_size(px(14.)).font_weight(FontWeight::SEMIBOLD).cursor_pointer().hover(|e|e.bg(rgba(0x948bba55))).child(t.into())
 .on_click(cx.listener(move|p,_,win,cx|p.action(a.clone(),win,cx)))
}
struct Player{
 hub:hub::Hub,
 book_state:portrait::Archive,
 metrics:Arc<WindowTextSystem>,ui:stage::Ui,
 clip_cache:Entity<RetainAllImageCache>,clip_key:String,
 browser:panels::Browse,data:V,map:HashMap<String,V>,rx:Receiver<V>,tx:ChildStdin,focus:FocusHandle,input:Entity<input::TextInput>,
 tab:String,shown:bool,changed:Instant,fade:f32,anchor:(f32,f32),scroll:f32,visible:Vec<V>,query:String,cloud:(String,String),
 art:Pic,bg:Pic,old:Option<(Pic,Pic)>,switched:Instant,qr:Option<Pic>,room_qr:Option<Pic>,toast:Instant,stamp:Instant,born:Instant,
 drag:Option<f32>,test:bool,frames:Vec<f64>,done:bool,started:Option<Instant>,phase:usize,
}
impl Player{
 fn send(&mut self,a:V){if writeln!(self.tx,"{}",a).is_err(){self.data["note"]=json!("播放引擎已退出，请重开播放器");self.toast=Instant::now()}}
 fn pos(&self)->f32{num(&self.data["pos"])+if self.data["paused"]==false&&self.data["stalled"]!=true{self.stamp.elapsed().as_secs_f32().min(0.35)*self.data["playSpeed"].as_f64().unwrap_or(1.)as f32}else{0.}}
 fn receive(&mut self,mut e:V){
   if e.get("protocol").is_some()&&e["protocol"]!=2{self.toast_msg("播放引擎版本不匹配，请检查安装目录");return}
   if e["roomJoined"]==false&&self.tab=="party"{self.shown=false;self.changed=Instant::now();}
   if self.tab=="desk"&&e.get("desk").is_some()&&e["desk"]["key"]!=self.data["desk"]["key"]{self.ui.controls.last_tab=self.ui.now;}
   if let Some(v)=e.get("cardImage"){
     if let Some(pic)=embedded_image(&v[1],ImageFormat::Jpeg){
       let active=[s(&self.data["requestCard"]["id"]),s(&self.data["nextCard"]["id"])];
       self.browser.tiles.retain(|k,_|!k.starts_with("notice-")||active.contains(&k.as_str()));
       if active.contains(&s(&v[0])){self.browser.tiles.insert(s(&v[0]).to_owned(),pic);}
     }
     return
   }
   if e["roomActive"].is_boolean(){self.ui.notices.clear();self.data["requestCard"]=V::Null;}
   if e["requestCard"].is_object(){
     self.ui.notices.retain(|(_,at)|self.ui.now-*at<4.8);
     self.ui.notices.insert(0,(e["requestCard"].clone(),self.ui.now));
     self.ui.notices.truncate(3);
     self.data["requestTime"]=json!(self.ui.now);}
   
   if e.get("current").is_some(){
     self.data["duration"]=V::Null;
     self.data["trackOffset"]=json!(0.);
     let old=s(&self.data["current"]);
     if old.starts_with('r')&&old!=s(&e["current"]){self.map.remove(old);}
   }
   self.book_state.receive(&mut e);
   if let Some(v)=e.as_object_mut().unwrap().remove("avatar"){
     self.browser.avatar=base64::engine::general_purpose::STANDARD.decode(s(&v)).ok().filter(|b|!b.is_empty()).map(|b|Arc::new(Image::from_bytes(ImageFormat::Jpeg,b)));
   }
   if let Some(profile)=e.get_mut("portrait"){
    self.browser.covers=arr(&profile["covers"]).iter().filter_map(|v|base64::engine::general_purpose::STANDARD.decode(s(v)).ok().filter(|v|!v.is_empty()).map(|b|Arc::new(Image::from_bytes(ImageFormat::Jpeg,b)))).collect();
    profile["covers"]=V::Null;
   }
   if let Some(tile)=e.get("tile"){
    let k=s(&tile[0]).to_owned();self.browser.pending.remove(&k);
    if self.browser.tiles.len()>188{
      let used:std::collections::HashSet<_>=self.visible.iter().skip(((self.scroll/63.)as usize).saturating_sub(28)).take(60).map(s).collect();
      self.browser.tiles.retain(|id,_|used.contains(id.as_str())||self.hub.keep.contains(id));
    }
    if let Some(pic)=picture(s(&tile[1])){self.browser.tiles.insert(k,pic);}else{self.browser.art_error.insert(k);}
    return
   }
   if e.get("results").is_some()||e["busy"]==false{self.browser.more=false;}
   if let Some(v)=e.as_object_mut().unwrap().remove("sleeve_tone"){self.browser.sleeve_tone=embedded_image(&v,ImageFormat::Png)}
   if let Some(V::Object(extra))=e.as_object_mut().unwrap().remove("supplement"){
    if self.tab=="detail"&&self.data["detail"]["kind"]=="song"{for (k,v) in extra{self.data["detail"][k]=v}}
   }
   if let Some(v)=e.get("albumsAdded"){
    if self.tab=="detail"&&self.data["detail"]["kind"]=="artist"{
     self.data["detail"]["albumMore"]=e["albumMore"].clone();
     let mut ids=arr(&self.data["detail"]["albums"]).to_vec();let before=ids.len();
     for id in arr(v){if !ids.contains(id){ids.push(id.clone())}}
     if ids.len()==before{self.data["detail"]["albumMore"]=json!(false)}
     self.data["detail"]["albums"]=V::Array(ids);
     self.browser.more=false;self.filter()
    }
   }
   if let Some(v)=e.get("subscription"){self.data["detail"]["subscribed"]=v.clone()}
   if let Some(meta)=e.get("detail"){
    if self.tab!="detail"||self.data["detail"]["kind"]!=meta["kind"]||self.data["detail"]["id"]!=meta["id"]{return}
    self.browser.hero_tone=embedded_image(&meta["tone"],ImageFormat::Png);
    if let Some(pic)=picture(s(&meta["pic"])){
     self.browser.hero_alt=self.browser.hero.take().map(|old|(old,self.ui.now));
     self.browser.hero=Some(pic)
    }
   }
   if e.get("note").is_some(){self.toast=Instant::now()}
   if e.get("pos").is_some(){
     let mut value=num(&e["pos"]);
     if e["paused"]==false && e["stalled"]!=true && e.get("current").is_none(){
       if let Some(sample)=e["sampleTime"].as_f64(){
         let now=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs_f64();
         value+=(now-sample).clamp(0.,0.25)as f32*self.data["playSpeed"].as_f64().unwrap_or(1.)as f32;
       }
       let delta=value-self.pos();
       if self.data["paused"]==false&&self.data["stalled"]!=true&&delta.abs()<0.055{
          value-=delta*0.65;
       }
     }
     e["pos"]=json!(value);
     self.stamp=Instant::now()
   }
   if e.get("lines").is_some(){self.ui.stage.reset()}
   if e.get("current").is_some(){self.data["duration"]=V::Null;self.data["info"]=V::Null}
   if e.get("current").is_some()&&s(&e["current"]).is_empty(){self.art=picture("art0.png").unwrap();self.bg=picture("haze.png").unwrap()}
   if let Some(t)=e.as_object_mut().unwrap().remove("roomQR"){self.room_qr=embedded_image(&t,ImageFormat::Png);}
   if let Some(t)=e.get("qr"){
    self.qr=if s(t).is_empty(){None}else{base64::engine::general_purpose::STANDARD.decode(s(t)).ok().map(|b|Arc::new(Image::from_bytes(ImageFormat::Png,b)))};
    e.as_object_mut().unwrap().remove("qr");
   }
   if e.get("art").is_some() && let(Some(a),Some(b))=(picture(s(&e["art"])),picture(s(&e["wash"]))){
    self.old=Some((self.art.clone(),self.bg.clone()));self.switched=Instant::now();self.art=a;self.bg=b;
   }
   if let Some(V::Array(items))=e.as_object_mut().unwrap().remove("items"){for x in items{self.map.insert(s(&x["id"]).into(),x);}}
   if e["append"]==true{let mut v=arr(&self.data["results"]).to_vec();v.extend_from_slice(arr(&e["results"]));e["results"]=V::Array(v)}
   if e.get("account").is_some()&&self.data["account"]!=e["account"]{
      self.browser.account_lists.clear();self.browser.dates.clear();self.browser.last_list=None;
      if !s(&e["account"]).is_empty()&&self.shown&&self.tab=="lists"&&!self.test{self.page("lists","",0)}
   }
   if e.get("results").is_some(){
    match self.cloud.0.as_str(){
     "lists"=>{self.browser.account_lists=arr(&e["results"]).to_vec();self.browser.last_list=Some(Instant::now())},
     "dates"=>self.browser.dates=arr(&e["results"]).to_vec(),_=>{}
    }
   }
   if e.get("library").is_some(){self.browser.art_error.clear()}
   let refresh=["detail","results","queue","library","history","favorites","orders","dayTracks"].iter().any(|k|e.get(*k).is_some());
   self.data.as_object_mut().unwrap().append(e.as_object_mut().unwrap());
   if refresh{self.filter();self.hub.dirty=true}
 }
 fn page(&mut self,page:&str,arg:&str,n:usize){
    self.cloud=(page.into(),arg.into());
    if n==0{self.data["results"]=json!([]);self.data["more"]=json!(false);self.visible.clear();self.top();}
    self.data["busy"]=json!(true);
    self.send(json!(["page",page,arg,n]));
 }
 fn open(&mut self,tab:&str,win:&mut Window,cx:&mut Context<Self>){
   if tab=="party"&&!self.shown{self.navigate(&json!(["hub","room"]),win,cx);return}
   let tab=if tab=="queue"&&self.data["roomJoined"]==true{"party"}else{tab};
   self.top();self.ui.controls.listening=None;self.browser.page_from=None;
   self.browser.note_input=false;self.browser.entered=false;self.browser.playlist.clear();
   if tab=="login" && self.data["hostTools"].is_object(){self.send(json!(["host_status"]))}
   if tab=="local" && !matches!(self.tab.as_str(),"local"|"fav"){self.browser.filter.clear()}
   self.ui.controls.last_tab=self.ui.now;self.ui.controls.slider=None;
   if tab!="detail" {self.send(json!(["cancel_page"]));self.browser.nav.clear();self.browser.flip=None;self.send(json!(["cancel_detail"]))}
   self.browser.multi=false;self.browser.selected.clear();self.browser.hover=None;self.browser.more=false;
   if controls::is_archive(tab){self.book_open(tab)}else if tab!="detail"{self.book_state.dismiss()}
   self.browser.section.clear();
   
   if !self.shown{self.anchor=(win.mouse_position().x.into(),win.mouse_position().y.into());self.changed=Instant::now();}
   if self.tab=="login"&&tab!="login"&&s(&self.data["account"]).is_empty(){self.send(json!(["cancel"]))}
   self.shown=true;self.tab=tab.into();self.scroll=0.;self.query.clear();self.replace_input("",cx);win.focus(&self.focus);
   if tab=="lists" && self.browser.last_list.is_some_and(|a|a.elapsed().as_secs()<600) {
     self.cloud=("lists".into(),"".into());self.data["results"]=json!(self.browser.account_lists);self.data["more"]=json!(!self.browser.account_lists.is_empty() && self.browser.account_lists.len()%100==0);
   }else if matches!(tab,"daily"|"lists"|"dates"|"week"|"alltime"|"cloudrecent") && !s(&self.data["account"]).is_empty(){self.page(tab,"",0)}
   else if matches!(tab,"search"|"daily"|"lists"|"dates"|"week"|"alltime"|"cloudrecent"){self.data["results"]=json!([]);self.data["more"]=json!(false);}
   if tab=="search"{win.focus(&self.input.read(cx).focus_handle(cx))} if tab=="audio"||tab=="devices"{self.send(json!(["devices"]))}
   self.filter();
 }
 fn run_search(&mut self,cx:&mut Context<Self>){
   if self.browser.note_input{self.save_note(cx);return}
   let q:String=self.input.read(cx).content.trim().chars().take(100).collect();self.query=q.clone();self.top();
   if self.tab=="search"{
    if q.is_empty(){self.send(json!(["cancel_page"]));self.data["results"]=json!([]);self.data["more"]=json!(false);self.filter()}
    else{
     self.browser.recent_queries.retain(|a|a!=&q);self.browser.recent_queries.insert(0,q.clone());self.browser.recent_queries.truncate(5);self.page("search",&q,0)
    }
   }else{self.filter()}
 }
 fn action(&mut self,a:V,win:&mut Window,cx:&mut Context<Self>){
   let op=s(&a[0]);
   if op=="hub"{self.navigate(&a,win,cx);return}
   if op=="hub_play"{let n=num(&a[1])as usize;if n<self.hub.rows.len(){self.send(json!(["list",self.hub.rows,n]))}return}
   if op=="hub_batch"{self.send(json!(["batch",self.hub.rows]));return}
   if op=="party_tab"&&self.room_qr.is_some(){self.room_qr=None;self.send(json!(["room","cancel"]));}
   if self.tab=="party"&&(matches!(op,"close"|"open"|"desk")||op=="room"&&a[1]=="cancel"){
     self.room_qr=None;self.send(json!(["room","cancel"]));
   }
   if op=="shared_picker"{self.open("party",win,cx);self.action(json!(["party_tab","shared"]),win,cx);return}
   if op!="rowmenu"{self.browser.row_menu=None}
   if op!="menu"{self.ui.controls.menu.clear()}
   if self.archive_action(op,&a,win,cx)||self.record_action(op,&a,win,cx)||self.browse_action(op,&a,win,cx){cx.notify();return}
   match op{
    "win_min"=>win.minimize_window(),
    "win_zoom"=>{
      if win.is_maximized(){
        use raw_window_handle::{HasWindowHandle,RawWindowHandle};
        #[link(name="user32")]
        unsafe extern "system"{fn ShowWindowAsync(hwnd:isize,cmd:i32)->i32;}
        if let Ok(h)=HasWindowHandle::window_handle(&*win){
          if let RawWindowHandle::Win32(handle)=h.as_raw(){
            // GPUI's zoom() on Windows only maximizes. SW_RESTORE is asynchronous.
            unsafe{ShowWindowAsync(handle.hwnd.get(),9);}
          }
        }
      }else{win.zoom_window()}
    },
    "win_close"=>{self.send(json!(["quit"]));win.remove_window();return},
    "locked"=>self.toast_msg("当前房间未开放这项操作"),
    "fullscreen"=>{win.toggle_fullscreen();},
    "draft"=>{
      self.browser.section="chat".into();self.top();
      let draft=format!("{}{}",s(&a[1]),self.input.read(cx).content);
      self.replace_input(&draft,cx);win.focus(&self.input.read(cx).focus_handle(cx));
    },
    "party_send"=>{
      if self.browser.section=="shared"{self.replace_input("",cx);self.top();cx.notify();return}
      let text=self.input.read(cx).content.trim().to_string();
      if !text.is_empty(){if let Some(name)=text.strip_prefix("/昵称 "){self.send(json!(["room","rename",name]))}else{self.send(json!(["room","chat",text]))}
      self.replace_input("",cx);}
    },
    "party_tab"=>{if self.browser.section=="shared"||a[1]=="shared"{self.replace_input("",cx);}
      if a[1]=="shared"{self.send(json!(["room","shared"]))}self.browser.section=s(&a[1]).to_string();
      if self.browser.section=="shared"{self.input.update(cx,|i,c|{i.assign("","搜索房间共享曲库");c.notify()});}
      self.top();self.ui.controls.last_tab=self.ui.now;win.focus(&self.focus)},
    "join_clip"=>{let url=cx.read_from_clipboard().and_then(|x|x.text()).unwrap_or_default();self.send(json!(["join",url.trim()]))},
    "menu"=>{let k=s(&a[1]);let v=&mut self.ui.controls.menu;if v==k{v.clear()}else{*v=k.to_string()}},
    "key"=>self.ui.controls.listening=Some(num(&a[1])as usize),
    "prefs"=>{self.ui.controls.menu.clear();if let Some(k)=a[1].as_str(){self.data["prefs"][k]=a[2].clone();}self.send(a)},
    "freeze"=>{let mut v=num(&self.data["prefs"]["speed"])as i32;
      if v==0{v=if self.ui.controls.remembered_speed>0{self.ui.controls.remembered_speed}else{100}}
      else{self.ui.controls.remembered_speed=v;v=0}
      self.send(json!(["prefs","speed",v]))
    },
    "detail"=>{let kind=s(&a[1]);let id=s(&a[2]);if self.tab!="detail"||self.data["detail"]["kind"]!=kind||self.data["detail"]["id"]!=id{self.drill(kind,id,a[3].is_array().then(||[num(&a[3][0]),num(&a[3][1]),num(&a[3][2])]),win,cx)}}
    "section"=>{self.browser.section=s(&a[1]).to_owned();}
    "back"=>self.back(win,cx),
    "expand"=>self.browser.expanded=!self.browser.expanded,
    "lookup"=>{self.open("search",win,cx);self.replace_input(s(&a[1]),cx);self.run_search(cx)}
    "albums"=>{self.browser.albums=a[1]==true;self.query.clear();self.replace_input("",cx);win.focus(&self.focus);self.scroll=0.;self.ui.controls.scrolling=0.;self.browser.multi=false;self.browser.selected.clear();self.ui.controls.last_tab=self.ui.now;self.filter()}
    "multi"=>{self.browser.multi=!self.browser.multi;self.browser.selected.clear()}
    "mark"=>{let v=&mut self.browser.selected;if v.contains(&a[1]){v.retain(|i|i!=&a[1])}else{v.push(a[1].clone())}}
    "addmarked"=>{if !self.browser.selected.is_empty(){self.send(json!(["batch",self.browser.selected]));self.browser.selected.clear();self.browser.multi=false}}
    "provider"=>{self.open("search",win,cx);self.page(s(&a[1]),"",0)},
    "desk"=>{if self.tab!="desk"||!self.shown{self.open("desk",win,cx)}self.send(a)},
    "desk_clip"=>{let v=cx.read_from_clipboard().and_then(|x|x.text()).unwrap_or_default();self.send(json!(["desk",a[1],a[2],v.trim()]))},
    "local_query"=>{self.open("local",win,cx);self.query=s(&a[1]).to_owned();self.replace_input(s(&a[1]),cx);self.filter()},
    "open"=>self.open(s(&a[1]),win,cx),
    "close"=>{self.book_state.dismiss();self.ui.controls.menu.clear();self.ui.controls.listening=None;self.ui.controls.slider=None;self.shown=false;self.changed=Instant::now();win.focus(&self.focus);if self.tab=="login"&&s(&self.data["account"]).is_empty(){self.send(json!(["cancel"]))}},
    "search"=>self.run_search(cx),
    "more"=>{let (k,v)=self.cloud.clone();self.page(&k,&v,self.visible.len())}
    "pick"=>{let n=num(&a[1]) as usize;
     if let Some(id)=self.visible.get(n){
      if let Some(p)=s(id).strip_prefix('d'){let p=p.to_owned();self.tab="past".into();self.page("past",&p,0)}
      else if let Some(p)=s(id).strip_prefix('p'){let p=p.to_owned();self.tab="playlist".into();self.page("playlist",&p,0)}
      else if self.tab=="queue"{self.send(json!(["index",n+self.queue_start()]))}
      else{self.send(json!(["list",self.visible,n]))}
     }
    }
    _=>self.send(a)
   }
   cx.notify()
 }
 fn sheet(&self,x:f32,y:f32,win:&Window,c:&mut Context<Self>)->Div{
   match self.tab.as_str(){
    "desk"=>self.workspace(x,y,c),
    "party"=>self.party(x,y,c),
    tab if controls::is_settings(tab)=>self.settings(x,y,c),
    tab if controls::is_archive(tab)=>self.book(x,y,win,c),
    "detail"=>self.catalog(x,y,win,c),
    "queue"|"recent"=>self.queue_sheet(x,y,c),
    _=>self.discover(x,y,c)
   }
 }
}
impl Render for Player{
 fn render(&mut self,w:&mut Window,cx:&mut Context<Self>)->impl IntoElement{
  while let Ok(e)=self.rx.try_recv(){self.receive(e)}
  if self.clip_key!=s(&self.data["clip"]){
    self.clip_cache.update(cx,|cache,app|cache.clear(w,app));
    self.clip_key=s(&self.data["clip"]).to_owned();
  }

  let width:f32=w.viewport_size().width.into();let height:f32=w.viewport_size().height.into();

  if self.test&&self.done&&self.started.unwrap().elapsed().as_secs_f32()>15.9{let _=fs::write("after.txt",self.pos().to_string());cx.quit()}
  if self.test&&!self.ui.preview.enabled&&!self.done&&self.data["paused"]==false && self.data["art"].is_string(){
    let t=self.started.get_or_insert_with(Instant::now).elapsed().as_secs_f32();
    self.frames.push(1000.*t as f64);
    if self.frames.len()==2{let _=fs::write("ready.txt","ok");}
    if std::env::var_os("MP_SOLO_FX_TEST").is_some(){
      for(i,(time,tab))in [(4.4,"portrait"),(6.3,"privacy"),(7.6,"lyrics"),(8.9,"lists")].iter().enumerate(){
        if t>*time&&self.phase==i{self.phase+=1;self.open(tab,w,cx)}
      }
    }else if std::env::var_os("MP_PANELS").is_some(){
      let id=s(&self.data["current"]).to_string();
      for(i,time)in [0.6,2.1,3.6,4.8,6.,7.4,8.8].iter().enumerate(){
       if t>*time && self.phase==i{self.phase+=1;
       match i{0=>self.subpage("artist",&id,w,cx),1=>self.subpage("album",&id,w,cx),2=>self.back(w,cx),3=>self.open("look",w,cx),4=>self.action(json!(["prefs","dark",true]),w,cx),5=>self.open("book",w,cx),_=>self.open("lists",w,cx)}
       }
      }
    }else{
    for(i,(time,key))in [(1.4,"local"),(3.6,""),(4.6,"next"),(6.4,"queue"),(8.7,"")].iter().enumerate(){
      if t>*time && self.phase==i{self.phase+=1;
        match *key{""=>self.action(json!(["close"]),w,cx),"next"=>self.send(json!(["next"])),_=>self.open(key,w,cx)}
      }
    }
    if self.tab=="local"&&self.shown{self.scroll=(t-1.4)*980.;}
    }
    if t>10.{
      self.done=true;
      let _=fs::write("frames.txt",json!({"frames":self.frames,"stats":{"count":arr(&self.data["library"]).len(),"phase":self.phase,"lyrics":arr(&self.data["lines"]).len(),"position":self.pos(),"cursor":self.data["cursor"],"width":width,"height":height}}).to_string());
      w.minimize_window();
      cx.spawn(async move |_,app|{Timer::after(Duration::from_secs(7)).await;let _=app.update(|a|a.quit());}).detach()
    }
  }
  self.frame(w,cx)
 }
}
impl Drop for Player{fn drop(&mut self){let _=writeln!(self.tx,"[\"quit\"]");}}
#[link(name="kernel32")]
unsafe extern "system" {fn CreateMutexW(p:*mut std::ffi::c_void,owner:i32,name:*const u16)->*mut std::ffi::c_void;fn GetLastError()->u32;}
fn main(){
 let dir=std::env::current_exe().unwrap().parent().unwrap().to_path_buf();std::env::set_current_dir(dir).unwrap();
 let test=std::env::args().any(|s|s=="--bench");
 let linked=std::env::args().any(|s|s=="--echo-host");
 use std::hash::{Hash,Hasher};
 let mut location=std::collections::hash_map::DefaultHasher::new();
 std::env::current_exe().ok().map(|p|if linked{p.with_file_name("mp-solo.exe")}else{p}).hash(&mut location);
 let installation=location.finish();
 let mutex:Vec<u16>=format!("Local\\MPSolo-{installation}-{test}\0").encode_utf16().collect();
 unsafe{if CreateMutexW(std::ptr::null_mut(),0,mutex.as_ptr()).is_null()||GetLastError()==183{return}}
 let mut command=Command::new("py");command.args(["-3","-X","utf8","engine.py"]);
 if test||linked&&std::env::args().any(|s|s=="--quiet-test"){command.arg("--bench");}
 let mut engine=command.creation_flags(0x08000000).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().unwrap();
 let tx=engine.stdin.take().unwrap();let mut output=BufReader::new(engine.stdout.take().unwrap());
 let (send,rx)=channel();
 std::thread::spawn(move||{
   let mut buf=String::new();
   while let Ok(n)=output.read_line(&mut buf){if n==0{break}
    if let Ok(v)=serde_json::from_str::<V>(&buf){if linked{echo_link::forward(&v)}if send.send(v).is_err(){break}}
    buf.clear();
   }
   let _=send.send(json!({"note":"播放引擎退出，请重新启动"}));let _=engine.wait();
 });
 Application::new().with_assets(icons::Symbols).run(move|cx|{
   input::bind(cx);
   let fonts=["title.ttf","OutfitVF.ttf","SoloDisplay.ttf","NotoSansSC-VF.ttf","NotoSerifSC-VF.ttf"].iter().filter_map(|p|fs::read(p).ok().map(Cow::Owned)).collect();
   let _=cx.text_system().add_fonts(fonts);
   let b=Bounds::centered(None,size(px(1100.),px(680.)),cx);
   let primary=cx.open_window(WindowOptions{show:!linked,focus:!linked,titlebar:None,window_bounds:Some(WindowBounds::Windowed(b)),window_min_size:Some(size(px(980.),px(625.))),..Default::default()},move|win,cx|{
     #[cfg(windows)] blend_frame(win);
     win.set_window_title("音趴  ·  音乐中心");
     let focus=cx.focus_handle();win.focus(&focus);
     let input=cx.new(input::new);
     cx.new(move|cx:&mut Context<Player>|{
       if linked{echo_link::attach(win,cx);}
       cx.observe(&input,|p,_,c|{p.live_filter(c);c.notify()}).detach();
       cx.spawn(async move |this,app|{loop{
        Timer::after(Duration::from_millis(110)).await;
        if this.update(app,|p,cx|{while let Ok(e)=p.rx.try_recv(){p.receive(e)}if p.test&&p.done{let _=fs::write("after.txt",p.pos().to_string());}cx.notify()}).is_err(){break}
       }}).detach();
       let now=Instant::now();
       Player{hub:hub::Hub::new(test||linked),book_state:Default::default(),metrics:win.text_system().clone(),ui:stage::Ui{preview:preview::Preview{enabled:test && std::env::var_os("MP_PARITY").is_some(),..Default::default()},..Default::default()},clip_cache:RetainAllImageCache::new(cx),clip_key:String::new(),browser:Default::default(),data:json!({}),map:HashMap::new(),rx,tx,focus,input,tab:"local".into(),shown:false,changed:now-Duration::from_secs(2),fade:0.,anchor:(0.,0.),scroll:0.,visible:vec![],query:String::new(),cloud:(String::new(),String::new()),art:picture("art0.png").unwrap(),bg:picture("haze.png").unwrap(),old:None,switched:now,qr:None,room_qr:None,stamp:now,toast:now,born:now,drag:None,test,frames:vec![],done:false,started:None,phase:0}
     })
   }).unwrap();
   let primary:AnyWindowHandle=primary.into();
   cx.on_window_closed(move|a|{if !a.windows().contains(&primary){a.quit()}}).detach();if !linked{cx.activate(true)}
 });
}



