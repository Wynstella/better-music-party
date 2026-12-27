//! Native artist, record and individual track views, with a shared-art transition.
use super::*;
use design::*;
use rows::{width_of,Kind};
use panels::Box3;
#[derive(Copy,Clone)]
pub struct Split {x:f32,y:f32,left:f32,right:f32,wide:f32,top:f32,side:f32,bottom:f32}
impl Player{
 fn split(&self)->Split{
   let [x,y,w,h]=self.frame_rect();let song=self.data["detail"]["kind"]=="song";
   let pad=if song{29.}else{33.};
   let gap=if song{(w-2.*pad)*0.04}else{(self.ui.width*0.03).clamp(24.,54.)};
   let inner=w-2.*pad-gap;
   let left=inner*0.38;let right=pad+left+gap;
   Split{x,y,left:pad+4.,right,wide:w-right-pad,top:if song{79.}else{78.},side:left-14.,bottom:h-if song{19.}else{32.}}
 }
 pub fn hero_rect(&self)->Box3{
   let l=self.split();let k=s(&self.data["detail"]["kind"]);
   let side=if k=="artist"{l.side.min(0.38*self.ui.height)}else{(l.side*0.74).min(0.41*self.ui.height)};
   let (ax,ay)=if k=="song"{(0.,4.)}else{(8.,14.)};
   [l.x+l.left+ax,l.y+l.top+ay-self.browser.left_scroll,side]
 }
 pub fn end_note(&mut self,w:&mut Window,c:&mut Context<Self>){
   self.browser.note_input=false;
   let value=self.query.clone();self.replace_input(&value,c);w.focus(&self.focus)
 }
 pub fn save_note(&mut self,c:&mut Context<Self>){
  if !self.browser.note_input{return}
  let text:String=self.input.read(c).content.trim().chars().take(600).collect();
  self.data["detail"]["note"]=json!(text);
  self.send(json!(["note_track",self.data["detail"]["id"],text]));
  self.browser.note_input=false;let value=self.query.clone();self.replace_input(&value,c);
 }
 pub fn record_action(&mut self,op:&str,a:&V,w:&mut Window,c:&mut Context<Self>)->bool{
   match op{
    "edit_note"=>{
      self.browser.note_input=true;let value=s(&self.data["detail"]["note"]).to_string();
      self.replace_input(&value,c);w.focus(&self.input.read(c).focus_handle(c))
    }
    "save_note"=>{self.save_note(c);w.focus(&self.focus)}
    "end_note"=>self.end_note(w,c),
    "block_similar"=>{
      let id=a[1].clone();let val=self.data["detail"]["blocked"]!=true;
      self.data["detail"]["blocked"]=json!(val);self.send(json!(["block_song",id,val]))
    }
    "detail_again"=>{self.data["detailBusy"]=json!(true);self.send(json!(["detail",self.data["detail"]["kind"],self.data["detail"]["id"]]))}
    "share_item"=>{
     let d=&self.data["detail"];let item=self.map.get(s(&d["id"])).unwrap_or(&V::Null);
     let kind=s(&d["kind"]);let mut text=if kind=="artist"{s(&d["title"]).to_string()}else{format!("{} - {}",s(&item["artist"]),s(&d["title"]))};
     let id=if kind=="song"{s(&d["id"]).strip_prefix('w').and_then(|t|t.parse().ok())}else{d["remote"].as_u64()};
     if let Some(id)=id{text.push_str(&format!("\nhttps://music.163.com/#/{kind}?id={id}"))}
     c.write_to_clipboard(ClipboardItem::new_string(text));self.toast_msg("已复制分享信息");
    }
    _=>return false
   } true
 }
 pub fn animated_art(&self)->Option<Div>{
   if self.data["prefs"]["reduced"]==true||!self.shown{return None}
   let f=self.browser.flip.as_ref()?;let t=(self.ui.now-f.start)/if f.back{0.29}else{0.36};
   if t>1.{return None}
   let progress=bezier(t,0.2,0.79,0.18,1.);
   let [x,y,s]=std::array::from_fn(|i|lerp(f.origin[i],f.dest[i],progress));
   let rad=(s*0.14).clamp(6.,15.);
   let pic=img(f.pic.clone()).size_full().object_fit(ObjectFit::Cover).rounded(px(rad));
   let mut box1=r(x,y,s,s).rounded(px(rad)).shadow(vec![shadow(0x152432,0.22,10.,28.,-4.)]).child(pic);
   if !f.back&&let Some(hi)=&self.browser.hero{box1=box1.child(img(hi.clone()).absolute().left_0().top_0().size_full().object_fit(ObjectFit::Cover).rounded(px(rad)).opacity(((t-0.3)/0.5).clamp(0.,1.)))}
   Some(box1.opacity(if f.back{(1.-(t-0.82)/0.18).clamp(0.,1.)}else{1.}))
 }
 fn record_button(&self,x:f32,y:f32,w:f32,key:&'static str,title:&str,solid:bool,a:V,c:&mut Context<Self>)->Div{
   let fg=if solid{readable_on(self.sheet_ink())}else{self.sheet_ink()};
   let mut b=press(x,y,w,32.,a,c).rounded_full().border_1().border_color(alpha(self.sheet_ink(),0.22));
   if solid{b=b.bg(rgb(self.sheet_ink())).hover(|b|b.opacity(0.85))}else{b=b.bg(alpha(self.sheet_ink(),0.072)).hover(|b|b.bg(rgba(0x8e9cab48)))}
   let z=if key==""{0.}else{20.};
   if !key.is_empty(){b=b.child(icon(key,12.,8.,14.,fg))}
   b.child(line(z-1.,-1.,w-z,32.,14.,620.,title.to_owned()).text_center().text_color(rgb(fg)))
 }
 fn pill_group(&self,mut layer:Div,y:f32,avail:f32,c:&mut Context<Self>)->(Div,f32){
  let d=&self.data["detail"];let k=s(&d["kind"]);let id=&d["id"];let sub=d["subscribed"]==true;
  let song=k=="song";let mut left=0.;let mut yy=y;
  if song{
   layer=layer.child(self.record_button(0.,y,84.,"play",if arr(&self.data["orders"]).contains(id){"再点"}else{"点歌"},true,json!(["add",id]),c))
    .child(self.like_button(96.,y,id,c))
    .child(self.small_action(142.,y,89.,32.,"下一首播放",json!(["next_in_line",id]),c));
  }else{
   if arr(&d["tracks"]).len()>1{
    layer=layer.child(self.record_button(0.,yy,106.,"plus","全部点歌",true,json!(["batch",d["tracks"]]),c))
     .child(self.record_button(114.,yy,82.,"","随机点歌",false,json!(["batch_shuffle",d["tracks"]]),c));
    left=204.;
   }
   let fav=if d["remote"].is_number(){json!(["subscribe","album",d["remote"],!sub])}else{json!(["save_album",id,!sub,d["collection_keys"]])};
   if left+100.>avail{left=0.;yy+=38.;}
   layer=layer.child(self.record_button(left,yy,101.,if sub{"tick"}else{"plus"},if sub{"已收藏"}else{"收藏专辑"},false,fav,c))
  }
  (layer,yy+32.)
 }
 fn album_art(&self,l:Split,c:&mut Context<Self>)->(Div,f32){
  let artist=self.data["detail"]["kind"]=="artist";let song=self.data["detail"]["kind"]=="song";
  let [x,y,side]=self.hero_rect();let bx=x-l.x-l.left;let by=y-l.y-l.top+self.browser.left_scroll;
  let h=if artist{side*1.04}else{side};
  let mut layer=r(0.,0.,l.side,h+by+12.);
  let reduced=self.data["prefs"]["reduced"]==true;
  let elapsed=self.ui.now-self.ui.controls.last_tab;
  if !artist{
   let disk=side*0.96;
   let t=if song||reduced{1.}else{bezier(elapsed/0.6,0.2,0.7,0.2,1.)};
   let turns=if reduced{0.}else if song{elapsed/18.}else{(t-1.)/15.};
   let vx=bx+(0.36-0.27*(1.-t))*side;
   let vy=by+0.02*side;
   let vinyl=r(vx,vy,disk,disk)
     .rounded_full().bg(Background::party_vinyl(rgb(self.tone()).into(),turns,self.ui.dpi))
     .shadow(vec![shadow(0x11182b,0.27,14.,32.,0.)]);
   layer=layer.child(vinyl);
   if self.data["prefs"]["tonearm"]==true{
    let playing=song&&self.data["paused"]!=true;
    let engage=if song{if playing{1.}else{0.34}}else{0.22*t};
    let px0=vx+disk*0.93;let py0=vy+disk*0.09;
    let tip_x=vx+disk*lerp(0.92,0.77,engage);
    let tip_y=vy+disk*lerp(0.50,0.62,engage);
    let elbow_x=lerp(px0,tip_x,0.62)+disk*0.042;
    let elbow_y=lerp(py0,tip_y,0.62)+disk*0.018;
    let tail_x=px0-(elbow_x-px0)*0.16;
    let tail_y=py0-(elbow_y-py0)*0.16;
    let head_x=tip_x-(tip_x-elbow_x)*0.14;
    let head_y=tip_y-(tip_y-elbow_y)*0.14;
    let dark=self.dark();
    let arm_col=alpha(if dark{0xdbe7f2}else{0x26394a},0.56*t);
    let head_col=alpha(if dark{0xeff6fc}else{0x1b2b38},0.68*t);
    let shadow_col=alpha(0x0b1520,0.18*t);
    let pivot_bg=alpha(if dark{0xd7e3ee}else{0x253746},0.34*t);
    let pivot_pin=alpha(self.sheet_accent(),0.72*t);
    let arm_layer=r(0.,0.,l.side+44.,h+by+12.).child(canvas(|_,_,_|(),move|bounds,_,win,_|{
     let pt=|dx:f32,dy:f32|point(bounds.origin.x+px(dx),bounds.origin.y+px(dy));
     let mut sh=PathBuilder::stroke(px(2.4));
     sh.move_to(pt(tail_x+1.2,tail_y+2.));sh.line_to(pt(px0+1.2,py0+2.));sh.line_to(pt(elbow_x+1.2,elbow_y+2.));sh.line_to(pt(tip_x+1.2,tip_y+2.));
     if let Ok(p)=sh.build(){win.paint_path(p,shadow_col)}
     let mut arm=PathBuilder::stroke(px(2.2));
     arm.move_to(pt(tail_x,tail_y));arm.line_to(pt(px0,py0));arm.line_to(pt(elbow_x,elbow_y));arm.line_to(pt(tip_x,tip_y));
     if let Ok(p)=arm.build(){win.paint_path(p,arm_col)}
     let mut cw=PathBuilder::stroke(px(4.8));
     cw.move_to(pt(tail_x,tail_y));cw.line_to(pt(lerp(tail_x,px0,0.55),lerp(tail_y,py0,0.55)));
     if let Ok(p)=cw.build(){win.paint_path(p,arm_col)}
     let mut hs=PathBuilder::stroke(px(4.2));
     hs.move_to(pt(head_x,head_y));hs.line_to(pt(tip_x,tip_y));
     if let Ok(p)=hs.build(){win.paint_path(p,head_col)}
    }).size_full()).child(r(px0-6.5,py0-6.5,13.,13.).rounded_full().bg(pivot_bg).border_1().border_color(alpha(self.sheet_ink(),0.18*t))
     .child(r(4.,4.,5.,5.).rounded_full().bg(pivot_pin)));
    layer=layer.child(arm_layer);
   }
  }
  let mut cover=r(bx,by,side,h).rounded(px(15.)).bg(alpha(self.sheet_muted(),0.13)).shadow(vec![
    shadow(0x152333,0.22,12.,30.,-3.),shadow(0x121e2a,0.15,3.,8.,-1.)]);
  if let Some(pic)=&self.browser.hero{
   let mut alpha=1.;
   if !reduced&&let Some((old,at))=&self.browser.hero_alt{
    alpha=bezier((self.ui.now-at)/0.25,0.22,0.8,0.24,1.);
    cover=cover.child(img(old.clone()).absolute().size_full().rounded(px(15.)).object_fit(ObjectFit::Cover));
   }
   cover=cover.child(img(pic.clone()).absolute().size_full().rounded(px(15.)).object_fit(ObjectFit::Cover).opacity(alpha))
  }else{
   cover=cover.child(icon(if artist{"user"}else{"headphones"},side*0.36,h*0.36,side*0.28,self.sheet_muted()).opacity(0.5));
  }
  if !reduced&&self.browser.flip.as_ref().is_some_and(|f|!f.back&&self.ui.now-f.start<0.35){cover=cover.opacity(0.)}
  if self.browser.hero.is_some(){
   cover=cover.cursor_pointer().on_mouse_up(MouseButton::Left,c.listener(|p,_,_,c|{p.browser.section="cover".into();c.stop_propagation();c.notify()}))
  }
  (layer.child(cover),by+h)
 }


