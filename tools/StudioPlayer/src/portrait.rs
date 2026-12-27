//! Music archive, Netease permissions, listening diary and native report controls.
use super::*;
use design::*;
use std::collections::HashSet;
pub const TABS:[(&str,&str);4]=[("book","音乐概览"),("report","听歌报告"),("cloudbook","网易云"),("portrait","音乐画像")];
pub const PERIODS:[(&str,&str);4]=[("week","近七天"),("month","本月"),("year","今年"),("all","全部")];
pub const LABELS:[&str;6]=["周榜","历史榜","最近播放","最近专辑","红心","歌单"];
pub const SKINS:[&str;3]=["封面取色","暮色唱片","松石画报"];
#[derive(Default)]
pub struct Deck{pub wide:Option<Pic>,pub art:Option<Pic>,pub sticker:Option<Pic>,pub stripe:Option<Pic>,pub color:u32}
impl Deck{
 fn from(value:&V)->Self{
   Self{wide:embedded_image(&value["wide"],ImageFormat::Jpeg),art:embedded_image(&value["art"],ImageFormat::Jpeg),sticker:embedded_image(&value["rotated"],ImageFormat::Png),stripe:embedded_image(&value["stripe"],ImageFormat::Jpeg),color:num(&value["tint"])as u32}
 }
}
#[derive(Default)]
pub struct Archive{
 pub local:Deck,pub online:Deck,pub cover_id:String,pub deck_clock:u64,
 pub account_pic:Option<Pic>,pub banner:Option<Pic>,
 pub photos:HashMap<String,Pic>,pub photo_pending:HashSet<String>,pub skin:usize,pub list:usize,
 pub period:String,pub day:String,pub limit:usize,pub imported:Vec<V>,pub import_serial:u64,
 pub show_import:bool,pub jump:String,pub seen:Option<Instant>,pub pending:bool,pub hovered:String,
 pub glass:Option<Pic>,pub score_key:String,pub was_empty:bool,
}
impl Archive{
 pub fn receive(&mut self,change:&mut V){
  if let Some(v)=change.as_object_mut().unwrap().remove("localDeck"){
    if v[0].as_u64()==Some(self.deck_clock){self.local=Deck::from(&v[1]);}
  }
  if let Some(v)=change.as_object_mut().unwrap().remove("temporaryList"){
    if v[0].as_u64()==Some(self.import_serial){
     self.imported=arr(&v[1]).to_vec();self.limit=20;self.list=2;self.show_import=true;
    }
  }
  if let Some(v)=change.as_object_mut().unwrap().remove("viewProfileItem"){self.jump=s(&v).to_string()}
  if let Some(v)=change.as_object_mut().unwrap().remove("profilePhoto"){
   if let Some(pic)=embedded_image(&v[1],ImageFormat::Jpeg){self.photos.insert(s(&v[0]).to_owned(),pic);}
  }
  if let Some(v)=change.get_mut("portrait"){
    let map=v.as_object_mut().unwrap();
    self.account_pic=map.remove("picture").and_then(|t|embedded_image(&t,ImageFormat::Jpeg));
    self.banner=map.remove("header").and_then(|t|embedded_image(&t,ImageFormat::Jpeg));
    self.online=Deck::from(&map.remove("deck").unwrap_or_default());
    self.photos.clear();self.photo_pending.clear();
    self.seen=if map.is_empty(){None}else{Some(Instant::now())};
    if !map.contains_key("sections"){self.list=0}
    else if let Some(section)=map.get("sections")&&!section[LABELS[self.list]].is_array(){
      self.list=LABELS.iter().position(|key|section[*key].is_array()).unwrap_or(0)
    }
  }
  if let Some(v)=change["portraitBusy"].as_bool(){self.pending=v;}
 }
 pub fn dismiss(&mut self){
  self.imported.clear();self.import_serial+=1;self.show_import=false;self.day.clear();self.jump.clear()
 }
}
pub fn duration(n:f32)->String{
 let n=n.max(0.)as u64;
 if n>=3600{format!("{} 小时 {} 分",n/3600,n/60%60)}else if n>=60{format!("{} 分",n/60)}else{format!("{n} 秒")}
}
fn cover(img:Pic,x:f32,y:f32,w:f32,h:f32,r:f32)->Img{
 gpui::img(img).object_fit(ObjectFit::Cover).absolute().left(px(x)).top(px(y)).w(px(w)).h(px(h)).rounded(px(r))
}
impl Player{
 pub fn book_open(&mut self,tab:&str){
  if self.book_state.period.is_empty(){self.book_state.period="month".into();self.book_state.limit=20;}
  self.book_state.day.clear();
  self.send(json!(["report",self.book_state.period]));
  if self.can_cloud()&&matches!(tab,"portrait"|"cloudbook"|"book")&&!self.book_state.pending&&!self.book_state.seen.is_some_and(|x|x.elapsed().as_secs()<600)
     &&(tab!="portrait"||self.data["permissions"]["portrait"]!=false){
     self.send(json!(["portrait",false]))
  }
 }
 pub fn can_cloud(&self)->bool{
   let p=&self.data["permissions"];!s(&self.data["account"]).is_empty()&&p["offline"]!=true&&["basic","charts","recent","collection"].iter().any(|k|p[*k]==true)
 }
 pub fn archive_tick(&mut self,w:&mut Window,c:&mut Context<Self>){
  if !self.shown||!controls::is_archive(&self.tab){return}
  if !self.book_state.jump.is_empty(){
   let key=std::mem::take(&mut self.book_state.jump);
   if let Some(raw)=key.strip_prefix('p'){
     let title=self.map.get(&key).map(|x|s(&x["name"]).to_owned()).unwrap_or_default();
     self.action(json!(["group","playlist",raw,title]),w,c)
   }else{
     let kind=if key.starts_with('a'){"album"}else{"song"};
     self.subpage(kind,&key,w,c)
   }
   return
  }
  let ranked=arr(&self.data["report"]["top"]);
  let key=ranked.first().map(|t|s(&t[3])).unwrap_or("");
  if key!=self.book_state.cover_id{
    self.book_state.cover_id=key.into();
    let list:Vec<_>=ranked.iter().take(18).map(|t|t[3].clone()).collect();
    self.book_state.deck_clock+=1;
    if list.is_empty(){self.book_state.local=Deck::default()}else{self.send(json!(["local_deck",list,self.book_state.deck_clock]))}
  }
  let mut ids=vec![];
  for k in ["top","recent","dayTracks"]{
    let rows=if k=="dayTracks"{arr(&self.data[k])}else{arr(&self.data["report"][k])};
    for t in rows.iter().take(if k=="dayTracks"{80}else{8}){
     let id=s(&t[3]);
     if self.map.contains_key(id)&&!self.browser.tiles.contains_key(id)&&!self.browser.art_error.contains(id)&&ids.len()<16&&self.browser.pending.insert(id.to_string()){ids.push(id.to_owned())}
    }
  }
  if !ids.is_empty(){self.send(json!(["tiles",ids]))}
  if matches!(self.tab.as_str(),"cloudbook"|"portrait")&&self.can_cloud(){
    let bundle=&self.data["portrait"]["sections"];
    let mut selected=vec![];
    if self.tab=="portrait"{
      let mut seen=std::collections::HashSet::new();
      for label in ["周榜","历史榜","最近播放","红心"]{
        if label=="最近播放"&&!self.book_state.imported.is_empty(){continue}
        for row in arr(&bundle[label]){
          if seen.insert(s(&row[2])){selected.push(row)}
          if selected.len()==8{break}
        }
        if selected.len()==8{break}
      }
    }else{selected.extend(arr(&bundle[LABELS[self.book_state.list]]).iter())}
    let mut ids=vec![];
    for row in selected.iter().take(self.book_state.limit){
     let key=s(&row[2]);if ids.len()>=12{break}
     if row[4]==true&&!key.is_empty()&&self.book_state.photo_pending.insert(key.to_string()){ids.push(key.to_owned())}
    }
    if !ids.is_empty(){self.send(json!(["profile_photos",ids]))}
  }
 }
 pub fn archive_action(&mut self,op:&str,a:&V,w:&mut Window,c:&mut Context<Self>)->bool{
  match op{
   "archive_tab"=>{self.open(s(&a[1]),w,c)}
   "period"=>{
    self.top();self.book_state.period=s(&a[1]).to_owned();self.book_state.day.clear();
    self.send(json!(["report",a[1]]));self.ui.controls.last_tab=self.ui.now;
   }
   "skin"=>{self.book_state.skin=(num(&a[1])as usize).min(2)}
   "day"=>{
    if self.book_state.day==s(&a[1]){self.book_state.day.clear()}
    else{self.book_state.day=s(&a[1]).to_owned();self.send(json!(["day_tracks",a[1]]))}
   }
   "cloud_section"=>{self.book_state.list=(num(&a[1])as usize).min(5);self.book_state.limit=20;self.top()}
   "load_rows"=>{self.book_state.limit+=20;}
   "more_archive"=>self.book_state.show_import=!self.book_state.show_import,
   "clear_import"=>{self.book_state.imported.clear();self.book_state.limit=20}
   "import_archive"=>{
     let picker=c.prompt_for_paths(PathPromptOptions{files:true,directories:false,multiple:false,prompt:Some("导入 JSON 歌曲清单".into())});
     self.book_state.import_serial+=1;let n=self.book_state.import_serial;
     c.spawn(async move |p,app|{if let Ok(Ok(Some(paths)))=picker.await&&let Some(file)=paths.first(){
      let _=p.update(app,|p,_|if p.book_state.import_serial==n{p.send(json!(["import_report",file,n]))});
     }}).detach();
   }
   "save_report"=>{
     let period=PERIODS.iter().find(|(key,_)|*key==self.book_state.period).map(|x|x.1.to_owned()).unwrap_or_else(||self.book_state.period.clone());
     let dir=std::env::var_os("USERPROFILE").map(std::path::PathBuf::from).unwrap_or_default().join("Pictures");
     let dest=c.prompt_for_new_path(&dir,Some(&format!("音趴·{period}听歌报告.png")));
     let who=self.book_name();let k=self.book_state.period.clone();let fg=self.book_color();
     c.spawn(async move |p,app|{if let Ok(Ok(Some(file)))=dest.await{
       let _=p.update(app,|v,_|v.send(json!(["save_report",k,file,fg,who,period])));
     }}).detach();
   }
   "cloud_fetch"=>{if self.can_cloud()&&!self.book_state.pending{self.send(json!(["portrait",true]))}}
   "library_group"=>{let k=s(&a[1]);let i=s(&a[2]);self.drill(k,i,None,w,c)}
   _=>return false
  }
  true
 }
 fn book_name(&self)->String{
  for v in [&self.data["portrait"]["basic"]["name"],&self.data["account"]]{if !s(v).is_empty(){return s(v).to_string()}}
  "本地听众".into()
 }
 pub fn active_deck(&self)->&Deck{
    if self.book_state.local.art.is_some(){&self.book_state.local}else{&self.book_state.online}
 }
 pub fn book_color(&self)->u32{
  let tint=self.active_deck().color;
  match self.book_state.skin{1=>0x6f526e,2=>0x23685f,_=>if tint>0{tint}else{0x476882}}
 }
 pub fn book_ink(&self)->u32{if self.dark(){0xecf3fa}else{0x192e3f}}
 pub fn book_sheet(&self)->Hsla{alpha(0xffffff,if self.dark(){0.053}else{0.526})}
 pub fn book_rule(&self)->Hsla{alpha(if self.dark(){0xffffff}else{0x23405b},if self.dark(){0.14}else{0.11})}
 pub fn book_chip(&self,x:f32,y:f32,w:f32,label:&str,active:bool,cmd:V,c:&mut Context<Self>)->Div{
   let tone=self.book_color();let mut b=press(x,y,w,37.,cmd,c).rounded_full();
   if active{b=b.bg(rgb(tone)).text_color(white()).hover(|b|b.opacity(0.9))}
   else{let col=self.book_rule();b=b.hover(move|b|b.bg(col))}
   b.child(line(0.,0.,w,37.,14.,602.,label.to_owned()).text_center())
 }
 pub fn book_card(&self,x:f32,y:f32,w:f32,h:f32,title:&str)->Div{
   let mut card=r(x,y,w,h).rounded(px(19.)).bg(self.book_sheet()).border_1().border_color(self.book_rule());
   if !title.is_empty(){
    let mut heading=line(25.,21.,w-50.,27.,18.,690.,title.to_owned());
    if self.book_state.skin==2{heading=heading.font(font("Noto Serif SC")).font_weight(FontWeight::BOLD)}
    card=card.child(heading);
   }
   card
 }
 pub fn caption(&self,x:f32,y:f32,w:f32,txt:impl Into<SharedString>)->Div{line(x,y,w,23.,13.,430.,txt).opacity(0.79)}
}


