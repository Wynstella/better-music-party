//! Previous tracks remain available to the transport, not in "up next".
use super::*;
use design::*;
use rows::Kind;
impl Player{
 pub fn queued(&self,i:usize,x:f32,y:f32,w:f32,inside:f32,c:&mut Context<Self>)->Div{
  let id=&self.visible[i];let Some(item)=self.map.get(s(id))else{return div()};
  let title=s(&item["name"]);let hot=self.hot_row(i,x,y,w,58.);
  let active=self.browser.drag.is_some_and(|(a,_,_)|a==i);
  let mut row=r(0.,inside,w,59.).rounded(px(12.)).bg(alpha(self.sheet_muted(),if hot||active{0.125}else{0.064}))
   .on_mouse_down(MouseButton::Right,c.listener(move|p,_,win,c|{p.action(json!(["rowmenu",i]),win,c);c.stop_propagation()}));
  let mut grip=r(7.,0.,44.,58.).cursor(CursorStyle::OpenHand).on_mouse_down(MouseButton::Left,c.listener(move|p,e:&MouseDownEvent,_,cx|{
    p.browser.drag=Some((i,i,f32::from(e.position.y)+p.scroll));p.ui.scrolled=true;cx.stop_propagation();cx.notify()
  }));
  if hot||active{grip=grip.child(icon("drag",16.,21.,16.,self.sheet_muted()))}else{grip=grip.child(line(0.,0.,38.,58.,12.,475.,format!("{:02}",i+1)).text_right().opacity(0.58))}
  let art=press(55.,6.,46.,46.,json!(["pick",i]),c).child(self.local_image(s(id),title,0.,0.,46.,9.));
  let origin=Some(panels::place(self.frame_rect(),x+55.,y+6.,46.));
  row=row.child(grip).child(if hot{art.child(r(7.,7.,32.,32.).rounded_full().bg(alpha(0x151b27,0.54)).child(icon("play",9.,9.,14.,0xffffff)))}else{art})
    .child(press(112.,4.,w-355.,25.,self.link_action("song",item,origin),c).hover(|e|e.underline())
      .child(line(0.,0.,w-355.,25.,16.,640.,title.to_owned())))
    .child(self.info_line(112.,32.,w-355.,item,origin,c))
    .child(icon_action("trash",w-43.,12.,34.,15.,self.sheet_muted(),json!(["remove_at",i]),c).opacity(if hot{1.}else{0.52}));
  if hot{
   row=row.child(self.like_button(w-219.,13.,id,c)).child(icon_action("pin",w-172.,12.,34.,16.,self.sheet_muted(),json!(["move_next",i]),c));
  }else{
   row=row.child(line(w-235.,0.,100.,58.,13.,450.,if s(id).starts_with('w'){"网易云音乐"}else{"本地音乐"}).text_center().text_color(rgb(self.sheet_muted())).opacity(0.76))
  }
  row=row.child(line(w-132.,0.,61.,58.,13.,460.,clock(num(&item["dur"]))).text_center().text_color(rgb(self.sheet_muted())).opacity(0.79));
  if let Some((a,b,_))=self.browser.drag{
   if b==i{row=row.child(r(4.,if a<b{57.}else{0.},w-8.,2.).bg(rgb(self.tone())))}
   if a==i{row=row.opacity(0.6)}
  }
  row
 }
 pub fn drag_queue(&mut self,py:f32,down:bool){
   let Some((a,b,start))=self.browser.drag else{return};
   if !down{
    self.browser.drag=None;
    if a!=b && b<self.visible.len(){
     let offset=self.queue_start();self.send(json!(["reorder",a+offset,b+offset]));
    }return
   }
   if self.visible.is_empty(){self.browser.drag=None;return}
   let [_,sy,_,h]=self.frame_rect();let top=sy+220.;let bottom=sy+h-19.;
   let delta=if py>bottom-22.{8.}else if py<top+23.{-8.}else{0.};
   self.scroll=(self.scroll+delta).clamp(0.,(self.visible.len()as f32*60.+8.-bottom+top).max(0.));
   let idx=(a as f32+((py+self.scroll-start)/60.).round()).clamp(0.,(self.visible.len()-1)as f32)as usize;
   self.browser.drag=Some((a,idx,start))
 }
 pub fn queue_sheet(&self,x:f32,y:f32,c:&mut Context<Self>)->Div{
   let [_,_,w,h]=self.frame_rect();let d=&self.data;let recent=self.tab=="recent";
   let q=arr(&d["queue"]);let n=q.len().saturating_sub(if q.get(num(&d["cursor"])as usize)==Some(&d["current"]){num(&d["cursor"])as usize+1}else{0});
   let hist=arr(&d["history"]).len();let width=w-50.;
   let mut panel=self.start_frame(x,y,w,h)
     .child(line(27.,13.,250.,35.,20.,685.,"播放列表")).child(self.close_action(w,c))
     .child(self.segments(25.,56.,&[("queue",format!("待播 {n}"),141.),("recent",format!("已播 {hist}"),141.)],&self.tab,c));
   let mode=num(&d["mode"])as usize;let label=match mode{1=>"随机播放",2=>"单曲循环",_=>"顺序播放"};
   let mut list=r(0.,0.,w,h);
   if recent{
    list=list.child(self.search_field(25.,114.,width-157.,38.,true,c))
      .child(self.small_action(w-147.,115.,118.,36.,"查看听歌日历",json!(["open","book"]),c).text_color(rgb(self.sheet_accent())));
    if self.visible.is_empty(){
     list=list.child(self.empty_message(25.,229.,width,"clock","暂无播放记录","在独立版播放的歌曲将显示在这里"))
    }else{list=list.child(self.track_list(Kind::History,25.,167.,width,h-186.,c))}
   }else{
    panel=panel.child(press(w-185.,60.,115.,34.,json!(["mode"]),c).rounded(px(10.)).hover(|e|e.bg(rgba(0x7d98ae2e)))
     .child(icon(match mode{1=>"shuffle",2=>"repeat",_=>"list"},11.,9.,16.,self.sheet_muted())).child(line(36.,0.,76.,34.,13.,520.,label)))
     .child(icon_action("dots",w-63.,60.,34.,16.,self.sheet_ink(),json!(["menu","queue_menu"]),c));
    let cur=s(&d["current"]);let item=self.map.get(cur).unwrap_or(&V::Null);
    let title=s(&item["name"]);
    let percent=(self.ui.preview.pos.unwrap_or_else(||self.pos())/num(&d["duration"]).max(num(&item["dur"])).max(1.)).clamp(0.,1.);
    let current=r(25.,113.,width,62.).rounded(px(13.)).bg(alpha(self.sheet_muted(),0.098))
     .child(self.local_image(cur,title,14.,10.,42.,9.))
     .child(line(68.,8.,width-151.,20.,11.,680.,if d["paused"]==false{"正在播放"}else{"当前歌曲"}).text_color(rgb(self.sheet_accent())))
     .child(line(68.,30.,width-125.,23.,14.,650.,if title.is_empty(){"还没有歌曲"}else{title}.to_string()))
     .child(r(5.,59.,(width-10.)*percent,2.5).rounded_full().bg(rgb(self.sheet_accent())));
    let current=if !cur.is_empty(){current.child(press(5.,0.,width-78.,59.,self.link_action("song",item,Some([x+39.,y+123.,42.])),c))
      .child(icon_action(if d["paused"]==false{"pause"}else{"play"},width-52.,13.,36.,14.,self.sheet_ink(),json!(["pause"]),c))}else{current};
    list=list.child(current).child(line(25.,179.,225.,36.,14.,660.,"接下来播放"))
     .child(line(w-158.,179.,131.,35.,12.,490.,format!("{n} 首")).text_right().text_color(rgb(self.sheet_muted())));
    if d["canUndo"]==true{list=list.child(self.small_action(w-190.,180.,90.,32.,"撤销移除",json!(["undo"]),c).text_color(rgb(self.sheet_accent())))}
    if n>0{list=list.child(self.track_list(Kind::Queue,25.,219.,width,h-238.,c))}
    else{
     list=list.child(self.empty_message(25.,253.,width,"queue","待播列表为空","从歌单或本地音乐库选择下一首"))
      .child(self.chip(w*0.5-50.,358.,100.,36.,"点歌",true,json!(["open","lists"]),c));
    }
   }
   panel.child(self.view_transition(list)).child(self.list_menus(w,h,c))
 }
}

