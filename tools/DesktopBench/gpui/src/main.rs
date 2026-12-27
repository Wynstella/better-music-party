#![windows_subsystem="windows"]
use gpui::*;
use std::{time::Instant,sync::Arc,fs,borrow::Cow};
struct Player{ start:Instant, frames:Vec<f64>, pics:Vec<Arc<Image>>, test:bool, pause:Option<Instant>, track:usize, queue:bool,done:bool }
fn at(x:f32,y:f32,w:f32,h:f32)->Div{div().absolute().left(px(x)).top(px(y)).w(px(w)).h(px(h))}
fn label(x:f32,y:f32,w:f32,s:f32,t:impl Into<SharedString>)->Div{
 at(x,y,w,s*1.5).text_size(px(s)).line_height(px(s*1.45)).whitespace_nowrap().child(t.into())
}
fn glass(x:f32,y:f32,w:f32,h:f32)->Div{
 at(x,y,w,h).rounded(px(h.min(56.)/2.)).bg(rgba(0xfffaff69)).border_1().border_color(rgba(0xffffff8a)).shadow_lg()
}
fn pill(x:f32,y:f32,w:f32,t:&'static str)->Div{glass(x,y,w,34.).flex().items_center().justify_center().text_size(px(14.)).font_weight(FontWeight::SEMIBOLD).child(t)}
fn ease(v:f32)->f32{let u=v.clamp(0.,1.);u*u*(3.-2.*u)}
const TITLES:[&str;3]=["晚风来信","月亮邮局","海盐汽水"];
const LINES:[&str;9]=["寄给远方的你","等晚风吹过这片海","你会听见我的声音","落日沉入蓝色的梦","等星光落满了窗台","寄给远方的你","等晚风吹过这片海","你会听见我的声音","落日沉入蓝色的梦"];
impl Player{
 fn action(&mut self,cmd:&str,cx:&mut Context<Self>){
  if self.test{return}
  if cmd=="pause"{if let Some(i)=self.pause.take(){self.start+=i.elapsed()}else{self.pause=Some(Instant::now())}}
  if cmd=="next"{self.track=(self.track+1)%3;self.start=Instant::now();self.pause=None}
  if cmd=="queue"{self.queue=!self.queue}else{let _=fs::write("command.txt",cmd);}
  cx.notify()
 }
}
impl Render for Player{
 fn render(&mut self,win:&mut Window,cx:&mut Context<Self>)->impl IntoElement{
  let mut t=self.pause.unwrap_or_else(Instant::now).duration_since(self.start).as_secs_f32();
  if !self.test && self.frames.is_empty(){fs::write("personal.ready","ok").unwrap();self.frames.push(0.)}
  if !self.test && let Ok(v)=fs::read_to_string("clock.txt") && let Some((n,s))=v.split_once(' ') && let (Ok(i),Ok(time))=(n.parse::<usize>(),s.parse::<f32>()){self.track=i%3;t=time;}
  if self.test && !self.done{
    self.frames.push(t as f64*1000.);
    if self.frames.len()==2{fs::write("ready.txt","ok").unwrap()}
    if t>=10. {self.done=true;fs::write("frames.txt",serde_json::to_vec(&self.frames).unwrap()).unwrap();win.minimize_window();}
  }
  if !self.done&&self.pause.is_none(){win.request_animation_frame()}
  let fade=if self.test{ease((t-4.5)/0.7)}else{(self.track!=0) as i32 as f32};
  let idx=if self.test{(fade>0.5) as usize}else{self.track};
  let mut root=div().relative().size_full().overflow_hidden().bg(rgb(0xcac5e9)).font_family("Microsoft YaHei UI").text_color(rgb(0x1b3045));
  for i in 0..2{root=root.child(img(self.pics[i].clone()).absolute().left(px(-57.+45.*(t*0.55).sin())).top(px(-33.+24.*(t*0.41).cos())).w(px(1220.)).h(px(760.)).opacity(if i==0{1.-fade}else{fade}))}
  root=root.child(pill(18.,16.,62.,"音趴")).child(pill(891.,16.,104.,"个人播放")).child(pill(1006.,16.,72.,"小满"))
   .child(label(74.,81.,510.,46.,TITLES[idx]).font_family("Shippori Mincho").font_weight(FontWeight::BOLD))
   .child(label(76.,192.,450.,16.,"星野电台  ·  日落航线").opacity(0.74))
   .child(label(76.,226.,350.,12.,"本地音乐    /    FLAC   44.1 kHz").opacity(0.62));
  let k=(t%12.)/2.;let pos=k.floor()+ease(k.fract()*3.)+1.;
  for(i,l)in LINES.iter().enumerate(){let d=i as f32-pos;let a=d.abs();if a>2.15{continue}
    root=root.child(label(110.,376.+d*61.,490.,25.+2.*(1.-a).max(0.),*l).font_weight(FontWeight::BOLD).text_color(rgb(if a<0.5{if idx==0{0x593e83}else{0x12535c}}else{0x26334c})).opacity((1.-a*0.46).max(0.)))}
  let art=at(630.,123.,398.,398.).rounded(px(18.)).shadow_2xl().bg(rgb(0x776d99));
  let mut art=art.child(img(self.pics[2].clone()).absolute().size_full().rounded(px(18.)));
  if fade>0.{art=art.child(img(self.pics[2+idx.max(1)].clone()).absolute().top(px(0.)).size_full().rounded(px(18.)).opacity(fade))}
  root=root.child(art).child(pill(20.,623.,96.,"＋  点歌").on_mouse_down(MouseButton::Left,cx.listener(|s,_,_,cx|s.action("queue",cx))).cursor_pointer())
  .child(pill(124.,623.,44.,"♡")).child(glass(337.,609.,426.,56.))
  .child(at(347.,617.,40.,40.).rounded_full().bg(rgb(0x311d3c)).text_color(white()).flex().items_center().justify_center().child(if self.pause.is_some(){"▶"}else{"Ⅱ"}).cursor_pointer().on_mouse_down(MouseButton::Left,cx.listener(|s,_,_,cx|s.action("pause",cx))))
  .child(label(397.,621.,35.,21.,"≫").cursor_pointer().on_mouse_down(MouseButton::Left,cx.listener(|s,_,_,cx|s.action("next",cx))))
  .child(label(509.,620.,120.,12.,TITLES[idx]).text_center().font_weight(FontWeight::BOLD))
  .child(label(433.,636.,40.,11.,format!("0:{:02}",t as u32%45))).child(label(684.,636.,40.,11.,"0:45"))
  .child(at(466.,643.,210.,4.).rounded_full().bg(rgba(0x493c6540))).child(at(466.,643.,210.*(t%45.)/45.,4.).rounded_full().bg(rgb(if idx==0{0x704486}else{0x12535c})))
  .child(at(462.+210.*(t%45.)/45.,641.,8.,8.).rounded_full().bg(rgb(if idx==0{0x704486}else{0x12535c})))
  .child(label(720.,624.,33.,18.,"☰").cursor_pointer().on_mouse_down(MouseButton::Left,cx.listener(|s,_,_,cx|s.action("queue",cx))));
  let f=t%5.;let q=if self.test{ease((f-1.55)/0.36)*ease((3.75-f)/0.36)}else{if self.queue{1.}else{0.}};
  if q>0.{let mut panel=glass(705.,286.+45.*(1.-q),350.,295.).bg(rgba(0xf8f6ffe2)).opacity(q).child(label(24.,20.,300.,21.,"播放队列").font_weight(FontWeight::BOLD));
   for i in 0..3{let y=73.+i as f32*68.;panel=panel.child(img(self.pics[2+i].clone()).absolute().left(px(24.)).top(px(y)).size(px(49.)).rounded(px(8.))).child(label(86.,y,220.,16.,TITLES[i]).font_weight(FontWeight::SEMIBOLD)).child(label(86.,y+26.,210.,12.,"星野电台").opacity(0.65)).child(label(282.,y+12.,50.,13.,"0:45"))}
   root=root.child(panel)}
  root
 }
}
fn main(){
 Application::new().run(|cx|{
  let _=cx.text_system().add_fonts(vec![Cow::Owned(fs::read("title.ttf").unwrap())]);
  let pics=["haze","mist","art0","art1","art2"].map(|s|Arc::new(Image::from_bytes(ImageFormat::Png,fs::read(format!("{s}.png")).unwrap()))).to_vec();
  let b=Bounds::centered(None,size(px(1100.),px(680.)),cx);
  cx.open_window(WindowOptions{window_bounds:Some(WindowBounds::Windowed(b)),is_resizable:false,..Default::default()},|win,cx|{
   win.set_window_title("MP Studio GPUI");
   cx.new(|_|Player{start:Instant::now(),frames:vec![],pics,test:std::env::var_os("MP_TEST").is_some(),pause:None,track:0,queue:false,done:false})
  }).unwrap();
  cx.on_window_closed(|cx|cx.quit()).detach();cx.activate(true)
 });
}



