//! Virtual rows shared by search, daily mix, artist, local library and album.
use super::*;
use design::*;
use panels::{place,lossless};
use std::cell::RefCell;
use std::collections::HashSet;
#[derive(Clone,Copy,PartialEq)]
pub enum Kind {Songs,Local,Album,Similar,History,Queue}
impl Kind {
 pub fn stride(self)->f32{match self{Self::Album=>58.,Self::Local=>64.,Self::Similar=>70.,_=>60.}}
}
thread_local!{
 static WIDTH_CACHE:RefCell<HashMap<(String,u32,u32),f32>>=RefCell::new(HashMap::new());
}
pub fn width_of(c:&WindowTextSystem,t:&str,z:f32,weight:f32)->f32{
 if t.is_empty(){return 0.}
 let key=(t.to_owned(),z.to_bits(),weight.to_bits());
 if let Some(w)=WIDTH_CACHE.with(|cache|cache.borrow().get(&key).copied()){return w}
 let run=TextRun{len:t.len(),font:ui_font(weight),color:black(),background_color:None,underline:None,strikethrough:None};
 let w=f32::from(c.shape_line(t.to_owned().into(),px(z),&[run],None).width);
 WIDTH_CACHE.with(|cache|{
  let mut map=cache.borrow_mut();
  if map.len()>=512{map.clear()}
  map.insert(key,w);
 });
 w
}
struct RowSets<'a>{
 fav:HashSet<&'a str>,
 liked:HashSet<&'a str>,
 orders:HashSet<&'a str>,
 selected:HashSet<&'a str>,
}
impl<'a> RowSets<'a>{
 fn from_player(p:&'a Player)->Self{
  Self{
   fav:arr(&p.data["favorites"]).iter().map(s).filter(|k|!k.is_empty()).collect(),
   liked:arr(&p.data["liked"]).iter().map(s).filter(|k|!k.is_empty()).collect(),
   orders:arr(&p.data["orders"]).iter().map(s).filter(|k|!k.is_empty()).collect(),
   selected:p.browser.selected.iter().map(s).filter(|k|!k.is_empty()).collect(),
  }
 }
 fn is_chosen(&self,id:&str)->bool{self.fav.contains(id)||self.liked.contains(id)}
}
impl Player{
 pub fn chosen(&self,id:&V)->bool{arr(&self.data["favorites"]).contains(id)||arr(&self.data["liked"]).contains(id)}
 pub fn local_image(&self,id:&str,name:&str,x:f32,y:f32,z:f32,rad:f32)->Div{
   let mut t=r(x,y,z,z).rounded(px(rad)).bg(alpha(self.sheet_muted(),0.095));
   if let Some(pic)=self.tile(id){
    t=t.child(img(pic).size_full().rounded(px(rad)).object_fit(ObjectFit::Cover)).shadow(vec![shadow(0x283134,0.14,2.,5.,0.)])
   }else{
    t=t.border_1().border_color(alpha(self.sheet_muted(),0.18)).child(line(0.,0.,z,z,12.,550.,name.chars().take(1).collect::<String>()).text_center().opacity(0.78))
   }
   t
 }
 pub fn hover_row(&mut self,idx:Option<usize>){
  if self.browser.hover.map(|a|a.0)==idx{return}
  self.browser.prev_hover=self.browser.hover.map(|(id,t)|(id,self.ui.now,(t.elapsed().as_secs_f32()/0.18).min(1.)));
  self.browser.hover=idx.map(|i|(i,Instant::now()));
 }
 pub fn hot_row(&self,i:usize,x:f32,y:f32,w:f32,h:f32)->bool{
  self.browser.row_menu.is_none()&&self.ui.controls.menu.is_empty()&&self.hit(x,y,w,h)&&self.ui.controls.slider.is_none()&&self.browser.drag.is_none()&&self.fade>0.91
 }
 pub fn add_button(&self,id:&V,x:f32,y:f32,idx:usize,hot:bool,c:&mut Context<Self>)->Div{
  let ordered=arr(&self.data["orders"]).contains(id);
  self.add_button_with(id,ordered,x,y,idx,hot,c)
 }
 fn row_extent(&self,idx:usize,ordered:bool,hot:bool)->(f32,f32){
  let (mut extent,mut alpha_text)=(0.,0.);
  if ordered||hot&&(self.data["prefs"]["reduced"]==true||self.ui.preview.enabled){extent=1.;alpha_text=1.}
  else if let Some((i,since))=self.browser.hover && i==idx && hot{
    let t=since.elapsed().as_secs_f32();
    extent=bezier(t/0.185,0.2,0.84,0.25,1.);alpha_text=((t-0.035)/0.115).clamp(0.,1.);
  }else if let Some((i,since,start))=self.browser.prev_hover && i==idx{
    extent=start*(1.-bezier((self.ui.now-since)/0.14,0.33,0.7,0.4,1.));alpha_text=extent*extent;
  }
  (extent,alpha_text)
 }
 fn add_button_with(&self,id:&V,ordered:bool,x:f32,y:f32,idx:usize,hot:bool,c:&mut Context<Self>)->Div{
  let (extent,alpha_text)=self.row_extent(idx,ordered,hot);
  let w=32.+40.*extent;

  let tint=if self.tab=="local"||hot||ordered{self.sheet_accent()}else{self.sheet_ink()};
  let mut button=press(x-w,y,w,32.,json!(["add",id]),c).rounded(px(12.)).overflow_hidden()
    .bg(alpha(self.tone(),0.11*extent)).border_1().border_color(alpha(self.tone(),0.30*extent))
    .hover(|e|e.bg(rgba(0x86aaba48))).child(icon("plus",8.+2.*extent,8.,14.,tint));
  if alpha_text>0.01{
    button=button.child(line(30.,-1.,34.,32.,14.,600.,if ordered{"再点"}else{"点歌"}).text_color(rgb(tint)).opacity(alpha_text));
  }
  button
 }
 pub fn like_button(&self,x:f32,y:f32,id:&V,c:&mut Context<Self>)->Div{
   self.like_button_with(x,y,id,self.chosen(id),c)
 }
 fn like_button_with(&self,x:f32,y:f32,id:&V,liked:bool,c:&mut Context<Self>)->Div{
   let heart_col=if liked{if self.dark(){0xff6b8b}else{0xd6244f}}else{self.sheet_muted()};
   let mut el=icon_action(if liked{"liked"}else{"heart"},x,y,32.,17.,heart_col,json!(["heart",id]),c);
   if liked{el=el.rounded(px(11.)).bg(alpha(if self.dark(){0x891e3e}else{0xffebf0},0.90))}else{el=el.opacity(0.68)}
   el
 }
 pub fn info_line(&self,x:f32,y:f32,avail:f32,v:&V,origin:Option<[f32;3]>,c:&mut Context<Self>)->Div{
   let mut holder=r(x,y,avail,20.).overflow_hidden().text_color(rgb(self.sheet_muted()));let mut cursor=0.;
   for k in ["artist","album"]{
    let t=s(&v[k]);if t.is_empty()||avail-cursor<15.{continue}
    if cursor>0.{holder=holder.child(line(cursor,0.,10.,20.,13.,420.," · ").text_center());cursor+=9.;}
    let w=(width_of(&self.metrics,t,13.,435.)+1.).min(avail-cursor);
    let btn=press(cursor,0.,w,20.,self.link_action(k,v,origin),c).hover(|d|d.underline())
     .child(line(0.,0.,w,20.,13.,435.,t.to_owned()));
    holder=holder.child(btn);cursor+=w;
   }
   holder
 }
 pub fn row_controls(&self,x:f32,y:f32,w:f32,c:&mut Context<Self>)->Div{
  let mut el=r(x,y,w,33.);let tone=self.sheet_accent();
  if self.browser.multi{
   let n=self.browser.selected.len();
   let all=n>0&&!self.visible.is_empty()&&{
    let sel:HashSet<&str>=self.browser.selected.iter().map(s).filter(|k|!k.is_empty()).collect();
    self.visible.iter().all(|a|sel.contains(s(a)))
   };
   let add_label=format!("加入队列 {n}");
   let add_w=(width_of(&self.metrics,&add_label,13.,600.)+20.).max(96.);
   let mut right=w;
   for (z,label,command) in [(50.,"取消".to_string(),json!(["multi"])),(add_w,add_label,json!(["addmarked"])),(59.,"播放".into(),json!(["play_marked"])),(54.,(if all{"全不选"}else{"全选"}).into(),json!(["all_mark"]))]{
     right-=z;
     if right>=-1.{
      el=el.child(self.small_action(right,0.,z,32.,label,command,c).text_color(rgb(tone)))
     }
   }
  }else{
   el=el.child(self.small_action(w-52.,0.,52.,32.,"多选",json!(["multi"]),c).text_color(rgb(tone)))
  }
  el
 }
 pub fn track_row(&self,kind:Kind,i:usize,x:f32,y:f32,w:f32,inside:f32,c:&mut Context<Self>)->Div{
  let sets=RowSets::from_player(self);
  self.track_row_with(kind,i,x,y,w,inside,&sets,c)
 }
 fn track_row_with(&self,kind:Kind,i:usize,x:f32,y:f32,w:f32,inside:f32,sets:&RowSets<'_>,c:&mut Context<Self>)->Div{
  let id=&self.visible[i];let key=s(id);let item=self.map.get(key).unwrap_or(&V::Null);let name=s(&item["name"]);
  let stride=kind.stride();let center=stride*0.5;let local=kind==Kind::Local;
  let hot=self.hot_row(i,x,y,w,stride);
  let mut row=r(0.,inside,w,stride).rounded(px(12.)).on_mouse_move(c.listener(move|p,_,_,cx|{
   if p.browser.hover.map(|a|a.0)!=Some(i){p.hover_row(Some(i));cx.notify()}
  })).on_mouse_down(MouseButton::Right,c.listener(move|p,_,win,c|{p.action(json!(["rowmenu",i]),win,c);c.stop_propagation()}));
  let selected=sets.selected.contains(key);let multi=self.browser.multi;let mut lead=10.;
  if hot||self.browser.row_menu.is_some_and(|a|a.0==i)||multi&&selected{row=row.bg(alpha(self.tone(),if selected{0.175}else{0.095}))}
  if multi{
   let mut box1=press(3.,center-16.,30.,32.,json!(["mark",id]),c);
   let mut mark=r(6.,8.,16.,16.).rounded(px(5.)).border_1().border_color(alpha(self.sheet_muted(),0.48));
   if selected{mark=mark.bg(rgb(self.tone())).border_color(rgb(self.tone())).child(icon("tick",2.,2.,10.,readable_on(self.tone())))}
   box1=box1.child(mark);row=row.child(box1);lead+=27.;
  }
  let cover_y=center-23.;
  let origin=if kind!=Kind::Album{Some(place(self.frame_rect(),x+lead,y+cover_y,46.))}else{None};
  let act=if multi{json!(["mark",id])}else{self.link_action("song",item,origin)};
  let meta=kind!=Kind::Album;
  if meta{
    row=row.child(press(lead,cover_y,46.,46.,act.clone(),c)
      .child(self.local_image(key,name,0.,0.,46.,if local{6.}else{8.})));
    lead+=58.;
  }else{
    row=row.child(line(lead,center-13.,33.,26.,15.,450.,format!("{:02}",i+1)).text_color(rgb(self.sheet_muted())));lead+=36.;
  }
  let right=w-10.;let extent=if multi{0.}else{self.row_extent(i,sets.orders.contains(key),hot).0};
  let like_x=right-70.-40.*extent;
  let time_x=like_x-60.;
  let end=if local{time_x-48.}else if kind==Kind::Similar{w-108.}else{time_x-6.};
  let avail=(end-lead).max(36.);
  let z=if kind==Kind::Similar{14.}else{16.};
  let title_y=if meta{center-22.}else{center-14.};
  let mut title=press(lead,title_y,avail,if meta{24.}else{28.},act,c)
   .hover(|t|t.underline()).child(line(0.,0.,avail,if meta{24.}else{28.},z,626.,name.to_string()));
  if item["id"]==self.data["current"]&&matches!(kind,Kind::History){title=title.text_color(rgb(self.sheet_accent()))}
  row=row.child(title);
  if meta{
   row=row.child(self.info_line(lead,center+2.,avail,item,origin,c))
  }
  if local {
   let tag=if lossless(item){"无损"}else{s(&item["fmt"])};
   row=row.child(r(time_x-43.,center-10.,37.,20.).rounded(px(5.)).border_1().border_color(alpha(self.sheet_muted(),0.34))
     .child(line(-1.,-1.,37.,20.,11.,455.,tag.to_string()).text_center().text_color(rgb(self.sheet_muted()))));
   if hot||self.browser.row_menu.is_some_and(|t|t.0==i){
    row=row.child(icon_action("dots",like_x,center-16.,32.,16.,self.sheet_muted(),json!(["rowmenu",i]),c))
   }
  }else if kind!=Kind::Similar{
   row=row.child(self.like_button_with(like_x,center-16.,id,sets.is_chosen(key),c))
  }
  if kind!=Kind::Similar{
   row=row.child(line(time_x,center-11.,55.,22.,13.,450.,if num(&item["dur"])>0.{clock(num(&item["dur"]))}else{"—".into()}).text_center().text_color(rgb(self.sheet_muted())).opacity(0.92))
  }
  if !multi{row=row.child(self.add_button_with(id,sets.orders.contains(key),right,center-16.,i,hot,c))}
  if hot&&!multi && !matches!(kind,Kind::Album|Kind::Similar){
    row=row.child(icon_action("play",lead-52.,center-16.,32.,14.,0xffffff,json!(["pick",i]),c).bg(alpha(0x132030,0.70)))
  }
  row
 }
 pub fn row_slice(&self,kind:Kind,x:f32,y:f32,w:f32,h:f32,offset:f32,c:&mut Context<Self>)->Div{
  let stride=kind.stride();
  let mut rows=r(0.,0.,w,stride*self.visible.len()as f32);
  let first=(offset.max(0.)/stride)as usize;
  let last=((h+offset).max(0.)/stride).ceil()as usize;
  let sets=(kind!=Kind::Queue).then(||RowSets::from_player(self));
  for i in first.saturating_sub(1)..(last+1).min(self.visible.len()){
   let yy=i as f32*stride;
   let row=if let Some(ref s)=sets{self.track_row_with(kind,i,x,y+yy-offset,w,yy,s,c)}
     else{self.queued(i,x,y+yy-offset,w,yy,c)};
   rows=rows.child(row);
  }
  rows
 }
 pub fn track_list(&self,kind:Kind,x:f32,y:f32,w:f32,h:f32,c:&mut Context<Self>)->Div{
   let total=self.visible.len()as f32*kind.stride()+8.;
   let offset=self.scroll.clamp(0.,(total-h).max(0.));
   let rows=self.row_slice(kind,x,y,w-1.,h,offset,c);
   self.scroll_view(x,y,w,h,total,rows,c)
 }
}