 pub fn paragraph(&self,layer:Div,x:f32,top:f32,width:f32,words:&str,size:f32,weight:f32,lh:f32,max:usize,color:u32,win:&Window)->(Div,f32,bool){
   let parts=crate::lyrics::wrap(win,words,size,width,ui_font(weight),max+1);
   let clipped=parts.len()>max;let mut p=layer;let mut y=top;
   for (i,range) in parts.iter().take(max).enumerate(){
    let mut label=words[range.clone()].trim().to_owned();
    if i+1==max&&clipped{label.pop();label.push('…')}
    p=p.child(line(x,y,width,lh,size,weight,label).text_color(rgb(color)));y+=lh;
   }
   (p,y,clipped)
 }
 fn left_column(&self,l:Split,win:&Window,c:&mut Context<Self>)->Div{
   let detail=&self.data["detail"];let kind=s(&detail["kind"]);let id=s(&detail["id"]);let item=self.map.get(id).unwrap_or(&V::Null);
   let artist=kind=="artist";let song=kind=="song";let w=l.side;
   let (art,am)=self.album_art(l,c);
   let name=s(&detail["title"]);let fg=self.sheet_ink();let sub=self.sheet_muted();
   let (mut left,mut top,_)=self.paragraph(art,0.,am+if song{14.}else{23.},w,name,23.,700.,31.,5,fg,win);
   let cnt=arr(&detail["tracks"]).len();
   if artist{
    top+=11.;
    let info=if !s(&detail["sub"]).is_empty(){s(&detail["sub"]).to_owned()}else{format!("{cnt} 首歌曲")};
    let space=(width_of(&self.metrics,&info,13.,450.)+14.).min(w-91.);
    left=left.child(line(0.,top,space,32.,13.,450.,info).text_color(rgb(sub)));
    let follows=detail["subscribed"]==true;
    let cmd=if detail["remote"].is_number(){json!(["subscribe","artist",detail["remote"],!follows])}else{json!(["save_artist",id,!follows,detail["collection_keys"]])};
    left=left.child(self.record_button(space,top,if follows{86.}else{75.},if follows{"tick"}else{"plus"},if follows{"已关注"}else{"关注"},false,cmd,c));
    top+=47.;
   }else{
    let act=self.link_action("artist",item,None);
    let who=if song||s(&detail["sub"]).is_empty(){s(&item["artist"])}else{s(&detail["sub"])};
    top+=if song{11.}else{5.};
    left=left.child(press(0.,top,w,24.,act,c).hover(|d|d.underline()).child(line(0.,0.,w,24.,if song{16.}else{14.},if song{445.}else{585.},who.to_string()).text_color(rgb(if song{fg}else{self.sheet_accent()}))));
    top+=27.;
    if song{
     let album=s(&item["album"]);
     if !album.is_empty(){
      left=left.child(press(0.,top,w,23.,self.link_action("album",item,None),c).hover(|b|b.underline()).child(line(0.,0.,w,23.,14.,460.,format!("专辑：{album}")).text_color(rgb(sub))));
      top+=23.;
     }
    }else{
     let date=s(&detail["date"]);
     let meta=if date.is_empty(){format!("{cnt} 首歌曲")}else{format!("{date} · {cnt} 首歌曲")};
     left=left.child(line(0.,top,w,22.,13.,465.,meta).text_color(rgb(sub)));
     top+=22.;
    }
    top+=15.;(left,top)=self.pill_group(left,top,w,c);top+=16.;
   }
   let desc=if song{s(&detail["intro"])}else{s(&detail["desc"])};
   if !desc.trim().is_empty(){
    if song{left=left.child(line(0.,top,w,25.,14.,685.,"专辑简介"));top+=29.;}
    let clipped;
    (left,top,clipped)=self.paragraph(left,0.,top,w,desc.trim(),14.,435.,24.,if self.browser.expanded{512}else{4},sub,win);
    if clipped||self.browser.expanded{
     left=left.child(self.small_action(-4.,top+1.,75.,26.,if self.browser.expanded{"收起简介"}else{"展开简介"},json!(["expand"]),c).text_color(rgb(self.sheet_accent())));top+=28.;
    }
   }
   let vh=(l.bottom-l.top).min(self.ui.height*0.72).min(770.);
   let max=(top+10.-vh).max(0.);
   let offset=self.browser.left_scroll.min(max);
   let mut rail=r(l.left-28.,l.top-24.,l.side+71.,vh+41.).overflow_hidden().child(left.absolute().left(px(28.)).top(px(24.-offset)).h(px(top+6.)))
    .on_scroll_wheel(c.listener(move|p,e:&ScrollWheelEvent,_,cx|{
      let d=f32::from(e.delta.pixel_delta(px(40.)).y);
      p.browser.left_scroll=(p.browser.left_scroll.min(max)-d).clamp(0.,max);
      p.ui.scrolled=true;cx.stop_propagation();cx.notify();
    }));
   if max>0.5{let bar=(vh*vh/(top+10.)).max(26.);
     rail=rail.child(r(w+33.,24.+offset/max*(vh-bar),3.,bar).rounded_full().bg(alpha(self.sheet_muted(),0.18)))
   }
   rail
 }
 fn album_grid(&self,l:Split,top:f32,c:&mut Context<Self>)->Div{
  let n=self.visible.len();let w=l.wide;let h=l.bottom-top;let cols=((w/180.).floor()as usize).clamp(2,4);
  let wide=(w/cols as f32-28.).min(160.);let stride=wide+98.;let slot=(w-20.-cols as f32*wide)/(cols-1)as f32+wide;
  let rows=n.div_ceil(cols);let height=(rows as f32*stride+52.).max(h);
  let mut grid=div().w(px(w)).h(px(height));
  let offset=self.scroll.clamp(0.,height-h);
  let start=(offset/stride)as usize*cols;
  for i in start..n.min((((offset+h)/stride).ceil()as usize+1)*cols){
   let id=s(&self.visible[i]);let Some(item)=self.map.get(id)else{continue};
   let x=10.+slot*(i%cols)as f32;let y=12.+stride*(i/cols)as f32;
   let rect=panels::place(self.frame_rect(),l.right+x,top+y-offset,wide);
   let title=if !s(&item["album"]).is_empty(){s(&item["album"])}else{s(&item["name"])};
   let mut card=press(x-8.,y-8.,wide+16.,stride-7.,self.link_action("album",item,Some(rect)),c).rounded(px(18.)).hover(|e|e.bg(rgba(0x93a6ba28)))
     .child(self.local_image(id,title,8.,8.,wide,14.).shadow(vec![shadow(0x1e3445,0.16,6.,16.,-3.)]))
     .child(line(8.,wide+17.,wide,23.,14.,630.,title.to_owned()));
   let date=s(&item["date"]);let kind=s(&item["type"]);let count=num(&item["count"])as i32;
   let desc=format!("{}{}",if !kind.is_empty(){kind}else{"专辑"},if count>0{format!(" · {count} 首")}else{String::new()});
   card=card.child(line(8.,wide+41.,wide,21.,12.,410.,date.to_owned()).text_color(rgb(self.sheet_muted())))
      .child(line(8.,wide+61.,wide,21.,12.,410.,desc).text_color(rgb(self.sheet_muted())));
   grid=grid.child(card)
  }
  let more=self.data["detail"]["albumMore"]==true;
  grid=grid.child(line(4.,rows as f32*stride+12.,w-8.,22.,12.,430.,if n==0{"暂时没有专辑"}else if more{"正在读取更多专辑…"}else{"已看完全部专辑"}).text_center().text_color(rgb(self.sheet_muted())));
  self.scroll_view(l.right,top,w,h,height,grid,c)
 }
 fn tracks_column(&self,l:Split,c:&mut Context<Self>)->Div{
  let d=&self.data["detail"];let artist=d["kind"]=="artist";let tabs=self.browser.albums;
  let n=arr(&d["tracks"]).len();let sub=self.sheet_muted();let w=l.wide;let x=l.right;
  let mut body=div().size_full().relative();
  let mut top=l.top-10.;
  if artist{
   let mut bar=r(x,top,w,38.);
   for (i,title) in ["热门歌曲","最近专辑"].iter().enumerate(){
     let on=tabs==(i==1);
     let mut button=press(93.*i as f32,0.,86.,37.,json!(["albums",i==1]),c).child(line(10.,0.,78.,33.,14.,if on{635.}else{480.},*title).text_color(rgb(if on{self.sheet_ink()}else{sub})));
     if on{button=button.child(r(10.,35.,54.,2.).bg(rgb(self.sheet_accent())))}
     bar=bar.child(button)
   }
   body=body.child(bar);top+=58.;
   if tabs{
    return body.child(line(x,top-4.,w,23.,12.,435.,"按发行时间从新到旧 · 下滑发现更多").text_color(rgb(sub))).child(self.album_grid(l,top+30.,c))
   }
  }
  if self.browser.multi{
   body=body.child(self.row_controls(x,top-2.,w,c))
    .child(line(x,top-2.,w-280.,32.,15.,625.,format!("已选 {} 首",self.browser.selected.len())));
  }else{
   let width=(w*0.415).clamp(185.,240.);
   body=body.child(line(x,top-2.,w-width-88.,32.,16.,665.,format!("{} · {n} 首",if artist{"热门歌曲"}else{"专辑歌曲"})))
    .child(self.search_field(x+w-width-60.,top-1.,width,32.,true,c))
    .child(self.row_controls(x+w-55.,top-2.,55.,c))
  }
  top+=40.;
  if self.visible.is_empty(){
    let label=if self.data["detailBusy"]==true{"正在读取曲目…"}else if !self.query.is_empty(){"没有匹配的歌曲"}else{"暂时没有曲目"};
    body=body.child(line(x,top+30.,w,28.,14.,510.,label).text_color(rgb(sub)).text_center());
    if self.data["detailBusy"]!=true&&self.query.is_empty(){body=body.child(self.chip(x+w*0.5-42.,top+70.,84.,30.,"重试",false,json!(["detail_again"]),c))}
  }else{body=body.child(self.track_list(if artist{Kind::Songs}else{Kind::Album},x,top,w,l.bottom-top,c))}
  body
 }


