//! Small controls shared by sheets. All drawing units are device independent.
use super::*;
use design::*;
#[derive(Default)]
pub struct Controls {
 pub slider:Option<Slider>,pub menu:String,pub listening:Option<usize>,pub last_tab:f32,
 pub max_scroll:f32,pub scroll_target:f32,pub scrolling:f32,pub scroll_clock:f32,
 pub hover:Option<(String,f32)>,pub remembered_speed:i32,
}
#[derive(Clone,Copy)]
pub struct Slider {
 key:&'static str,left:f32,width:f32,min:f32,max:f32,step:f32,
}
pub const SHORTCUTS:[(&str,&str);12]=[
 ("播放 / 暂停","space"),("上一首","p"),("下一首","n"),("快退 5 秒","left"),("快进 5 秒","right"),
 ("增大音量","up"),("减小音量","down"),("红心 / 取消红心","h"),("打开点歌","m"),("本地音乐库","l"),
 ("播放列表","q"),("沉浸全屏","f11")];
pub fn key_label(key:&str)->String{
 match key{"space"=>"空格".into(),"left"=>"←".into(),"right"=>"→".into(),"up"=>"↑".into(),"down"=>"↓".into(),_=>key.to_uppercase()}
}
pub fn is_settings(tab:&str)->bool{matches!(tab,"audio"|"login"|"look"|"lyrics"|"keys"|"privacy"|"devices"|"storage")}
pub fn is_archive(tab:&str)->bool{matches!(tab,"book"|"cloudbook"|"portrait"|"report")}
pub fn rect(tab:&str,w:f32,h:f32)->[f32;4]{
 let (pw,ph)=if is_settings(tab)||tab=="desk"||tab=="party"{((w*0.94).min(980.),(h*0.91).min(706.))}
 else if tab=="detail" {((w*0.94).min(1160.),(h*0.88).min(900.))}
 else if is_archive(tab){((w*0.94).min(1100.),(h*0.9).min(850.))}
 else if matches!(tab,"queue"|"recent"){((w*0.94).min(810.),(h*0.8).min(820.))}
 else{((w*0.94).min(940.),(h*0.8).min(820.))};
 [(w-pw)*0.5,(h-ph)*0.5,pw,ph]
}
impl Player{
 pub fn frame_rect(&self)->[f32;4]{
  let mut a=rect(&self.tab,self.ui.width,self.ui.height);
  if self.tab=="detail"&&self.data["detail"]["kind"]=="song"{a[3]=(self.ui.height*0.84).min(880.);a[1]=(self.ui.height-a[3])*0.5}
  a
 }
 pub fn frame_base(&self,x:f32,y:f32,width:f32,height:f32,rad:f32)->Div{
  let dark=self.dark();
  r(x,y,width,height).occlude().rounded(px(rad))
    .text_color(rgb(if dark{0xf5f7fb}else{0x202c36}))
    .bg(self.frosting(if dark{0x172231}else{0xffffff},if dark{0.7}else{0.20},10.,0.18,1.08))
    .border_1().border_color(alpha(if dark{0xffffff}else{0x485d63},0.085))
    .shadow(vec![shadow(0x111b25,if dark{0.33}else{0.13},10.,29.,-4.),shadow(0x111b25,0.085,3.,9.,-2.)])
 }
 pub fn wash(&self)->Hsla{if self.dark(){alpha(0x121822,0.65)}else{alpha(0xffffff,0.55)}}
 pub fn faint(&self)->Hsla{if self.dark(){alpha(0xffffff,0.14)}else{alpha(0x4b6279,0.16)}}
 pub fn subtext(&self)->u32{if self.dark(){0xc5ced8}else{0x465667}}
 pub fn chip(&self,x:f32,y:f32,w:f32,h:f32,label:impl Into<SharedString>,active:bool,cmd:V,c:&mut Context<Self>)->Div{
  let tone=self.tone();let dark=self.dark();
  let mut b=press(x,y,w,h,cmd,c).rounded(px((h*0.44).min(18.))).border_1()
     .border_color(if active{transparent_black()}else{alpha(0xffffff,0.34)})
     .hover(move|e|e.bg(alpha(if dark{0xffffff}else{tone},0.16)).border_color(alpha(tone,0.43)));
  if active{b=b.bg(rgb(if dark{mix(tone,0x151525,0.4)}else{tone})).text_color(white())}
  b.child(line(0.,-1.,w-2.,h,if h<=26.{12.}else{14.},600.,label).text_center())
 }
 pub fn small_action(&self,x:f32,y:f32,w:f32,h:f32,label:impl Into<SharedString>,cmd:V,c:&mut Context<Self>)->Div{
  press(x,y,w,h,cmd,c).rounded(px(10.)).hover(move|a|a.bg(rgba(0x8394ac26)))
    .child(line(0.,0.,w,h,13.,600.,label).text_center())
 }
 pub fn toggle(&self,x:f32,y:f32,on:bool,cmd:V,c:&mut Context<Self>)->Div{
  let color=if on{self.tone()}else if self.dark(){0x536477}else{0xcbd5e0};
  press(x-8.,y-7.,42.,30.,cmd,c).child(r(8.,7.,26.,16.).rounded_full().bg(rgb(color))
   .child(r(if on{11.}else{2.},2.,13.,12.).rounded_full().bg(white()).shadow(vec![shadow(0x223344,0.14,1.,3.,0.)])))
 }
 pub fn setting(&self,y:f32,w:f32,key:&'static str,label:&'static str,c:&mut Context<Self>)->Div{
  let selected=self.data["prefs"][key]==true;
  r(0.,y,w,26.).child(line(0.,0.,w-46.,26.,13.,420.,label))
     .child(self.toggle(w-26.,5.,selected,json!(["prefs",key,!selected]),c))
 }
 pub fn slider(&self,x:f32,y:f32,w:f32,key:&'static str,range:[f32;3],value:f32,c:&mut Context<Self>)->Div{
  let ratio=((value-range[0])/(range[1]-range[0])).clamp(0.,1.);
  let track=Slider{key,left:0.,width:w,min:range[0],max:range[1],step:range[2]};
  let color=match key{"red"=>0xe45365,"green"=>0x28ac87,"blue"=>0x3280e3,_=>self.tone()};
  // Taking the actual hitbox at press time keeps drag coordinates correct
  // when the window is resized, scrolled or moved to another DPI.
  r(x,y-11.,w,23.).cursor_pointer().child(r(0.,10.,w,2.).rounded_full().bg(alpha(0xffffff,0.55)))
    .child(r(0.,10.,w*ratio,2.).rounded_full().bg(rgb(color)))
    .child(r(ratio*w-5.,6.,10.,10.).rounded_full().bg(white()).shadow(vec![shadow(0x20273a,0.25,1.,3.,0.)]))
    .on_mouse_down(MouseButton::Left,c.listener(move|p,e:&MouseDownEvent,_,cx|{
      let mut v=track;
      let [left,..]=p.frame_rect();v.left=left+260.+x;
      p.ui.controls.slider=Some(v);p.slide(e.position.x.into(),false);cx.stop_propagation();cx.notify()
    }))
 }
 pub fn slide(&mut self,x:f32,commit:bool){
  let Some(v)=self.ui.controls.slider else{return};
  let raw=lerp(v.min,v.max,((x-v.left)/v.width).clamp(0.,1.));
  let val=(raw/v.step).round()*v.step;
  let n=val.round()as i32;
  let mut cmd=json!(["prefs",v.key,n]);
  match v.key{
    "volume"=>{self.data["volume"]=json!(n);cmd=json!(["volume_set",n]);}
    "offset"=>{let v=(val*10.).round()/10.;self.data["offset"]=json!(v);cmd=json!(["offset_set",v]);}
    "red"|"green"|"blue"=>{
      let color=num(&self.data["prefs"]["tint"])as u32;
      let color=if color==0{GREEN}else{color};
      let shift=match v.key{"red"=>16,"green"=>8,_=>0};
      let updated=((color&!(255<<shift))|((n as u32)<<shift)).max(1);
      self.data["prefs"]["tint"]=json!(updated);cmd=json!(["prefs","tint",updated])
    }
    _=>self.data["prefs"][v.key]=json!(n),
  }
  if commit{self.ui.controls.slider=None;self.send(cmd)}
 }
 pub fn shortcuts(&self)->Vec<String>{
  let keys=arr(&self.data["prefs"]["keys"]);
  SHORTCUTS.iter().enumerate().map(|(i,(_,key))|keys.get(i).and_then(V::as_str).unwrap_or(key).to_string()).collect()
 }
 pub fn bind_shortcut(&mut self,k:&str,e:&KeyDownEvent){
  let Some(index)=self.ui.controls.listening.take()else{return};
  if k=="escape"{return}
  let m=&e.keystroke.modifiers;
  if m.alt||m.control||m.platform||k=="enter"||k=="tab"||k.is_empty(){self.toast_msg("请使用单个普通按键");return}
  let mut keys=self.shortcuts();
  if let Some(other)=keys.iter().position(|v|v==k){keys.swap(index,other)}else{keys[index]=k.into()}
  self.data["prefs"]["keys"]=json!(keys);self.send(json!(["prefs","keys",keys]))
 }
 pub fn keyboard(&mut self,k:&str,w:&mut Window,c:&mut Context<Self>){
  let action=self.shortcuts().iter().position(|v|v==k);
  match action{
    Some(0)=>self.send(json!(["pause"])),Some(1)=>self.send(json!(["prev"])),Some(2)=>self.send(json!(["next"])),
    Some(3)=>self.send(json!(["seek",self.pos()-5.])),Some(4)=>self.send(json!(["seek",self.pos()+5.])),
    Some(5)=>self.send(json!(["vol",5])),Some(6)=>self.send(json!(["vol",-5])),
    Some(7)=>self.send(json!(["heart",self.data["current"]])),
    Some(8)=>self.open("lists",w,c),Some(9)=>self.open("local",w,c),Some(10)=>self.open("queue",w,c),
    Some(11)=>w.toggle_fullscreen(),_=>{}
  }
 }
 pub fn toast_msg(&mut self,msg:&str){self.data["note"]=json!(msg);self.toast=Instant::now()}
 pub fn move_scroll(&mut self,goal:f32,limit:f32){
  self.ui.controls.max_scroll=limit.max(0.);self.ui.controls.scroll_target=goal.clamp(0.,limit.max(0.));
  self.ui.controls.scrolling=self.ui.now+0.6;
 }
 pub fn scroll_view(&self,x:f32,y:f32,w:f32,h:f32,total:f32,body:Div,c:&mut Context<Self>)->Div{
  let max=(total-h).max(0.);
  let offset=self.scroll.clamp(0.,max);
  let mut view=r(x,y,w,h).overflow_hidden().child(body.absolute().left(px(0.)).top(px(-offset)))
     .on_scroll_wheel(c.listener(move|p,e:&ScrollWheelEvent,_,cx|{
       let dy=f32::from(e.delta.pixel_delta(px(43.)).y);
       let base=if p.ui.controls.scrolling>p.ui.now{p.ui.controls.scroll_target}else{p.scroll};
       p.move_scroll(base-dy,max);p.ui.scrolled=true;cx.stop_propagation();cx.notify()
     }));
  if max>1.{
   let thumb=(h*h/total).clamp(32f32.min(h),h);let y=offset/max*(h-thumb);
   let fade=if self.ui.controls.scrolling>self.ui.now{0.27}else{0.13};
   view=view.child(r(w-6.,y+4.,3.,thumb-8.).rounded_full().bg(alpha(ink(self.dark()),fade)));
  }
  view
 }
 pub fn tick_scroll(&mut self,now:f32)->bool{
  let state=&mut self.ui.controls;
  let dt=(now-state.scroll_clock).clamp(0.,0.08);state.scroll_clock=now;
  if state.scrolling>now{
   let f=if self.data["prefs"]["reduced"]==true{1.}else{1.-(-dt*27.).exp()};
   self.scroll=lerp(self.scroll,state.scroll_target,f);
   if (self.scroll-state.scroll_target).abs()<0.25{self.scroll=state.scroll_target;}
   true
  }else{false}
 }
}

