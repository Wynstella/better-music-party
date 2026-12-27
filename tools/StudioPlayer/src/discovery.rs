//! The native request window: search, Netease playlists and the indexed disk.
use super::*;
use design::*;
use panels::music_tab;
use rows::Kind;
impl Player{
 pub fn segments(&self,x:f32,y:f32,items:&[(&str,String,f32)],active:&str,c:&mut Context<Self>)->Div{
   let w=items.iter().map(|t|t.2).sum::<f32>()+8.;
   let fg=self.sheet_ink();let accent=self.sheet_accent();
   let mut bar=r(x,y,w,44.).rounded(px(12.)).bg(alpha(fg,0.045)).border_1().border_color(alpha(fg,0.06));
   let mut left=3.;
   for (id,t,width) in items{
    let on=*id==active;
    let mut tab=press(left,3.,*width,36.,json!(["open",id]),c).rounded(px(8.))
     .hover(|el|el.bg(rgba(0x8c9aab24)));
    if on{tab=tab.bg(alpha(if self.dark(){self.tone()}else{0xc4e7df},if self.dark(){0.13}else{0.46})).border_1().border_color(alpha(self.tone(),0.21)).shadow(vec![shadow(0x1f3440,0.04,1.,3.,0.)])}
    let a=if on{-1.}else{0.};
    bar=bar.child(tab.child(line(a,a,*width,36.,13.,if on{670.}else{455.},t.to_owned()).text_color(rgb(if on{accent}else{self.sheet_muted()})).text_center()));left+=width
   }
   bar
 }
 pub fn search_field(&self,x:f32,y:f32,w:f32,h:f32,glass:bool,c:&mut Context<Self>)->Div{
  let d=self.dark();let fill=if d{0x0e1725}else{0xffffff};let icon_space=if glass{44.}else{12.};
  let filled=!self.input.read(c).content.is_empty();let focus=self.browser.entered;
  let mut field=r(x,y,w,h).rounded(px(12.)).bg(alpha(fill,if d{0.27}else if glass{0.20}else{0.33}))
    .border_1().border_color(if focus{rgb(self.sheet_accent()).into()}else{alpha(self.sheet_muted(),0.15)})
    .cursor(CursorStyle::IBeam)
    .on_mouse_down(MouseButton::Left,c.listener(|p,_,w,c|{w.focus(&p.input.read(c).focus_handle(c));c.notify()}));
  if glass{field=field.child(icon("search",14.,(h-17.)*0.5-1.,17.,self.sheet_muted()).opacity(0.75))}
  let mut content=r(icon_space-4.,(h-38.)*0.5-1.,w-icon_space-if filled{34.}else{10.},38.)
    .child(self.input.clone());
  if h<36.{content=content.party_transform(0.92,x*0.08+self.frame_rect()[0]*0.08,(self.frame_rect()[1]+y+h*0.5)*0.08)}
  field=field.child(content);
  if filled&&!self.browser.note_input{field=field.child(icon_action("close",w-29.,(h-26.)*0.5-1.,26.,10.,self.sheet_muted(),json!(["reset_query"]),c))}
  field
 }
 pub fn empty_message(&self,x:f32,y:f32,w:f32,key:&'static str,head:&str,sub:&str)->Div{
   r(x,y,w,100.).child(icon(key,w*0.5-12.,0.,24.,self.tone()))
    .child(line(8.,35.,w-16.,26.,16.,590.,head.to_string()).text_center().text_color(rgb(self.sheet_muted())))
    .child(line(8.,66.,w-16.,22.,14.,410.,sub.to_owned()).text_center().text_color(rgb(self.sheet_muted())))
 }
 pub fn discover(&self,x:f32,y:f32,c:&mut Context<Self>)->Div{
  let [_,_,w,h]=self.frame_rect();let tab=self.tab.as_str();let fw=w-50.;
  let header=self.start_frame(x,y,w,h)
    .child(line(27.,13.,180.,35.,20.,695.,"点歌"))
    .child(self.close_action(w,c))
    .child(self.segments(25.,56.,&[("search","搜索歌曲".into(),76.),("lists","我的歌单".into(),76.),("local","本地音乐库".into(),90.)],
      if music_tab(tab){"lists"}else if tab=="fav"{"local"}else{tab},c))
    .child(if self.data["roomJoined"]==true{self.chip(w-151.,58.,125.,36.,"房间共享曲库",false,json!(["shared_picker"]),c)}else{press(w-129.,58.,105.,36.,json!(["import"]),c).rounded(px(12.)).hover(|d|d.bg(rgba(0x7c93a51c))).child(icon("upload",14.,10.,15.,self.sheet_ink()))
      .child(line(36.,0.,68.,36.,14.,600.,"本地打开"))});
  let mut p=r(0.,0.,w,h);
  let n=self.visible.len();
  match tab{
   "local"|"fav"=>{
     let filtered=tab=="fav"||!self.browser.filter.is_empty();
     let badge=if tab=="fav"{"收藏"}else{"筛选"};
     p=p.child(self.search_field(29.,121.,w-282.,40.,false,c))
       .child(line(w-250.,121.,65.,40.,13.,440.,format!("{n} 首")).text_color(rgb(self.sheet_muted())).text_center())
       .child(self.small_action(w-189.,121.,54.,38.,badge,json!(["menu","filters"]),c).text_color(rgb(if filtered{self.sheet_accent()}else{self.sheet_ink()})))
       .child(self.small_action(w-129.,121.,54.,38.,"排序",json!(["menu","sort"]),c).text_color(rgb(if self.browser.sort.is_empty(){self.sheet_ink()}else{self.sheet_accent()})))
       .child(icon_action("dots",w-67.,120.,38.,16.,self.sheet_ink(),json!(["menu","library"]),c));
     let mut top=172.;
     if self.browser.multi{p=p.child(self.row_controls(25.,top,fw,c));top+=36.}
     if n==0{
      p=p.child(self.empty_message(25.,top+46.,fw,"folder",if tab=="fav"{"还没有收藏的本地歌曲"}else if filtered||!self.query.is_empty(){"没有匹配的歌曲"}else{"本地音乐库"},"可打开音乐文件，或重新扫描 E:\\Music"))
     }else{p=p.child(self.track_list(Kind::Local,25.,top,fw,h-top-19.,c))}
   }
   "search"=>{
     let ready=!self.input.read(c).content.trim().is_empty();
     let busy=self.data["busy"]==true;
     p=p.child(self.search_field(25.,120.,fw-88.,42.,true,c))
       .child(press(w-105.,120.,80.,42.,json!(["search"]),c).rounded(px(12.)).bg(rgb(self.tone())).opacity(if ready{1.}else{0.43})
         .child(line(0.,0.,80.,42.,18.,620.,"搜索").text_color(rgb(if self.dark(){0x16202c}else{0xffffff})).text_center()));
     let caption=if self.query.is_empty(){"网易云音乐 · 搜索歌曲并加入播放列表".into()}else{format!("搜索「{}」",self.query)};
     p=p.child(line(25.,171.,fw-288.,31.,12.,460.,caption).text_color(rgb(self.sheet_muted())));
     if n>0{
      if !self.browser.multi{p=p.child(line(w-220.,171.,127.,31.,12.,450.,format!("{n} 首结果")).text_color(rgb(self.sheet_muted())).text_right())}
      p=p.child(self.row_controls(25.,170.,fw,c)).child(self.track_list(Kind::Songs,25.,204.,fw,h-223.,c));
     }else{
      let title=if busy{"正在搜索…"}else if !self.query.is_empty(){"暂时没有结果"}else{"搜索网易云音乐"};
      p=p.child(self.empty_message(25.,237.,fw,"search",title,"输入歌名或歌手，在结果中直接点歌"));
      if !self.browser.recent_queries.is_empty()&&!busy{
       let mut left=25.;
       for q in &self.browser.recent_queries{
        let wide=(rows::width_of(&self.metrics,q,13.,490.)+31.).min(172.);
        if left+wide>w-25.{break}
        p=p.child(self.chip(left,353.,wide,30.,q.to_owned(),false,json!(["lookup",q]),c));left+=wide+7.;
       }
      }
     }
   }
   _=>{p=p.child(self.playlists(fw,h-140.,c))}
  }
  header.child(self.view_transition(p)).child(self.list_menus(w,h,c))
 }
 pub fn view_transition(&self,body:Div)->Div{
  let d=self.ui.now-self.ui.controls.last_tab;
  if d>0.265||self.data["prefs"]["reduced"]==true||self.fade<0.78{return body}
  let f=bezier(d/0.265,0.18,0.78,0.2,1.);
  body.opacity(0.12+0.88*f).party_transform(1.,10.*(1.-f),3.*(1.-f))
 }
 fn playlist_header(&self,y:f32,w:f32,height:f32,title:&str,cmd:V,on:bool,c:&mut Context<Self>)->Div{
   let mut b=press(0.,y,w,height,cmd,c).border_b_1().border_color(alpha(self.sheet_ink(),0.09))
    .hover(|d|d.bg(rgba(0x65758b18))).child(line(16.,0.,w-63.,height,14.,620.,title.to_owned()))
    .child(icon(if on{"up"}else{"down"},w-31.,height*0.5-6.,12.,self.sheet_muted()));
   if on{b=b.bg(alpha(self.tone(),0.065)).text_color(rgb(self.sheet_accent()))}b
 }
 fn playlists(&self,w:f32,h:f32,c:&mut Context<Self>)->Div{
   let tab=self.tab.as_str();let logged=!s(&self.data["account"]).is_empty();
   let mut y=0f32;let mut list=div().w(px(w)).relative();
   let on=tab=="daily";
   let first=press(0.,0.,w,77.,json!(["group","daily",""]),c).rounded(px(14.)).bg(alpha(self.sheet_muted(),if on{0.095}else{0.051}))
    .border_1().border_color(alpha(self.sheet_muted(),0.113)).hover(|d|d.bg(rgba(0x778da521)))
    .child(icon("calendar",16.,29.,15.,self.sheet_accent()))
    .child(line(42.,13.,w-90.,24.,14.,650.,"今日日推").text_color(rgb(self.sheet_accent())))
    .child(line(42.,39.,w-90.,22.,12.,470.,if logged{"来自你登录的网易云账号"}else{"登录网易云音乐，查看每日推荐和个人歌单"}).text_color(rgb(self.sheet_muted())))
    .child(icon(if on{"up"}else{"down"},w-31.,31.,13.,self.sheet_muted()));
   list=list.child(first);y+=77.;
   if on{(list,y)=self.group_tracks(list,y,w,h,c)}
   let past=matches!(tab,"dates"|"past");
   list=list.child(self.playlist_header(y,w,54.,"历史日推",if past{json!(["fold"])}else{json!(["group","dates",""])},past,c));y+=54.;
   if past{
    if self.browser.dates.is_empty(){
      list=list.child(line(20.,y,w-40.,48.,14.,430.,if self.data["busy"]==true{"正在读取日期…"}else{"暂无可读取的历史日推"}).opacity(0.74));y+=48.
    }
    let length=self.browser.dates.len();let mut xx=10.;
    for (i,id) in self.browser.dates.iter().enumerate(){
      let Some(d)=s(id).strip_prefix('d')else{continue};
      if xx+112.>w{xx=10.;y+=35.}
      list=list.child(self.chip(xx,y+4.,106.,28.,d.to_owned(),self.browser.playlist==d,json!(["group","past",d,d]),c));xx+=114.;
      if i+1==length{y+=38.}
    }
    if tab=="past"{(list,y)=self.group_tracks(list,y,w,h,c)}
   }
   y+=20.;
   if !logged{
    list=list.child(self.chip(15.,y+10.,126.,35.,"登录网易云",true,json!(["open","login"]),c));y+=64.;
   }else if self.browser.account_lists.is_empty(){
    list=list.child(line(16.,y,w-130.,40.,14.,490.,if self.data["busy"]==true{"正在加载歌单…"}else{"暂时没有歌单"}))
     .child(self.small_action(w-95.,y,82.,38.,"刷新",json!(["reload"]),c));y+=40.;
   }
   for id in &self.browser.account_lists{
    let Some(item)=self.map.get(s(id))else{continue};let Some(raw)=s(id).strip_prefix('p')else{continue};
    let active=tab=="playlist"&&raw==self.browser.playlist;
    if y+39.>self.scroll-25.&&y<self.scroll+h+42.{
     list=list.child(self.playlist_header(y,w,38.,s(&item["name"]),json!(["group","playlist",raw,item["name"]]),active,c));
    }
    y+=38.;if active{(list,y)=self.group_tracks(list,y,w,h,c)}
   }
   if logged{
    y+=15.;
    for (key,title) in [("week","本周听歌排行"),("alltime","历史听歌排行"),("cloudrecent","最近播放")]{
     list=list.child(self.playlist_header(y,w,40.,title,json!(["group",key,"",title]),key==tab,c));y+=40.;
     if key==tab{(list,y)=self.group_tracks(list,y,w,h,c)}
    }
   }
   self.scroll_view(25.,120.,w,h,y+15.,list.h(px(y+15.)),c)
 }
 fn group_tracks(&self,mut list:Div,top:f32,w:f32,h:f32,c:&mut Context<Self>)->(Div,f32){
   let count=self.visible.len();let dur=self.data["busy"]==true;
   let summary=if count==0&&dur{"正在读取…".into()}else if count==0{"暂时没有歌曲".into()}else if self.tab=="daily"{format!("{} · {count} 首推荐",s(&self.data["day"]))}else{format!("{count} 首歌曲")};
   let y=top+72.;let rows_h=count as f32*60.;
   let marks=r(0.,top,w,rows_h+78.).rounded_b(px(14.)).border_1().border_color(alpha(self.sheet_muted(),0.08))
    .bg(alpha(self.sheet_muted(),0.036)).child(line(16.,0.,w-154.,38.,12.,440.,summary).text_color(rgb(self.sheet_muted())))
    .child(press(w-82.,2.,72.,31.,json!(["reload"]),c).rounded(px(10.)).hover(|d|d.bg(rgba(0x85919e25)))
     .child(icon("refresh",12.,11.,11.,self.sheet_ink())).child(line(32.,0.,36.,32.,12.,560.,"刷新")))
    .child(self.row_controls(24.,40.,w-48.,c));
   list=list.child(marks);
   let slice=self.row_slice(Kind::Songs,49.,120.,w-48.,h,self.scroll-y,c);
   list=list.child(slice.left(px(24.)).top(px(y)));
   (list,y+rows_h+8.)
 }
}


