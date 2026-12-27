//! An independent GPUI tool window, backed by the same playback entity.
use super::*;
use crate::design::*;
use unicode_segmentation::UnicodeSegmentation;
pub struct Mini {owner:WeakEntity<Player>,mode:Option<(bool,bool)>}
fn window_size(caption:bool,vertical:bool)->Size<Pixels>{
 if caption&&vertical{size(px(116.),px(420.))}
 else if caption{size(px(440.),px(104.))}
 else{size(px(386.),px(104.))}
}
fn has_inst_hint(text:&str)->bool{
 let low=text.to_ascii_lowercase();
 text.contains("纯音乐")||text.contains("伴奏")||low.contains("instrumental")||low.contains("off vocal")||low.contains("karaoke")||low.contains("backing track")||low.contains("inst.")
}
fn line_end(d:&V,row:&V,idx:usize)->Option<f32>{
 let end=arr(&row[4]).last().map(|a|num(&a[0])+num(&a[1]));
 if end.is_some(){return end}
 row.get(5).and_then(|m|m["end"].as_f64())
  .or_else(||d["lineMeta"].get(idx).and_then(|m|m["end"].as_f64()))
  .or_else(||d["tracks"].get(idx).and_then(|m|m["end"].as_f64()))
  .map(|v|v as f32)
}
fn vertical_column(text:&str,x:f32,y:f32,col_w:f32,max_h:f32,sz:f32,weight:f32,color:u32,col_step:f32,max_cols:usize)->Div{
 let mut holder=r(0.,0.,x+col_w+col_step,y+max_h);
 let step_y=sz*1.16;
 let cap=((max_h/step_y).floor() as usize).max(1);
 let mut col=0usize;
 let mut row=0usize;
 for g in text.graphemes(true){
  if g.trim().is_empty(){
   if row>0{row+=1}
   if row>=cap{col+=1;row=0;}
   if col>=max_cols{break}
   continue
  }
  if row>=cap{col+=1;row=0;}
  if col>=max_cols{break}
  let cx=x-col as f32*col_step;
  let cy=y+row as f32*step_y;
  holder=holder.child(line(cx,cy,col_w,step_y,sz,weight,g.to_owned()).text_center().text_color(rgb(color)));
  row+=1;
 }
 holder
}
impl Player {
 pub fn sync_small(&mut self,cx:&mut Context<Self>){
  let on=self.data["prefs"]["floating"]==true;
  if on==self.ui.mini_open{return}
  self.ui.mini_open=on;
  if !on {
   if let Some(handle)=self.ui.mini_handle.take(){
    cx.defer(move|cx|{let _=handle.update(cx,|_,w,_|w.remove_window());});
   }
   return
  }
  let caption=self.data["prefs"]["caption"]==true;
  let vertical=caption&&self.data["prefs"]["vertical"]==true;
  let owner=cx.weak_entity();
  cx.defer(move|cx|{
   let parent=owner.clone();
   let bounds=Bounds::centered(None,window_size(caption,vertical),cx);
   let opened=cx.open_window(WindowOptions{
     kind:WindowKind::PopUp,window_bounds:Some(WindowBounds::Windowed(bounds)),
     titlebar:None,focus:false,is_minimizable:false,is_resizable:false,..Default::default()
   },move|window,cx|{
     #[cfg(windows)] blend_frame(window);
     window.set_window_title("音趴 · 迷你播放器");
     let weak=owner.clone();
     window.on_window_should_close(cx,move|_,cx|{
       let _=weak.update(cx,|player,ctx|{
        player.ui.mini_handle=None;player.ui.mini_open=false;
        player.data["prefs"]["floating"]=json!(false);
        player.send(json!(["prefs","floating",false]));ctx.notify();
       });
       true
     });
     cx.new(move|cx|{
       if let Some(parent)=owner.upgrade(){cx.observe(&parent,|_,_,cx|cx.notify()).detach()}
       Mini{owner,mode:Some((caption,vertical))}
     })
   });
   let _=parent.update(cx,|p,_|{
   if let Ok(handle)=opened{p.ui.mini_handle=Some(handle)}
   else{
     p.ui.mini_open=false;p.send(json!(["prefs","floating",false]));
     p.toast_msg("未能打开迷你播放器")
   }
   });
  });
 }
}
impl Render for Mini{
 fn render(&mut self,w:&mut Window,cx:&mut Context<Self>)->impl IntoElement{
  let Some(owner)=self.owner.upgrade()else{w.remove_window();return div()};
  let player=owner.read(cx);let d=&player.data;
  let caption=d["prefs"]["caption"]==true;
  let vertical=caption&&d["prefs"]["vertical"]==true;
  if self.mode!=Some((caption,vertical)){
   self.mode=Some((caption,vertical));
   w.resize(window_size(caption,vertical));
  }
  let dark=player.dark();let fg=ink(dark);let accent=player.song_ink();
  let id=s(&d["current"]);
  let name=player.map.get(id).unwrap_or(&V::Null);
  let title=if s(&name["name"]).is_empty(){"音趴"}else{s(&name["name"])};
  let pos=player.pos();let lines=arr(&d["lines"]);
  let time=pos+num(&d["offset"])+num(&d["trackOffset"]);
  let current=lines.partition_point(|row|num(&row[0])<=time);
  let idx=current.saturating_sub(1);
  let row=if current>0{lines.get(idx)}else{None};
  let tail_end=(0..current.min(lines.len())).filter_map(|i|line_end(d,&lines[i],i)).reduce(f32::max);
  let gap=tail_end.is_some_and(|v|current<lines.len()&&num(&lines[current][0])-v>6.&&time>v+0.45);
  let outro=current==lines.len()&&tail_end.is_some_and(|v|time>v+0.6);
  let status=s(&d["lyricStatus"]);let alt_status=s(&d["lyricsState"]);
  let is_inst=status=="instrumental"||alt_status=="instrumental"||d["instrumental"]==true||(lines.len()<=1&&(has_inst_hint(title)||lines.first().is_some_and(|r|has_inst_hint(s(&r[1])))));
  let is_failed=status=="failed"||alt_status=="failed"||status=="error"||d["lyricError"].is_string();
  let orig_on=d["prefs"]["original"]!=false;
  let trans_on=d["prefs"]["translation"]!=false;
  let sub=if let Some(r)=row{
   if !orig_on&&!s(&r[2]).is_empty(){s(&r[2])}else{s(&r[1])}
  }else{s(&name["artist"])};
  let width=f32::from(w.viewport_size().width);let h=f32::from(w.viewport_size().height);
  let prog=(pos/num(&d["duration"]).max(1.)).clamp(0.,1.);

  if caption{
   let (main_line,sec_line)=if id.is_empty(){
    ("打开歌单，选一首歌","")
   }else if is_inst{
    ("纯音乐，请欣赏",title)
   }else if lines.is_empty(){
    if d["loading"]==true{("正在准备播放…",title)}
    else if is_failed{("歌词加载失败",title)}
    else{("暂无同步歌词",title)}
   }else if current==0{
    ("前奏",title)
   }else if gap{
    ("间奏",s(&lines[current][1]))
   }else if outro{
    ("尾奏",title)
   }else if let Some(r)=row{
    let main_t=if orig_on{s(&r[1])}else if trans_on&&!s(&r[2]).is_empty(){s(&r[2])}else{s(&r[1])};
    let sec_t=if orig_on&&trans_on{s(&r[2])}else{""};
    (main_t,sec_t)
   }else{(title,"")};

   let bg_col=rgb(mix(if dark{0x111620}else{0xf4faff},player.glow(),0.15));
   let orient_owner=self.owner.clone();
   if vertical{
    let mut pane=div().size_full().relative().font(ui_font(450.)).text_color(rgb(fg)).bg(bg_col);
    let mut drag=r(0.,0.,width,h).window_control_area(WindowControlArea::Drag);
    let body_y=36.;let body_h=(h-68.).max(80.);
    let char_count=main_line.graphemes(true).filter(|g|!g.trim().is_empty()).count();
    let v_sz=if char_count>26{15.5}else if !sec_line.is_empty(){19.}else{20.};
    if !sec_line.is_empty(){
     drag=drag
      .child(vertical_column(main_line,width-42.,body_y,30.,body_h,v_sz,680.,accent,28.,2))
      .child(vertical_column(sec_line,12.,body_y,22.,body_h,12.5,480.,muted(dark),20.,1));
    }else{
     let cap=((body_h/(v_sz*1.16)).floor() as usize).max(1);
     let start_x=if char_count>cap{width*0.5+4.}else{width*0.5-15.};
     drag=drag.child(vertical_column(main_line,start_x,body_y,30.,body_h,v_sz,680.,accent,34.,2));
    }
    drag=drag.child(line(10.,h-26.,width-20.,20.,11.,500.,title.to_owned()).text_center().text_color(rgb(muted(dark))));
    pane=pane.child(drag)
     .child(r(0.,h-2.,width*prog,2.).bg(rgb(accent)).opacity(0.65))
     .child(r(6.,4.,26.,22.).rounded(px(6.)).cursor_pointer().hover(|b|b.bg(rgba(0x8888992f)))
      .child(line(0.,0.,26.,22.,11.5,600.,"横").text_center().text_color(rgb(muted(dark))))
      .on_mouse_down(MouseButton::Left,move|_,_,app|{
       let _=orient_owner.update(app,|p,cx|{
        p.data["prefs"]["vertical"]=json!(false);
        p.send(json!(["prefs","vertical",false]));
        cx.notify();
       });
      }))
     .child(r(width-30.,4.,26.,22.).window_control_area(WindowControlArea::Close).child(line(0.,0.,26.,22.,15.,520.,"×").text_center()));
    return pane
   }

   return div().size_full().relative().font(ui_font(450.)).text_color(rgb(fg)).bg(bg_col)
    .child(r(0.,0.,width,h).window_control_area(WindowControlArea::Drag)
      .child(line(58.,9.,width-116.,22.,12.,540.,title.to_owned()).text_center().text_color(rgb(muted(dark))))
      .child(line(14.,33.,width-28.,32.,20.,680.,main_line.to_owned()).text_center().text_color(rgb(accent)))
      .child(line(16.,66.,width-32.,24.,13.,480.,sec_line.to_owned()).text_center().opacity(0.85)))
    .child(r(0.,h-2.,width*prog,2.).bg(rgb(accent)).opacity(0.65))
    .child(r(width-58.,4.,26.,24.).rounded(px(6.)).cursor_pointer().hover(|b|b.bg(rgba(0x8888992f)))
      .child(line(0.,0.,26.,24.,11.5,600.,"竖").text_center().text_color(rgb(muted(dark))))
      .on_mouse_down(MouseButton::Left,move|_,_,app|{
       let _=orient_owner.update(app,|p,cx|{
        p.data["prefs"]["vertical"]=json!(true);
        p.send(json!(["prefs","vertical",true]));
        cx.notify();
       });
      }))
    .child(r(width-30.,4.,26.,24.).window_control_area(WindowControlArea::Close).child(line(0.,0.,26.,24.,16.,520.,"×").text_center()))
  }

  let size=(h-24.).min(80.);let x=size+25.;
  let mut pane=div().size_full().relative().text_color(rgb(fg)).font(ui_font(400.))
   .bg(rgb(mix(if dark{0x101620}else{0xfaffff},player.glow(),if dark{0.13}else{0.12})))
   .child(r(0.,0.,width,h).window_control_area(WindowControlArea::Drag)
    .child(img(player.art.clone()).absolute().left(px(12.)).top(px(12.)).size(px(size)).rounded(px(10.)))
    .child(line(x,9.,width-x-38.,25.,16.,650.,title.to_string()))
    .child(line(x,34.,width-x-20.,21.,13.,460.,sub.to_string()).text_color(rgb(muted(dark))))
    .child(line(width-109.,h-39.,95.,24.,12.,400.,format!("{} / {}",clock(pos),clock(num(&d["duration"])))).text_right()))
   .child(r(0.,h-3.,width*prog,3.).bg(rgb(accent)));
  let liked=arr(&d["favorites"]).contains(&d["current"])||arr(&d["liked"]).contains(&d["current"]);
  for (key,cmd,x,y)in [
   ("prev",json!(["prev"]),x-5.,h-43.),
   (if d["paused"]==false{"pause"}else{"play"},json!(["pause"]),x+32.,h-43.),
   ("next",json!(["next"]),x+69.,h-43.),
   (if liked{"liked"}else{"heart"},json!(["heart",d["current"]]),x+106.,h-43.),
   ("close",json!(["prefs","floating",false]),width-34.,4.)]{
    let color=if key=="liked"{0xe63860}else if key=="close"{fg}else{accent};
    let z=if key=="close"{12.}else{17.};let m=(30.-z)*0.5;
    let owner=self.owner.clone();
    pane=pane.child(r(x,y,30.,30.).rounded_full().cursor_pointer().hover(|b|b.bg(rgba(0x8888992f)))
      .child(icon(key,m,m,z,color))
      .on_mouse_down(MouseButton::Left,move|_,_,app|{
       let _=owner.update(app,|p,cx|{
        if key=="close"{p.data["prefs"]["floating"]=json!(false)}
        if key!="heart"||!s(&cmd[1]).is_empty(){p.send(cmd.clone());}
        cx.notify();
       });
      }));
  }
  pane
 }
}