 fn song_column(&self,l:Split,win:&Window,c:&mut Context<Self>)->Div{
  let d=&self.data["detail"];let w=l.wide;let h=l.bottom-l.top;let id=&d["id"];
  let fg=self.sheet_ink();let sub=self.sheet_muted();
  let mut slab=r(0.,0.,w,100.);let mut y=0.;
  if !self.visible.is_empty(){
   let rows_h=self.visible.len()as f32*70.;
   slab=slab.child(line(0.,0.,w,24.,16.,660.,"相似歌曲"));
   y+=30.;
   let block=self.row_slice(Kind::Similar,l.right,l.top,w,h,self.scroll-y,c);
   slab=slab.child(block.top(px(y)));y+=rows_h+16.;
  }
  let credits=arr(&d["credits"]);
  if !credits.is_empty(){
    slab=slab.child(r(0.,y,w-15.,1.).bg(self.faint())).child(line(0.,y+16.,w,24.,15.,665.,"歌曲制作"));y+=47.;
    for a in credits{
      let msg=s(a);if msg.is_empty(){continue}
      (slab,y,_)=self.paragraph(slab,1.,y,w-28.,msg,14.,445.,23.,4,sub,win)
    }y+=17.;
  }
  let count=num(&d["plays"])as usize;
  let message=if count>0{format!("播放 {count} 次    累计 {}    最近收听 {}",clock(num(&d["seconds"])),s(&d["last"]))}else{"在独立版播放后，这里会显示收听记录".into()};
  slab=slab.child(r(0.,y,w-14.,1.).bg(self.faint()))
    .child(line(0.,y+15.,w,24.,15.,650.,"我的播放记录"))
    .child(line(0.,y+44.,w,24.,14.,435.,message).text_color(rgb(sub)));y+=85.;
  for (section,label) in [("versions","本地版本"),("notes","个人笔记")]{
    let on=self.browser.section==section;let versions=arr(&d["versions"]);
    if section=="versions"&&versions.is_empty(){continue}
    let desc=if section=="versions"{format!("本地版本 · {}",versions.len())}else if s(&d["note"]).is_empty(){label.into()}else{"个人笔记 · 已记录".into()};
    slab=slab.child(press(0.,y,w-14.,46.,json!(["section",if on{""}else{section}]),c)
     .border_t_1().border_color(self.faint()).child(icon(if on{"down"}else{"forward"},1.,17.,12.,fg)).child(line(22.,0.,w-42.,46.,14.,595.,desc)));
    y+=46.;
    if on&&section=="versions"{
     for (i,v) in versions.iter().enumerate(){
      let Some(it)=self.map.get(s(v))else{continue};
      slab=slab.child(line(20.,y,w-118.,32.,14.,465.,format!("{} · {} · {}",s(&it["fmt"]),s(&it["name"]),clock(num(&it["dur"])))))
       .child(self.small_action(w-96.,y,70.,32.,"播放",json!(["list",versions,i]),c));y+=36.;
     }
    }
    if on&&section=="notes"{
     if self.browser.note_input{
      slab=slab.child(self.search_field(10.,y,w-162.,38.,false,c)).child(self.chip(w-139.,y+2.,54.,33.,"取消",false,json!(["end_note"]),c))
       .child(self.chip(w-77.,y+2.,54.,33.,"保存",true,json!(["save_note"]),c));y+=56.
     }else{
      let note=s(&d["note"]);
      (slab,y,_)=self.paragraph(slab,14.,y,w-50.,if note.is_empty(){"尚未添加笔记"}else{note},14.,440.,23.,40,sub,win);
      slab=slab.child(self.small_action(5.,y+4.,90.,32.,"编辑笔记",json!(["edit_note"]),c).text_color(rgb(self.sheet_accent())));y+=47.;
     }
    }
  }
  slab=slab.child(r(0.,y,w-14.,1.).bg(self.faint())).child(self.small_action(0.,y+12.,162.,32.,if d["blocked"]==true{"恢复相似推荐"}else{"对这首歌不感兴趣"},json!(["block_similar",id]),c).text_color(rgb(sub)));
  self.scroll_view(l.right,l.top,w,h,y+80.,slab.h(px(y+80.)),c)
 }
 pub fn catalog(&self,x:f32,y:f32,win:&Window,c:&mut Context<Self>)->Div{
  let [_,_,w,h]=self.frame_rect();let layout=self.split();let kind=s(&self.data["detail"]["kind"]);
  let nested=!self.browser.nav.is_empty();let song=kind=="song";let fg=self.sheet_ink();
  let mut pane=self.start_frame(x,y,w,h);
  if nested{
   pane=pane.child(press(14.,11.,83.,33.,json!(["back"]),c).rounded_full().border_1().border_color(self.faint()).hover(|b|b.bg(rgba(0x8aafbd33)))
     .child(icon("back",13.,8.,15.,fg)).child(line(36.,-1.,44.,33.,14.,630.,"返回")));
  }
  let mut header=if song{"曲目档案"}else if kind=="artist"{"歌手详情"}else{"专辑详情"}.to_owned();
  if let Some(prev)=self.browser.nav.last().filter(|a|a.tab=="detail"){
   let old=s(&prev.detail["title"]);if !old.is_empty(){header.push_str(" / ");header.push_str(old)}
  }
  pane=pane.child(line(if nested{110.}else{23.},9.,w-325.,38.,if song{12.}else{14.},if song{575.}else{645.},header))
    .child(self.chip(w-134.,15.,77.,25.,"复制分享",false,json!(["share_item"]),c).bg(alpha(fg,0.08)))
    .child(icon_action("close",w-47.,11.,32.,13.,fg,json!(["close"]),c));
  if !song{
   pane=pane.child(line(22.,h-28.,w-44.,22.,11.,435.,if self.data["detail"]["remote"].is_number(){"音乐信息来自网易云音乐"}else{"音乐信息来自本地音乐库"}).text_center().text_color(rgb(self.sheet_muted())).opacity(0.86))
  }
  let right=if song{self.song_column(layout,win,c)}else{self.tracks_column(layout,c)};
  pane=pane.child(self.view_transition(right)).child(self.left_column(layout,win,c)).child(self.list_menus(w,h,c));
  if self.browser.section=="cover"&&let Some(pic)=&self.browser.hero{
    let side=(h-58.).min(w-70.);
    pane=pane.child(press(0.,0.,w,h,json!(["section",""]),c).occlude().rounded(px(23.)).bg(self.frosting(0x0d1725,0.67,16.,0.2,1.05))
     .child(img(pic.clone()).absolute().left(px((w-side)*0.5)).top(px((h-side)*0.5)).size(px(side)).rounded(px(16.)))
     .child(icon("close",w-40.,20.,15.,0xffffff)))
  }
  pane
 }
}

