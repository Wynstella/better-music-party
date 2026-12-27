use super::*;
use crate::{design::*,stage::Layout};
impl Player{
 pub fn dock(&mut self,g:Layout,t:f32,pos:f32,dur:f32,c:&mut Context<Self>)->Div{
  let dark=self.dark();let d=&self.data;
  let face=if dark{0xf0f4fb}else{0x18212b};
  let quiet=if dark{0xc2cdd7}else{0x4f5c66};
  let ink=self.song_ink();
  let y=g.h-17.;let center=g.w*0.5;
  let full=if g.w<=1060.{500.}else{550.};
  let (x0,y0)=self.ui.pointer;
  let inside=(x0-center).abs()<=lerp(142.,full*0.5,self.ui.capsule.value())+22. &&
     y0>=y-60.-31.*self.ui.capsule.value() && y0<=y+16.;
  let expanded=(!self.shown&&(inside||self.drag.is_some()||self.ui.expand_until>t))||self.shown&&self.tab=="queue";
  let duration=if d["prefs"]["reduced"]==true{0.001}else{0.32};
  let f=self.ui.capsule.tick(expanded,t,duration,0.);
  let a=self.ui.buttons.tick(expanded,t,duration*0.5,0.056);
  let width=lerp(284.,full,f);let height=44.+31.*f;
  let left=center-width*0.5;let top=y-height;
  let play=d["paused"]==false;
  let item=self.map.get(s(&d["current"])).unwrap_or(&V::Null);
  let mut bar=r(left,top,width,height).rounded(px(height*0.5))
    .bg(self.frosting(if dark{0x192333}else{0xffffff},if dark{0.38}else{0.20},5.,0.62,1.1))
    .border_1().border_color(alpha(0xffffff,if dark{0.14}else{0.31}))
    .shadow(vec![shadow(0x11171c,0.11,6.,20.,0.)])
    .on_mouse_down(MouseButton::Left,c.listener(move|p,_,_,cx|{p.ui.expand_until=p.ui.now+2.2;cx.notify()}));
  let activity_y=height*0.5+4.*(1.-a)-1.;
  let duration_y=height*0.5-1.+9.5*f;
  let track_x=lerp(22.,112.,f);let track_w=lerp(238.,full-180.,f);
  let rail_x=track_x+37.17;let rail_w=track_w-74.34;
  self.ui.rail=(left+rail_x+1.,rail_w);
  if a>0.002{
   let button=mix(0x171616,parse_triplet(&d["palette"]["ink"]).unwrap_or(0x1b1b1e),0.24);
   let mut controls=r(0.,activity_y-26.,width-2.,52.).opacity(a);
   if f>0.42{
    controls=controls
     .child(press(12.,0.,52.,52.,json!(["pause"]),c).rounded_full().bg(rgb(button))
       .hover(move|b|b.bg(rgb(mix(button,ink,0.24))))
       .shadow(vec![shadow(0x141419,0.18,4.,14.,0.)])
       .child(if play{icon("pause",14.,14.,24.,0xffffff)}else{icon("play",16.,16.,20.,0xffffff)}))
     ;
    {if d["roomJoined"]!=true||d["roomOwner"]==true||d["roomRules"]["guestsSkip"]==true{controls=controls.child(icon_action("next",66.,5.,38.,16.,face,json!(["next"]),c)
       .on_mouse_down(MouseButton::Right,c.listener(|p,_,_,_|p.send(json!(["prev"])))))
     ;}controls=controls.child(icon_action("queue",width-56.,5.,38.,16.,face,json!(["open",if d["roomJoined"]==true{"party"}else{"queue"}]),c));}
   }
   bar=bar.child(controls)
     .child(line(track_x,duration_y-26.5+3.*(1.-a),track_w,19.,13.,700.,s(&item["name"]).to_owned())
          .text_center().text_color(rgb(face)).opacity(a));
  }
  let prog=(pos/dur.max(0.01)).clamp(0.,1.);
  let mut track=r(rail_x,duration_y-12.,rail_w,24.);
  let wave=arr(&d["wave"]);
  if d["prefs"]["wave"]==true && wave.len()>=2 && f>0.15{
    let spacing=rail_w/(wave.len() as f32);
    for(i,sample)in wave.iter().enumerate(){
     let h=3.+(num(sample).clamp(0.,1.)*14.)*f;
     let t=(i as f32+0.5)/wave.len()as f32;
     track=track.child(r(t*rail_w-spacing*0.31,12.-h*0.5,spacing*0.62,h).rounded_full()
       .bg(if t<=prog{alpha(ink,0.91)}else{alpha(quiet,0.3)}));
    }
  }else{
    track=track.child(r(0.,10.,rail_w,4.).rounded_full().bg(alpha(face,0.17)))
      .child(r(0.,10.,rail_w*prog,4.).rounded_full().bg(rgb(ink)));
  }
  track=track.child(r(rail_w*prog-4.5,7.5,9.,9.).rounded_full().bg(rgb(ink)).opacity(a));
  if expanded&&f>0.9&&dur>0.&&(d["roomJoined"]!=true||d["roomOwner"]==true||d["roomRules"]["guestsSeek"]==true){
   track=track.cursor_pointer().on_mouse_down(MouseButton::Left,c.listener(move|p,e:&MouseDownEvent,_,cx|{
    let (x,w)=p.ui.rail;
    p.drag=Some(dur*((f32::from(e.position.x)-x)/w).clamp(0.,0.99999));cx.stop_propagation();cx.notify()
   }));
  }
  bar=bar.child(line(track_x-3.,duration_y-7.5,34.,15.,10.,400.,clock(pos)).text_right().text_color(rgb(quiet)))
   .child(line(rail_x+rail_w+6.,duration_y-7.5,39.,15.,10.,400.,clock(dur)).text_color(rgb(quiet)))
   .child(track);
  if d["roomJoined"]==true{
    let badge=self.pill(g.edge,y-40.,112.,40.).child(press(0.,0.,112.,40.,json!(["open","lists"]),c)
      .child(icon("plus",14.,13.,14.,face)).child(line(30.,0.,76.,40.,14.,640.,format!("点歌  {}",arr(&d["roomQueue"]).len())).text_center()));
    let like=self.pill(g.edge+120.,y-40.,70.,40.).child(press(0.,0.,70.,40.,json!(["room","like"]),c)
      .child(line(0.,0.,70.,40.,14.,610.,format!("赞  {}",num(&d["roomLikes"])as u32)).text_color(rgb(if d["roomLiked"]==true{self.sheet_accent()}else{face})).text_center()));
    let room=self.pill(g.w-g.edge-128.,y-40.,128.,40.).child(press(0.,0.,128.,40.,json!(["open","party"]),c)
      .child(icon("chat",13.,12.,16.,face)).child(line(30.,0.,92.,40.,14.,610.,format!("房间  {} 人",arr(&d["roomPeople"]).len())).text_center()));
    let mut row=r(0.,0.,g.w,g.h).child(badge).child(like).child(room).child(bar);
    let sid=s(&d["roomSong"]);
    if !sid.is_empty()&&sid.chars().all(|x|x.is_ascii_digit()){
      row=row.child(self.like_button(g.edge+196.,y-36.,&json!(format!("w{sid}")),c));
    }
    return row
  }
  let liked=arr(&d["favorites"]).contains(&d["current"])||arr(&d["liked"]).contains(&d["current"]);
  let count=arr(&d["queue"]).len().saturating_sub(num(&d["cursor"])as usize+1);
  let q=if count>99{"99+".into()}else{count.to_string()};
  let picker=self.pill(g.edge,y-40.,112.,40.)
   .child(press(-1.,-1.,112.,40.,json!(["open","lists"]),c).rounded_full().hover(|b|b.bg(rgba(0xffffff36)))
     .child(icon("plus",17.,14.,12.,ink_color(dark)))
     .child(line(37.,0.,36.,40.,16.,600.,"点歌"))
     .child(line(76.,10.,if count>99{27.}else{21.},20.,12.,650.,q).rounded_full().text_center().bg(alpha(face,0.09))));
  let heart=self.pill(g.edge+118.,y-36.,38.,32.)
    .child(press(-1.,-1.,38.,32.,json!(["heart",d["current"]]),c).rounded_full().hover(|b|b.bg(rgba(0xffffff42)))
       .child(icon(if liked{"liked"}else{"heart"},10.,7.,18.,if liked{0xe53e63}else{ink_color(dark)})));
  // The right-hand room chat and room-like count have no meaning in solo mode.
  let mut base=r(0.,0.,g.w,g.h).child(picker).child(heart).child(bar);
  if g.w>920.{
    let status=if d["exclusive"]==true{"独占请求"}else{"共享输出"};
    base=base.child(press(g.w-g.edge-150.,y-39.,150.,36.,json!(["desk","sound"]),c).rounded_full().hover(|d|d.bg(rgba(0xffffff30)))
       .child(icon("gear",11.,11.,14.,face)).child(line(32.,0.,114.,36.,13.,560.,format!("音频  ·  {status}")).text_color(rgb(face))));
  }
  base
 }
}
fn ink_color(dark:bool)->u32{ink(dark)}