pub type MenuEntry=(String,V,bool);
impl Player{
 pub fn sheet_menu(&self,w:f32,h:f32,x:f32,y:f32,items:Vec<MenuEntry>,c:&mut Context<Self>)->Div{
  let z=186.;let total=items.len()as f32*36.+12.;
  let left=x.clamp(8.,w-z-7.);let top=y.clamp(8.,(h-total-8.).max(8.));
  let mut popup=r(left,top,z,total).occlude().rounded(px(16.))
   .bg(self.frosting(if self.dark(){0x1b2431}else{0xfafcff},0.84,19.,0.23,1.1))
   .border_1().border_color(alpha(0xffffff,0.28)).shadow(vec![shadow(0x0c1925,0.22,8.,26.,-4.)]);
  for (i,(title,act,on)) in items.into_iter().enumerate(){
   let mut entry=press(5.,5.+i as f32*36.,z-12.,35.,act,c)
    .rounded(px(10.)).hover(|b|b.bg(rgba(0x83a3b532)))
    .child(line(10.,0.,z-48.,35.,14.,if on{630.}else{460.},title));
   if on{entry=entry.bg(alpha(self.tone(),0.09)).text_color(rgb(self.sheet_accent())).child(icon("tick",z-43.,11.,13.,self.sheet_accent()))}
   popup=popup.child(entry);
  }
  r(0.,0.,w,h).occlude().on_mouse_down(MouseButton::Left,c.listener(|p,_,w,c|{p.action(json!(["hide_menu"]),w,c);c.stop_propagation()}))
   .on_scroll_wheel(c.listener(|_,_,_,c|c.stop_propagation())).child(popup)
 }
 pub fn list_menus(&self,w:f32,h:f32,c:&mut Context<Self>)->Div{
  let menu=self.ui.controls.menu.as_str();let mut x=w-218.;let mut y=162.;let mut items=vec![];
  if let Some((i,l,t))=self.browser.row_menu&&let Some(id)=self.visible.get(i){
   x=l-175.;y=t+3.;
   let Some(item)=self.map.get(s(id))else{return div()};
   if self.tab=="queue"{items.extend([
    ("下一首播放".into(),json!(["move_next",i]),false),
    ("从列表移除".into(),json!(["remove_at",i]),false)])}
   else{items.extend([
    ("立即播放".into(),json!(["pick",i]),false),
    ("下一首播放".into(),json!(["next_in_line",id]),false)])}
   items.extend([
    (if self.chosen(id){"取消红心"}else{"红心收藏"}.into(),json!(["heart",id]),self.chosen(id)),
    ("曲目档案".into(),self.link_action("song",item,None),false),
    ("查看歌手".into(),self.link_action("artist",item,None),false),
    ("查看专辑".into(),self.link_action("album",item,None),false),
    ("复制歌曲信息".into(),json!(["copy_name",id]),false)]);
  }else{
   match menu{
    "filters"=>{
     x=w-290.;
     for (id,title) in [("","全部音乐"),("like","本地红心"),("lossless","无损音质"),("lossy","其他格式"),("empty","缺少专辑"),("missing","没有同名 LRC"),("ordered","今天点过")]{
      let cmd=if self.tab=="fav"{json!(["local_filter",id])}else{json!(["filter",id])};
      items.push((title.into(),cmd,self.browser.filter==id&&self.tab=="local"))
     }
    }
    "sort"=>{
     x=w-252.;
     for (id,title) in [("name","歌曲名称"),("artist","歌手"),("album","专辑"),("mtime","最近修改"),("dur","歌曲时长")]{
      let on=self.browser.sort==id||self.browser.sort.is_empty()&&id=="name";
      let rev=self.browser.desc^matches!(id,"mtime"|"dur");
      items.push((format!("{title}{}",if !on{""}else if rev{"    ↓"}else{"    ↑"}),json!(["sort",id]),on))
     }
    }
    "library"=>{
     items.extend([
      ("多选歌曲".into(),json!(["multi"]),self.browser.multi),
      ("全部点歌".into(),json!(["mark_and_add"]),false),
      ("随机播放".into(),json!(["shuffle",self.visible]),false),
      ("打开音乐文件".into(),json!(["import"]),false),
      ("重新扫描".into(),json!(["scan"]),false),
      ("曲库设置".into(),json!(["open","storage"]),false)
     ])
    }
    "queue_menu"=>{
     y=97.;
     items.extend([("切换播放模式".into(),json!(["mode"]),false),("移除全部待播".into(),json!(["clear_next"]),false),("清空播放列表…".into(),json!(["menu","confirm_clear"]),false)]);
    }
    "confirm_clear"=>{
     y=97.;items.extend([("取消".into(),json!(["hide_menu"]),false),("清空并停止播放".into(),json!(["clear"]),false)])
    }
    _=>return div()
   }
  }
  self.sheet_menu(w,h,x,y,items,c)
 }
}

