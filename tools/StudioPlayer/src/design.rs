//! Measured desktop tokens and easing, shared by the player and all sheets.
use super::*;
pub const GREEN:u32=0x24997a;
pub const PAPER:u32=0x142d3c;
pub const MIDNIGHT:u32=0xeff7fa;
pub const MUTED:u32=0x365262;
pub const LIGHT_MUTED:u32=0xc6d8e3;
pub fn ink(dark:bool)->u32{if dark{MIDNIGHT}else{PAPER}}
pub fn muted(dark:bool)->u32{if dark{LIGHT_MUTED}else{MUTED}}
pub fn luminance(col:u32)->f32{
 let lin=|c:u8|{let v=c as f32/255.;if v<=0.04045{v/12.92}else{((v+0.055)/1.055).powf(2.4)}};
 0.2126*lin(((col>>16)&255)as u8)+0.7152*lin(((col>>8)&255)as u8)+0.0722*lin((col&255)as u8)
}
pub fn contrast(a:u32,b:u32)->f32{
 let(la,lb)=(luminance(a),luminance(b));
 let(hi,lo)=if la>=lb{(la,lb)}else{(lb,la)};
 (hi+0.05)/(lo+0.05)
}
/// Adjust a foreground color toward dark or light ink only if needed to meet `min_ratio` on `bg`.
pub fn accessible_ink(fg:u32,bg:u32,min_ratio:f32)->u32{
 if contrast(fg,bg)>=min_ratio{return fg}
 let target=if luminance(bg)>0.35{0x091722}else{0xf4f9fc};
 if contrast(target,bg)<min_ratio{return target}
 let(mut lo,mut hi)=(0.,1.);
 for _ in 0..10{
  let m=(lo+hi)*0.5;
  if contrast(mix(fg,target,m),bg)>=min_ratio{hi=m}else{lo=m}
 }
 mix(fg,target,hi)
}
pub fn readable_on(bg:u32)->u32{
 let(dark_ink,light_ink)=(0x13222d,0xf5f8fc);
 if contrast(dark_ink,bg)>=contrast(light_ink,bg){dark_ink}else{light_ink}
}
pub fn lerp(a:f32,b:f32,t:f32)->f32{a+(b-a)*t}
pub fn mix(a:u32,b:u32,t:f32)->u32{
 let mut color=0; for i in [0,8,16]{
 let c=lerp(((a>>i)&255)as f32,((b>>i)&255)as f32,t.clamp(0.,1.));
 color|=(c.round()as u32)<<i
 }color
}
pub fn alpha(a:u32,t:f32)->Hsla{Hsla::from(rgb(a)).alpha(t.clamp(0.,1.))}
pub fn parse_triplet(v:&V)->Option<u32>{
 let mut iter=s(v).split(',').map(|c|c.trim().parse::<u8>().ok());
 Some(u32::from_be_bytes([0,iter.next()??,iter.next()??,iter.next()??]))
}
pub fn ui_font(weight:f32)->Font{
 let mut f=font("Outfit");f.weight=FontWeight(weight);
 f.fallbacks=Some(FontFallbacks(Arc::new(vec![
  "Noto Sans SC".into(),
  "Noto Sans JP".into(),
  "Yu Gothic UI".into(),
  "Microsoft YaHei UI".into(),
 ])));f
}
pub fn title_font()->Font{
 let mut f=font("Solo Display");f.weight=FontWeight::BOLD;
 f.fallbacks=Some(FontFallbacks(Arc::new(vec![
  "Shippori Mincho".into(),
  "Noto Serif SC".into(),
  "Noto Serif JP".into(),
  "Yu Mincho".into(),
 ])));f
}
pub fn measure(w:&Window,t:&str,z:f32,f:Font)->ShapedLine{
 let run=TextRun{len:t.len(),font:f,color:black(),background_color:None,underline:None,strikethrough:None};
 w.text_system().shape_line(t.to_owned().into(),px(z),&[run],None)
}
pub fn tw(w:&Window,t:&str,z:f32,weight:f32)->f32{
 f32::from(measure(w,t,z,ui_font(weight)).width)
}
pub fn icon(key:&'static str,x:f32,y:f32,size:f32,color:u32)->Svg{
 svg().path(key).absolute().left(px(x)).top(px(y)).size(px(size)).text_color(rgb(color))
}
pub fn press(x:f32,y:f32,w:f32,h:f32,a:V,cx:&mut Context<Player>)->Div{
 r(x,y,w,h).cursor_pointer().on_mouse_down(MouseButton::Left,cx.listener(move|p,e:&MouseDownEvent,_,cx|{p.ui.down=Some((e.position.x.into(),e.position.y.into()));p.ui.scrolled=false;cx.stop_propagation()}))
 .on_mouse_up(MouseButton::Left,cx.listener(move|p,e:&MouseUpEvent,win,cx|{
   if !p.ui.scrolled && p.ui.down.take().is_some_and(|(x,y)|(x-f32::from(e.position.x)).abs()+(y-f32::from(e.position.y)).abs()<7.) { p.action(a.clone(),win,cx) }
   cx.stop_propagation()
 }))
}
pub fn icon_action(key:&'static str,x:f32,y:f32,size:f32,z:f32,col:u32,a:V,c:&mut Context<Player>)->Div{
 let d=(size-z)*0.5;
 press(x,y,size,size,a,c).rounded_full().hover(|a|a.bg(rgba(0x8896a228))).child(icon(key,d,d,z,col))
}
pub fn shadow(col:u32,a:f32,dy:f32,blur:f32,spread:f32)->BoxShadow{
 BoxShadow{color:alpha(col,a),offset:point(px(0.),px(dy)),blur_radius:px(blur),spread_radius:px(spread)}
}
pub fn line(x:f32,y:f32,w:f32,h:f32,z:f32,weight:f32,label:impl Into<SharedString>)->Div{
 r(x,y,w,h).text_size(px(z)).line_height(px(h)).font_weight(FontWeight(weight)).truncate().child(label.into())
}
pub fn bezier(x:f32,x1:f32,y1:f32,x2:f32,y2:f32)->f32{
 if x<=0.{return 0.} if x>=1.{return 1.}
 let f=|t:f32,a:f32,b:f32| 3.*t*(1.-t)*(a*(1.-t)+b*t)+t*t*t;
 let(mut lo,mut hi)=(0.,1.);
 for _ in 0..13{let m=(lo+hi)*0.5;if f(m,x1,x2)<x{lo=m}else{hi=m}}
 f((lo+hi)*0.5,y1,y2)
}
#[derive(Default)]
pub struct Tween{value:f32,from:f32,target:f32,began:f32,duration:f32}
impl Tween{
 pub fn tick(&mut self,on:bool,now:f32,duration:f32,delay:f32)->f32{
  let target=on as u8 as f32;
  if self.target!=target{
   self.from=self.value;self.target=target;
   self.began=now+if on{delay}else{0.};self.duration=duration*(target-self.value).abs().sqrt().max(0.3)
  }
  let p=bezier((now-self.began)/self.duration.max(0.001),0.24,0.76,0.21,1.);
  self.value=lerp(self.from,self.target,p);self.value
 }
 pub fn value(&self)->f32{self.value}
 pub fn moving(&self)->bool{(self.value-self.target).abs()>0.0001}
}
pub struct Scene{
 pub clock:f32,last:f32,from:[u32;4],to:[u32;4],visible:[u32;4],start:f32,pub dark:bool,
}
impl Default for Scene{
 fn default()->Self {Self{clock:0.019,last:0.,from:[0;4],to:[0;4],visible:[0;4],start:-1.,dark:false}}
}
impl Scene{
 pub fn sample(&mut self,d:&V,now:f32,covered:bool,scale:f32,active:bool,freeze:Option<f32>)->Background{
  let prefs=&d["prefs"];let dark=prefs["dark"]==true;
  let tint=num(&prefs["tint"])as u32;let theme=if tint==0{GREEN}else{tint};
  let delta=(now-self.last).clamp(0.,0.12);self.last=now;
  if !covered && prefs["reduced"]!=true{
    self.clock+=delta*0.22*prefs["speed"].as_f64().unwrap_or(100.)as f32/100.;
  }
  let colors=&d["palette"]["colors"][if dark{"dark"}else{"light"}];
  let mut ramp=[0;4];
  for n in 0..4{
   ramp[n]=u32::from_str_radix(s(&colors[n]).trim_start_matches('#'),16).unwrap_or_else(|_|{
    let shade=if dark{[0.22,0.48,0.76,0.36]}else{[0.24,0.56,0.84,0.42]};
    let shift=[0.,14.,-12.,22.][n];let mut shifted=0;
    for i in 0..3{
     let offset=(2-i)*8;
     let v=((theme>>offset)&255)as f32+shift*if i==n%3{1.}else{-0.4};
     shifted|=(v.clamp(0.,255.).round()as u32)<<offset;
    }
    mix(if dark{0x0e0e0e}else{0xffffff},shifted,shade[n])
   })
  }
  if self.to!=ramp{
   self.from=self.visible;self.start=now;self.to=ramp;
   if self.visible==[0;4]||dark!=self.dark||prefs["reduced"]==true{self.from=ramp}
  }
  self.dark=dark;let q=ease((now-self.start)/0.92);
  for n in 0..4{self.visible[n]=mix(self.from[n],self.to[n],q)}
  let steps=if active{24.}else{10.};
  let time=0.019+((self.clock-0.019)*steps/0.22).floor()*0.22/steps;
  Background::party_mesh(self.visible,freeze.unwrap_or(time),scale,prefs["intensity"].as_f64().unwrap_or(100.) as f32/100.,dark)
 }
}
impl Player{
 pub fn dark(&self)->bool{self.data["prefs"]["dark"]==true}
 pub fn tone(&self)->u32{
  let v=num(&self.data["prefs"]["tint"]) as u32;
  let v=if v==0{GREEN}else{v};
  if self.dark(){
   accessible_ink(mix(v,0xffffff,0.55),0x121824,4.5)
  }else{
   accessible_ink(v,0xfafcff,3.1)
  }
 }
 pub fn frosting(&self,shade:u32,opacity:f32,blur:f32,refraction:f32,sat:f32)->Background{
  let scale=self.ui.dpi.max(1.);
  let mult=(self.data["prefs"]["blur"].as_f64().unwrap_or(100.) as f32/100.).clamp(0.,2.);
  Background::party_glass(alpha(shade,opacity),blur*mult*scale,refraction*scale,sat)
 }
 pub fn pill(&self,x:f32,y:f32,w:f32,h:f32)->Div{
  let dark=self.dark();
  r(x,y,w,h).rounded(px(h*0.5)).bg(alpha(if dark{0x172436}else{0xffffff},if dark{0.29}else{0.20}))
  .border_1().border_color(alpha(0xffffff,if dark{0.15}else{0.27}))
  .shadow(vec![shadow(0x131a26,if dark{0.2}else{0.105},6.,20.,0.)])
 }
}

