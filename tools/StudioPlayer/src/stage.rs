use super::*;
use crate::design::*;
#[derive(Default)]
pub struct Ui {
 pub notices:Vec<(V,f32)>,
 pub width:f32,pub height:f32,pub dpi:f32,pub now:f32,pub pointer:(f32,f32),
 pub down:Option<(f32,f32)>,pub scrolled:bool,pub scene:Scene,pub capsule:Tween,pub buttons:Tween,
 pub expand_until:f32,pub rail:(f32,f32),pub stage:crate::lyrics::Rail,
 pub mini_open:bool,pub mini_handle:Option<WindowHandle<crate::mini::Mini>>,pub controls:crate::controls::Controls,pub motion:Reveal,pub preview:crate::preview::Preview,
}
#[derive(Default)]
pub struct Reveal {pub start:f32,pub progress:f32,pub from:f32,pub was_open:bool}
impl Reveal {
 pub fn advance(&mut self,open:bool,t:f32,instant:bool)->f32{
  if self.was_open!=open{self.start=t;self.from=self.progress;self.was_open=open}
  let u=(t-self.start)/((if open{0.29}else{0.2})*(self.from-if open{1.}else{0.}).abs().max(0.22));
  self.progress=if instant{if open{1.}else{0.}}else if open{
    lerp(self.from,1.,bezier(u,0.26,0.62,0.23,1.))
  }else{lerp(self.from,0.,bezier(u,0.35,0.04,0.62,0.48))};
  self.progress
 }
}
#[derive(Clone,Copy)]
pub struct Layout{
 pub w:f32,pub h:f32,pub edge:f32,pub x:f32,pub y:f32,pub column:f32,pub title:f32,pub credits:f32,
 pub album:f32,pub ax:f32,pub ay:f32,pub ly:f32,pub lh:f32,pub credit_y:f32,pub by:f32,
}
impl Layout {
 pub fn new(w:f32,h:f32)->Self{
  let edge=(w*0.016).clamp(14.,30.);
  let x=(w*0.067).clamp(36.,130.); let gap=(w*0.03).clamp(24.,56.);
  let col=(w-2.*x-gap)/2.12;
  let album=col.min(650.).min(0.58*h);
  let title=(w*0.0415).clamp(32.,68.);
  let credits=(w*0.0123).clamp(13.,17.);
  let credit=title*2.*1.14+9.;
  let by=credit+credits*2.*1.45+8.;
  let lyric=by+18.+(0.03*h).clamp(14.,27.);
  let lh=(0.41*h).clamp(199.,460.);
  let total=(lyric+lh).max(album);
  let y=84.+((h-208.-total)*0.5).max(0.);
  let start=y+(total-lh-lyric)*0.5;
  Self{w,h,edge,x,y:start,column:col*1.12,title,credits,album,ax:w-x-album,ay:y+(total-album)*0.5,
   ly:start+lyric,lh,credit_y:start+credit,by:start+by}
 }
}
impl Player{
 pub fn header(&self,g:Layout,win:&Window,c:&mut Context<Self>)->Div{
  let name=s(&self.data["account"]);let dark=self.dark();
  let (mut t,profile)=(String::new(),self.browser.avatar.clone());
  t.push(name.chars().next().unwrap_or('音'));
  let profile=if let Some(pic)=profile{
    r(0.,0.,32.,32.).child(img(pic).size_full().object_fit(ObjectFit::Cover).rounded_full())
  }else{
    line(0.,0.,32.,32.,14.,600.,t).text_center().text_color(rgb(if dark{0xddfff6}else{0x246b5a}))
  };
  let mut x=g.w-g.edge;
  let mut header=r(0.,0.,g.w,74.);
  if !win.is_fullscreen(){
    x-=113.;
    header=header.child(r(g.edge+193.,7.,x-g.edge-320.,48.).window_control_area(WindowControlArea::Drag));
    let mut buttons=self.pill(x+10.,20.,103.,34.);
    for (i,(action,symbol)) in [("win_min","wmin"),("win_zoom",if win.is_maximized(){"wrestore"}else{"wmax"}),("win_close","close")].into_iter().enumerate(){
      buttons=buttons.child(press(3.+32.*i as f32,2.,30.,28.,json!([action]),c).rounded_full()
       .hover(move|v|v.bg(if i==2{rgba(0xe03d4e99)}else{rgba(0xffffff65)}))
       .child(icon(symbol,9.,8.,12.,ink(dark))));
    }
    header=header.child(buttons);
  }
  let attached=self.data["roomActive"]==true;
  header
   .child(self.pill(g.edge+95.,21.,94.,32.)
     .child(press(-1.,-1.,94.,32.,json!(["quick"]),c).rounded_full().hover(|e|e.bg(rgba(0xffffff52)))
       .child(line(0.,0.,94.,32.,13.,580.,if attached{"退出同听"}else{"一键同听"}).text_center())))
   .child(self.pill(g.edge,21.,86.,32.).cursor_pointer().hover(|e|e.bg(rgba(0xffffff69)))
     .on_mouse_down(MouseButton::Left,c.listener(|p,_,w,c|p.action(json!(["hub","home"]),w,c)))
     .child(line(0.,0.,82.,30.,14.,650.,"音趴 · 首页").text_center()))
   .child(press(x-80.,21.,32.,32.,json!(["open","book"]),c).rounded_full().bg(rgb(if dark{0x264e49}else{0xe0f1eb})).child(profile))
   .child(icon_action("expand",x-120.,21.,32.,16.,ink(dark),json!(["fullscreen"]),c))
   .child(self.pill(x-40.,17.,40.,40.).child(icon_action("gear",-1.,-1.,40.,16.,ink(dark),json!(["open","audio"]),c)))
 }
 pub fn sleeve(&self,g:Layout,pos:f32,blend:f32)->Div{
  let d=&self.data;let mut base=r(g.ax,g.ay,g.album,g.album);
  let radius=(g.w*0.014).clamp(12.,22.);
  let mut pulse=0.;
  if d["paused"]==false&&d["prefs"]["pulse"]==true{
   let beat=arr(&d["beat"]);let k=pos*12.5;
   if let Some(v)=beat.get(k as usize){
     pulse=lerp(num(v),beat.get(k as usize+1).map(num).unwrap_or(num(v)),ease(k.fract())).powi(2);
   }
  }
  let glow=self.song_ink();
  base=base.rounded(px(radius)).shadow(vec![
   shadow(glow,0.56,12.,28.+21.*pulse,4.+12.*pulse),
   shadow(0x061d30,0.2,16.,21.,0.)])
   .on_mouse_down(MouseButton::Left,|e,w,_|{if e.click_count==2{w.toggle_fullscreen()}});
  let still=|im:Pic|img(im).absolute().size_full().object_fit(ObjectFit::Cover).rounded(px(radius));
  if let Some((old,_))=&self.old{base=base.child(still(old.clone()))}
  base=base.child(still(self.art.clone()).opacity(if self.old.is_some(){blend}else{1.}));
  if d["prefs"]["animated"]==true&&!s(&d["clip"]).is_empty()&&d["paused"]==false{
   base=base.child(img(std::path::PathBuf::from(s(&d["clip"]))).image_cache(&self.clip_cache).id("cover-motion").absolute().size_full().object_fit(ObjectFit::Cover).rounded(px(radius)));
  }
  base
 }
 pub fn heading(&self,g:Layout,w:&Window,c:&mut Context<Self>)->Div{
  let d=&self.data;let id=s(&d["current"]);let item=self.map.get(id).unwrap_or(&V::Null);
  let title=if id.is_empty(){"把此刻，交给音乐"}else{s(&item["name"])};
  let mut pane=r(g.x,g.y,g.column,g.ly-g.y);
  let mut headline=press(0.,0.,g.column,g.title*2.*1.14,json!(["detail","song",id]),c);
  let (f,sz)=(title_font(),g.title);
  let fragments=crate::lyrics::wrap(w,title,sz,g.column,f.clone(),2);
  for (i,range) in fragments.iter().enumerate(){
    let overflow=i==1&&range.end<title.len();
    let label=if overflow{format!("{}…",title[range.clone()].trim_end())}else{title[range.clone()].to_owned()};
    headline=headline.child(line(0.,sz*1.14*i as f32,g.column,sz*1.14,sz,700.,label).font(f.clone()).party_tracking(-sz*0.012));
  }
  pane=pane.child(headline);
  if !id.is_empty(){
   let mut x=0.;
   let y=g.credit_y-g.y;let quiet=muted(self.dark());
   for (kind,label) in [("artist",s(&item["artist"])),("album",s(&item["album"]))]{
    if label.is_empty(){continue}
    if x>0.{pane=pane.child(line(x,y,7.,g.credits*1.45,g.credits,400.,"·").text_center().text_color(rgb(quiet)));x+=7.}
    let width=(tw(w,label,g.credits,400.)+2.).min(if kind=="artist"&&!s(&item["album"]).is_empty(){g.column*0.65}else{g.column-x});
    pane=pane.child(self.click_ref(x,y,width,g.credits,kind,item,c).text_color(rgb(quiet)));x+=width;
   }
   let source=if id.starts_with('r'){"同听"}else if id.starts_with('w'){"网易云音乐"}else{"本地音乐"};
   let info=if d["info"].is_string(){s(&d["info"])}else{s(&item["fmt"])};
   pane=pane.child(line(0.,g.by-g.y,g.column,18.,12.,400.,if id.starts_with('r')&&!s(&d["roomBy"]).is_empty(){format!("{} 点播  ·  {info}",s(&d["roomBy"]))}else{format!("{source}  ·  {info}")}).text_color(rgb(quiet)));
  }
  pane
 }
 pub fn glow(&self)->u32{parse_triplet(&self.data["palette"]["glow"]).unwrap_or_else(||self.tone())}
 pub fn song_ink(&self)->u32{
  if self.dark(){mix(self.glow(),0xf4f8fb,0.26)}else{parse_triplet(&self.data["palette"]["ink"]).unwrap_or_else(||self.tone())}
 }
}