impl Player{
 fn report_header(&self,width:f32,c:&mut Context<Self>)->(Div,f32){
   let d=&self.data;let rec=&d["report"];let tab=self.tab.as_str();
   let profile=&d["portrait"]["basic"];let cloud=tab=="cloudbook";let book=tab=="book";let deck=self.active_deck();
   let dur=num(&rec["total"]);
   let h=if book{205.}else if deck.art.is_some(){197.}else{191.};
   let accent=self.book_color();
   let label=TABS.iter().find(|t|t.0==tab).map(|t|t.1).unwrap_or("");
   let mut hero=r(0.,24.,width,h).rounded(px(23.)).overflow_hidden().bg(rgb(accent)).text_color(white());
   let bg=if book{self.book_state.banner.as_ref().or(deck.wide.as_ref())}else{deck.wide.as_ref().or(self.book_state.banner.as_ref())};
   if let Some(art)=bg{
    hero=hero.child(cover(art.clone(),0.,0.,width,h,23.).object_fit(ObjectFit::Fill))
      .child(r(0.,0.,width,h).rounded(px(23.)).bg(linear_gradient(105.,linear_color_stop(alpha(accent,1.),0.12),linear_color_stop(alpha(accent,0.443),1.))))
   }
   hero=hero.child(r(0.,0.,width,h).rounded(px(23.)).bg(linear_gradient(95.,linear_color_stop(alpha(0x071324,0.33),0.),linear_color_stop(alpha(0x071324,0.),0.92))));
   let profile_pic=self.book_state.account_pic.as_ref().or(self.browser.avatar.as_ref());
   let shift=if !book&&deck.art.is_some(){4.}else{0.};
   let kicker=line(42.,26.+shift,width-308.,24.,13.,520.,format!("BETTER MUSIC PARTY    /    {label}")).party_tracking(2.12);
   hero=hero.child(kicker);
   let mut left=42.;
   if let Some(pic)=profile_pic{
    hero=hero.child(cover(pic.clone(),left,59.+shift,52.,52.,26.));left+=64.;
   }else{
    let initial=self.book_name().chars().take(1).collect::<String>();
    hero=hero.child(r(left,59.+shift,52.,52.).rounded_full().bg(alpha(0xffffff,0.18)).child(line(0.,0.,52.,52.,23.,660.,initial).text_center()));
    left+=64.;
   }
   let mut name=line(left,59.+shift,width-left-256.,52.,32.,710.,self.book_name());
   if self.book_state.skin==2{name=name.font(font("Noto Serif SC")).font_weight(FontWeight::BOLD)}
   hero=hero.child(name);
   if book{
    let bio=s(&profile["bio"]);let mut caption=format!("累计 {}",duration(num(&d["lifetime"])));
    for (key,before,after) in [("level","Lv.",""),("days","注册 "," 天"),("count","网易云听过 "," 首")]{
     if let Some(v)=profile[key].as_i64(){caption.push_str(&format!("　{before}{v}{after}"))}
    }
    if num(&d["portrait"]["hearts"])>0.{caption.push_str(&format!("　红心 {} 首",num(&d["portrait"]["hearts"])as i64))}
    hero=hero.child(line(42.,123.,width-300.,22.,13.,420.,if bio.is_empty(){"在这里，听见自己。"}else{bio}.to_owned()).opacity(0.86))
      .child(line(42.,158.,width-300.,22.,13.,430.,caption).opacity(0.89));
   }else{
    let big=if cloud{"网易云音乐".into()}else if dur<=0.{"等待收听".into()}else{format!("{}{}",if self.book_state.period=="all"{"累计 "}else{""},duration(dur))};
    let wide=(rows::width_of(&self.metrics,&big,30.,710.)+6.).min(width-296.);
    hero=hero.child(line(42.,119.+shift,wide,45.,30.,710.,big).party_tracking(-0.45));
    if !cloud&&dur>0.{
     hero=hero.child(line(54.+wide,132.+shift,width-wide-272.,28.,16.,470.,format!("明细 {} 首 · {} 天",num(&rec["unique"])as i32,num(&rec["days"])as i32)))
    }
   }
   if let Some(art)=&deck.art{
    let xx=width-42.-(width-84.)*0.04-145.;let yy=(h-145.)*0.5;
    if self.book_state.skin==1{
     hero=hero.child(r(xx-27.,yy-27.,199.,199.).rounded_full().bg(Background::party_vinyl(rgb(accent).into(),0.,self.ui.dpi)))
       .child(cover(art.clone(),xx,yy,145.,145.,73.));
    }else if let Some(card)=&deck.sticker{
     hero=hero.child(img(card.clone()).absolute().left(px(xx-31.5)).top(px(yy-31.5)).w(px(208.)).h(px(218.)).object_fit(ObjectFit::Fill));
    }else{
     hero=hero.child(cover(art.clone(),xx,yy,145.,145.,13.));
    }
   }
   let _=c;
   (hero,24.+h)
 }
 fn period_bar(&self,y:f32,width:f32,c:&mut Context<Self>)->Div{
   let mut bar=r(0.,y,width,51.).rounded(px(20.)).bg(self.book_sheet());
   let mut left=10.;
   for (k,t) in PERIODS{
      let w=if k=="week"{72.}else{58.};
      bar=bar.child(self.book_chip(left,7.,w,t,self.book_state.period==k,json!(["period",k]),c));left+=w+5.;
   }
   if self.tab=="report"{
    let active=num(&self.data["report"]["total"])>0.;
    bar=bar.child(self.book_chip(width-116.,7.,106.,"保存长图 ↓",false,if active{json!(["save_report"])}else{json!(["hide_menu"])},c).opacity(if active{1.}else{0.49}))
   }
   bar
 }
 fn cloud_bar(&self,y:f32,width:f32,c:&mut Context<Self>)->(Div,f32){
   let p=&self.data["portrait"];let busy=self.book_state.pending;
   let mut btn=self.book_chip(10.,7.,128.,if busy{"正在读取…"}else{"刷新已授权栏目"},true,json!(["cloud_fetch"]),c);
   if busy{btn=btn.opacity(0.78)}
   let mut row=r(0.,y,width,51.).rounded(px(20.)).bg(self.book_sheet()).child(btn);
   let mut left=148.;let mut cy=7.;
   for lab in LABELS{
    let failed=arr(&p["errors"]).iter().any(|t|t==lab);
    let n=num(&p["groups"][lab])as u32;
    if p["groups"][lab].is_null()&&!failed{continue}
    let v=if failed{format!("{lab} · 暂不可用")}else if lab=="红心"&&num(&p["hearts"])>n as f32{format!("红心 · {} 首，展示 {n}",num(&p["hearts"])as u64)}
      else{format!("{lab} · {n} {}",match lab{"最近专辑"=>"张","歌单"=>"份",_=>"首"})};
    let m=rows::width_of(&self.metrics,&v,13.,440.)+6.;
    if left+m>width-10.{left=148.;cy+=24.;}
    row=row.child(line(left,cy,m,37.,13.,440.,v).text_color(rgb(if failed{if self.dark(){0xff9697}else{0x9f423e}}else{self.book_ink()})));
    left+=m+11.;
   }
   (row.h(px(cy+44.)),cy+44.)
 }
 pub fn book(&self,x:f32,y:f32,win:&Window,c:&mut Context<Self>)->Div{
   let [_,_,w,h]=self.frame_rect();let inner=w-66.;let vh=h-68.;
   let mut frame=self.frame_base(x,y,w,h,28.).text_color(rgb(self.book_ink()));
   let mut nav=r(0.,0.,w-2.,66.).border_b_1().border_color(self.book_rule());
   let mut left=24.;
   for (tab,name) in TABS{
    let width=if tab=="cloudbook"{72.}else{86.};
    nav=nav.child(self.book_chip(left,14.,width,name,self.tab==tab,json!(["archive_tab",tab]),c));left+=width+5.;
   }
   nav=nav.child(press(w-156.,15.,100.,36.,json!(["menu","themebook"]),c).rounded_full().hover(|t|t.bg(rgba(0x71859225)))
     .child(line(7.,0.,75.,36.,13.,450.,SKINS[self.book_state.skin]).text_right())
     .child(icon("down",83.,13.,11.,self.book_ink())))
    .child(icon_action("close",w-49.,14.,34.,13.,self.book_ink(),json!(["close"]),c));
   let (header,mut y)=self.report_header(inner,c);
   let mut page=r(32.,0.,inner,100.).child(header);
   if matches!(self.tab.as_str(),"report"|"portrait"){page=page.child(self.period_bar(y+17.,inner,c));y+=68.;}
   if self.can_cloud()&&matches!(self.tab.as_str(),"cloudbook"|"portrait")&&(self.tab!="portrait"||self.data["permissions"]["portrait"]!=false){
     let (bar,h)=self.cloud_bar(y+17.,inner,c);page=page.child(bar);y+=17.+h;
   }
   (page,y)=match self.tab.as_str(){
    "book"=>self.overview_page(page,y+16.,inner,c),
    "report"=>self.listening_page(page,y+16.,inner,c),
    "cloudbook"=>self.cloud_page(page,y+16.,inner,win,c),
    _=>self.taste_page(page,y+16.,inner,win,c)
   };
   let since=s(&self.data["report"]["first"]);
   let foot=if since.is_empty(){"在这台电脑上独立统计 · 北京时间".to_string()}else{format!("在这台电脑上独立统计 · 北京时间 · 最早记录 {since}")};
   page=page.child(self.caption(0.,y+12.,inner,foot)).h(px(y+76.));
   let content=r(0.,0.,w-2.,y+76.).child(page);
   frame=frame.child(nav).child(self.view_transition(self.scroll_view(0.,66.,w-2.,vh,y+76.,content,c)));
   if self.ui.controls.menu=="themebook"{
     let items=SKINS.iter().enumerate().map(|(i,t)|(t.to_string(),json!(["skin",i]),self.book_state.skin==i)).collect();
     frame=frame.child(self.sheet_menu(w,h,w-240.,54.,items,c))
   }
   frame
 }
}

