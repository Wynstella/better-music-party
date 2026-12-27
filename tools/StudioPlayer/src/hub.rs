use super::*;
use crate::design::*;
use std::collections::HashSet;

pub struct Hub{
 pub page:String,pub changed:f32,pub dirty:bool,pub rows:Vec<String>,pub keep:HashSet<String>,
 banner:Pic, key:String, covers:Vec<String>, artists:Vec<String>,trail:Vec<(String,String,f32,String)>,filter:String,
}
impl Hub{
 pub fn new(test:bool)->Self{Self{page:if test{"".into()}else{"home".into()},changed:-1.,dirty:true,rows:vec![],keep:HashSet::new(),banner:Arc::new(Image::from_bytes(ImageFormat::Png,include_bytes!("dusk.png").to_vec())),key:String::new(),covers:vec![],artists:vec![],trail:vec![],filter:String::new()}}
}
fn heading(x:f32,y:f32,w:f32,z:f32,t:&str)->Div{
 let mut f=font("Noto Serif SC");f.weight=FontWeight::BOLD;
 line(x,y,w,z*1.55,z,700.,t.to_string()).font(f)
}
fn album(v:&V)->&str{if s(&v["album"]).is_empty(){s(&v["name"])}else{s(&v["album"])}}
impl Player{
 pub fn navigate(&mut self,a:&V,w:&mut Window,c:&mut Context<Self>){
 let mut page=s(&a[1]).to_string();let mut key=s(&a[2]).to_owned();let mut offset=0.;let mut search=String::new();
 if page=="back"{
 if let Some(old)=self.hub.trail.pop(){(page,key,offset,search)=old}else{page="home".into()}
 }else if page!=self.hub.page||key!=self.hub.key{
 if self.hub.trail.len()>18{self.hub.trail.remove(0);}
 self.hub.trail.push((self.hub.page.clone(),self.hub.key.clone(),self.scroll,self.hub.filter.clone()));
 }
 if page=="now"{page.clear()}
 if page=="home"&&self.hub.page.is_empty(){self.hub.trail.clear()}
 if self.room_qr.take().is_some(){self.send(json!(["room","cancel"]))}
 if self.shown{self.send(json!(["cancel_detail"]));self.send(json!(["cancel_page"]));}
 self.shown=false;self.ui.motion=Default::default();self.fade=0.;self.browser.nav.clear();self.browser.flip=None;
 self.top();self.scroll=offset;self.browser.section.clear();self.query.clear();
 self.tab=if page=="room"{"party"}else{"local"}.into();
 self.hub.page=page;self.hub.key=key;self.hub.filter=search.clone();self.hub.dirty=true;self.hub.changed=self.ui.now;
 self.replace_input(&search,c);w.focus(&self.focus);c.notify()
 }
 fn panel(&self,x:f32,y:f32,w:f32,h:f32)->Div{
 r(x,y,w,h).rounded(px(17.)).overflow_hidden().bg(if self.dark(){rgba(0x171b335e)}else{rgba(0xffffff59)})
 .border_1().border_color(alpha(0xffffff,if self.dark(){0.14}else{0.52})).shadow(vec![shadow(0x353463,0.045,4.,16.,0.)])
 }
 fn artbox(&self,id:&str,x:f32,y:f32,n:f32,round:f32)->Div{
 let mut b=r(x,y,n,n).rounded(px(round)).overflow_hidden().bg(alpha(0x8084b0,0.19)).shadow(vec![shadow(0x151432,0.12,3.,8.,0.)]);
 if let Some(pic)=self.tile(&format!("large:{id}")).or_else(||self.tile(id)){b=b.child(img(pic).size_full().rounded(px(round)).object_fit(ObjectFit::Cover))}
 else{b=b.child(line(0.,0.,n,n,(n*0.33).min(34.),550.,"♫").text_center().opacity(0.6))} b
 }
 fn hub_sync(&mut self,w:f32,h:f32,c:&mut Context<Self>){
 let hub=&mut self.hub;
 if !self.shown&&matches!(hub.page.as_str(),"library"|"artists"|"songs"|"fav"){
 let query=self.input.read(c).content.trim().to_string();
 if hub.filter!=query{hub.filter=query;hub.dirty=true;self.scroll=0.;self.ui.controls.scrolling=0.;}
 }
 if hub.dirty{
 let d=&self.data;
 let mut seen=HashSet::new();let mut names=HashSet::new();let mut albums=HashSet::new();let mut artists=HashSet::new();
 let selected=&self.map.get(&hub.key).unwrap_or(&V::Null);
 let filter=hub.filter.to_lowercase();
 hub.covers.clear();hub.artists.clear();hub.rows.clear();
 let fields:&[&str]=match hub.page.as_str(){"home"=>&["history","queue","library"],"fav"=>&["favorites","liked"],"recent"=>&["history"],_=>&["library"]};
 for field in fields{for key in arr(&d[*field]).iter().map(s){
 let Some(v)=self.map.get(key)else{continue};
 if !seen.insert(key)||!key.starts_with(['l','w']){continue}
 if !filter.is_empty()&&!["name","artist","album","keywords"].iter().any(|f|s(&v[*f]).to_lowercase().contains(&filter)){continue}
 if hub.page=="album"&&(album(v)!=album(selected)||(!s(&selected["albumartist"]).is_empty()&&v["albumartist"]!=selected["albumartist"])){continue}
 if hub.page=="artist"&&v["artist"]!=selected["artist"]{continue}
 if hub.page=="home"&&!names.insert(s(&v["name"])){continue}
 hub.rows.push(key.into());
 if albums.insert((album(v),s(&v["albumartist"]))){hub.covers.push(key.into());}
 if artists.insert(s(&v["artist"])){hub.artists.push(key.into());}
 
 }}
 if hub.page=="album"{hub.rows.sort_by_key(|id|{let v=&self.map[id];(num(&v["disc"])as u32,num(&v["track"])as u32)})}
 hub.dirty=false;
 }
 if self.shown{return}
 let geo=echo_grid::geometry(w*0.56,w,false);
 let cols=geo.columns;
 let stride=geo.card_width+geo.row_gap+46.;
 let skip=(self.scroll/stride)as usize*cols;
 let take=((h/stride).ceil()as usize+2)*cols;
 let mut keys=vec![];
 let upcoming:Vec<String>=if self.data["roomJoined"]==true{arr(&self.data["roomQueue"]).iter().map(|x|s(&x["cloud"]).to_owned()).filter(|id|self.map.contains_key(id)).take(10).collect()}else{arr(&self.data["queue"]).iter().skip(num(&self.data["cursor"]) as usize+1).take(10).map(|v|s(v).to_owned()).collect()};
 match hub.page.as_str(){
 "room"=>keys.extend(upcoming.iter()),
 "home"=>keys.extend(hub.covers.iter().take(9).chain(hub.artists.iter().take(4))),
 "library"|"artists"=>{keys.extend((if hub.page=="library"{&hub.covers}else{&hub.artists}).iter().skip(skip).take(take));keys.extend(hub.rows.iter().take(16));},
 "songs"|"fav"|"recent"=>keys.extend(hub.rows.iter().skip((self.scroll/50.)as usize).take((h/50.)as usize+3)),
 "album"|"artist"=>keys.push(&hub.key),
 _=>{}
 }
 hub.keep.clear();let mut todo=vec![];
 for id in keys{let k=format!("large:{id}");hub.keep.insert(k.clone());
 if todo.len()<12&&self.browser.pending.len()<18&&!self.browser.tiles.contains_key(&k)&&!self.browser.art_error.contains(&k)&&self.browser.pending.insert(k){todo.push(id.clone())}}
 if !todo.is_empty(){self.send(json!(["sleeves",todo]))}
 }
 fn hub_bar(&mut self,w:f32,y:f32,pos:f32,dur:f32,c:&mut Context<Self>)->Div{
 let d=&self.data;let id=s(&d["current"]);let item=self.map.get(id).unwrap_or(&V::Null);let fg=ink(self.dark());
 let room=d["roomJoined"]==true;let playing=d["paused"]==false;
 let mut b=self.panel(12.,y,w-24.,74.).bg(alpha(if self.dark(){0x171a31}else{0xffffff},0.51));
 let x=(w*0.29).min(425.);
 b=b.child(press(10.,8.,x-62.,56.,json!(["hub","now"]),c).child(self.artbox(id,0.,0.,56.,10.))
 .child(line(70.,4.,x-140.,26.,16.,680.,if id.is_empty(){"正在播放"}else{s(&item["name"])}.to_owned()))
 .child(line(70.,31.,x-140.,20.,13.,450.,s(&item["artist"]).to_owned()).opacity(0.74)));
 if !id.is_empty(){b=b.child(self.like_button(x-51.,20.,&d["current"],c))}
 if !room{b=b.child(icon_action("prev",x,17.,38.,17.,fg,json!(["prev"]),c))}
 b=b.child(press(x+42.,13.,46.,46.,json!(["pause"]),c).rounded_full().bg(rgb(0x24294f)).hover(|a|a.bg(rgb(0x494e84))).child(icon(if playing{"pause"}else{"play"},14.,14.,18.,0xffffff)));
 let allowed= !room||d["roomOwner"]==true;
 b=b.child(icon_action("next",x+93.,17.,38.,17.,fg,if allowed||d["roomRules"]["guestsSkip"]==true{json!(["next"])}else{json!(["locked"])},c).opacity(if allowed||d["roomRules"]["guestsSkip"]==true{1.}else{0.38}));
 let left=x+195.;let len=w-left-276.;self.ui.rail=(left+13.,len);
 let progress=(pos/dur.max(1.)).clamp(0.,1.);
 let mut track=r(left,20.,len,32.).child(r(0.,14.,len,4.).rounded_full().bg(alpha(fg,0.16)))
 .child(r(0.,14.,len*progress,4.).rounded_full().bg(rgb(fg))).child(r(len*progress-6.,10.,12.,12.).rounded_full().bg(white()).shadow_sm());
 if dur>0.&&(allowed||d["roomRules"]["guestsSeek"]==true){track=track.cursor_pointer().on_mouse_down(MouseButton::Left,c.listener(move|p,e:&MouseDownEvent,_,cx|{p.drag=Some(dur*((f32::from(e.position.x)-p.ui.rail.0)/len).clamp(0.,0.999));cx.stop_propagation();cx.notify()}))}
 b.child(track).child(line(left-55.,20.,45.,32.,13.,520.,clock(pos)).text_right()).child(line(left+len+12.,20.,46.,32.,13.,520.,clock(dur)))
 .child(r(w-207.,19.,1.,34.).bg(self.faint()))
 .child(press(w-198.,16.,76.,40.,json!(["open","queue"]),c).rounded(px(10.)).hover(|a|a.bg(rgba(0x7272af28))).child(icon("queue",8.,12.,16.,fg)).child(line(31.,0.,44.,40.,14.,560.,"队列")))
 .child(press(w-120.,16.,85.,40.,json!(["hub","room"]),c).rounded(px(10.)).hover(|a|a.bg(rgba(0x7272af28))).child(icon("chat",6.,12.,16.,fg)).child(line(30.,0.,55.,40.,14.,560.,if room{"聊天"}else{"一起听"})))
 }

 pub fn hub_view(&mut self,w:f32,h:f32,pos:f32,dur:f32,win:&Window,c:&mut Context<Self>)->Div{
 let rail=(w*0.167).clamp(166.,226.);let x=rail+25.;let width=w-x-23.;let height=h-150.;
 self.hub_sync(width,height,c);
 let bar=self.hub_bar(w,h-86.,pos,dur,c);
 let dark=self.dark();let fg=if dark{0xf3f1ff}else{0x171c40};
 let mut root=r(0.,0.,w,h).text_color(rgb(fg))
 .bg(linear_gradient(115.,linear_color_stop(alpha(if dark{0x101736}else{0xc9ddff},0.82),0.),linear_color_stop(alpha(if dark{0x291c38}else{0xffe2ef},0.79),1.)))
 .child(r(0.,0.,w,h).bg(linear_gradient(18.,linear_color_stop(alpha(if dark{0x10132c}else{0xc5b8f8},0.30),0.),linear_color_stop(alpha(0xa5dafa,0.),0.86))));
 let mut nav=self.panel(12.,12.,rail,h-110.).child(icon("headphones",17.,19.,23.,fg)).child(heading(51.,10.,rail-60.,23.,"音趴"));
 let page=self.hub.page.as_str();
 let step=((h-264.)/10.).clamp(35.,48.);
 for (i,(k,label,ico)) in [("home","首页","home"),("library","本地曲库","folder"),("artists","歌手","user"),("room","一起听","chat"),("search","搜索发现","search"),("fav","我的收藏","heart"),("lists","网易云歌单","list"),("daily","每日推荐","calendar"),("recent","最近播放","history"),("book","音乐档案","chart"),("audio","设置","gear")].into_iter().enumerate(){
 let mut y=66.+i as f32*step;if i>=5{y+=19.}if i==10{y=h-165.}
 if i==5{nav=nav.child(r(20.,y-12.,rail-40.,1.).bg(alpha(fg,0.11)))}
 let selected=k==page||(k=="library"&&matches!(page,"album"|"songs"))||(k=="artists"&&page=="artist");
 let action=if matches!(k,"search"|"daily"|"book"|"audio"|"lists"){json!(["open",k])}else{json!(["hub",k])};
 nav=nav.child(press(9.,y,rail-20.,step-3.,action,c).rounded(px(10.)).bg(alpha(0x8877f9,if selected{0.24}else{0.})).hover(|a|a.bg(rgba(0x8b86da33)))
 .child(icon(ico,14.,(step-20.)/2.,17.,fg)).child(line(44.,0.,rail-65.,step-3.,14.,if selected{700.}else{520.},label)));
 }
 root=root.child(nav).child(bar).child(r(x+180.,0.,width-450.,42.).window_control_area(WindowControlArea::Drag));
 if page!="home"{root=root.child(icon_action("back",x,5.,34.,17.,fg,json!(["hub","back"]),c))}
 root=root.child(press(x+42.,6.,132.,31.,json!(["hub","now"]),c).rounded(px(9.)).hover(|a|a.bg(rgba(0x9393c222))).child(icon("expand",5.,8.,15.,fg)).child(line(28.,0.,100.,31.,13.,550.,"沉浸播放")));
 if page=="home"{root=root.child(icon_action("search",x,5.,34.,17.,fg,json!(["open","search"]),c))}
 let name=s(&self.data["account"]);
 let avatar=if let Some(pic)=self.browser.avatar.clone(){r(0.,0.,26.,26.).child(img(pic).size_full().rounded_full())}else{r(0.,0.,26.,26.).child(icon("user",5.,5.,16.,fg))};
 root=root.child(press(w-279.,9.,124.,26.,json!(["open","login"]),c).child(avatar).child(line(32.,0.,90.,26.,13.,560.,if name.is_empty(){"登录网易云"}else{name}.to_owned())));
 for (i,(action,ico)) in [("win_min","wmin"),("win_zoom",if win.is_maximized(){"wrestore"}else{"wmax"}),("win_close","close")].into_iter().enumerate(){
 root=root.child(icon_action(ico,w-139.+42.*i as f32,4.,35.,13.,fg,json!([action]),c));
 }
 let page=match page{
 "home"=>self.home_view(width,height,c),
 "room"=>self.social(width,height,c),
 "album"|"artist"=>self.record_view(width,height,c),
 _=>self.library_view(width,height,c)
 };
 let t=if self.data["prefs"]["reduced"]==true{1.}else{ease(((self.ui.now-self.hub.changed)/0.25).clamp(0.,1.))};
 root.child(r(x,47.+(1.-t)*6.,width,height).child(page).opacity(0.4+0.6*t))
 }
 fn home_view(&self,w:f32,h:f32,c:&mut Context<Self>)->Div{
 let hero=h*0.345;let block=h*0.405;let y=hero+14.;let bottom=y+block+14.;let ww=w*0.61;
 let mut v=r(0.,0.,w,h);
 let now=self.map.get(s(&self.data["current"]));
 let action=if now.is_some(){json!(["hub","now"])}else{json!(["hub","library"])};
 let mut b=self.panel(0.,0.,w,hero).text_color(rgb(0x171936))
 .child(img(self.hub.banner.clone()).size_full().object_fit(ObjectFit::Cover).rounded(px(16.)))
 .child(r(0.,0.,w,hero).rounded(px(16.)).bg(linear_gradient(90.,linear_color_stop(alpha(0xf5f0ff,0.44),0.),linear_color_stop(alpha(0xf5f0ff,0.),0.69))))
 .child(heading(26.,hero*0.19,w-80.,(hero*0.21).min(42.),"今天想听点什么？"))
 .child(line(28.,hero*0.54,w-80.,26.,15.,520.,format!("{} 首本地音乐   ·   {} 张专辑",arr(&self.data["library"]).len(),self.hub.covers.len())));
 b=b.child(press(w-242.,hero-79.,222.,60.,action,c).rounded(px(16.)).text_color(white()).hover(|a|a.bg(rgba(0xffffff25)))
 .child(r(9.,10.,40.,40.).rounded_full().bg(rgba(0xffffffdd)).child(icon("play",14.,13.,14.,0x252751)))
 .child(line(61.,7.,150.,24.,15.,690.,if now.is_some(){"正在播放"}else{"浏览曲库"}))
 .child(line(61.,31.,150.,20.,13.,470.,now.map(|t|s(&t["name"])).unwrap_or("从专辑开始").to_owned())));
 v=v.child(b);
 for artists in [false,true]{
 let (left,aw,ids,label,dest,n)=if artists{(ww+14.,w-ww-14.,&self.hub.artists,"歌手推荐","artists",3)}else{(0.,ww,&self.hub.covers,if arr(&self.data["history"]).is_empty(){"专辑精选"}else{"最近播放"},"recent",5)};
 let step=(aw-26.)/n as f32;let side=(step-10.).min(block-98.);
 let mut p=self.panel(left,y,aw,block).child(line(18.,8.,aw-110.,30.,17.,690.,label))
 .child(press(aw-85.,8.,72.,29.,json!(["hub",if dest=="recent"&&arr(&self.data["history"]).is_empty(){"library"}else{dest}]),c).child(line(0.,0.,64.,29.,12.,510.,"查看全部").text_right()).child(icon("forward",65.,10.,9.,ink(self.dark()))));
 for (i,id) in ids.iter().take(n).enumerate(){
 let item=&self.map[id];let x=13.+step*i as f32;
 let first=if artists{s(&item["artist"])}else{album(item)};
 let mut card=press(x,44.,step,block-46.,json!(["hub",if artists{"artist"}else{"album"},id]),c).rounded(px(10.)).hover(|a|a.bg(rgba(0x8982bc22)))
 .child(self.artbox(id,(step-side)/2.,2.,side,if artists{side/2.}else{8.}));
 let title=line(4.,side+9.,step-8.,21.,13.5,650.,first.to_owned());
 if artists{card=card.child(title.text_center())}else{card=card.child(title).child(line(4.,side+30.,step-8.,17.,12.,450.,s(&item["artist"]).to_owned()).opacity(0.71))}
 p=p.child(card);
 }
 v=v.child(p);
 }
 let bh=h-bottom;let mut shelf=self.panel(0.,bottom,w,bh).child(line(18.,7.,w-40.,28.,17.,690.,"今日推荐"));
 let step=(w-22.)/3.;let thumb=(bh-55.).clamp(34.,72.);
 for(i,(label,sub,cmd))in [("网易云日推","每日更新",json!(["open","daily"])),("我的收藏","重温喜欢的旋律",json!(["hub","fav"])),("一起听","和朋友分享音乐",json!(["hub","room"]))].into_iter().enumerate(){
 let id=self.hub.covers.get(i+5).map(String::as_str).unwrap_or("");
 shelf=shelf.child(press(12.+step*i as f32,38.,step-6.,bh-45.,cmd,c).rounded(px(12.)).hover(|a|a.bg(rgba(0x9591c122))).child(self.artbox(id,5.,3.,thumb,8.))
 .child(line(thumb+16.,thumb/2.-18.,step-thumb-60.,22.,14.,660.,label)).child(line(thumb+16.,thumb/2.+5.,step-thumb-60.,18.,12.,460.,sub).opacity(0.74))
 .child(r(step-44.,thumb/2.-11.,29.,29.).rounded_full().bg(self.wash()).child(icon("forward",10.,9.,10.,ink(self.dark())))));
 }
 v.child(shelf)
 }

 fn songs_view(&self,w:f32,h:f32,compact:bool,scroll:bool,c:&mut Context<Self>)->Div{
 let rows=&self.hub.rows;let total=rows.len()as f32*50.;let mut body=r(0.,0.,w,total.max(h));
 if rows.is_empty(){body=body.child(line(0.,h*0.4,w,32.,15.,530.,"暂无歌曲").text_center())}
 let first=if scroll{(self.scroll.min((total-h).max(0.))/50.)as usize}else{0};
 for(i,id)in rows.iter().enumerate().skip(first).take((h/50.).ceil()as usize+1){
 let v=&self.map[id];let active=self.data["current"]==id.as_str();let fg=ink(self.dark());
 let mut row=r(4.,i as f32*50.,w-14.,48.).rounded(px(9.)).bg(alpha(0x9088ee,if active{0.26}else{0.})).hover(|a|a.bg(rgba(0x9794c626)));
 let title=if compact{w-111.}else{w*0.43};
 let mut start=press(0.,0.,title+32.,48.,json!(["hub_play",i]),c)
 .child(line(1.,0.,30.,48.,12.,520.,if active{"▶".into()}else{format!("{:02}",i+1)}).text_center().opacity(0.7))
 .child(line(34.,if compact{3.}else{12.},title-6.,24.,14.,620.,s(&v["name"]).to_owned()));
 if compact{start=start.child(line(34.,26.,title-6.,18.,12.,440.,s(&v["artist"]).to_owned()).opacity(0.72))}
 else{row=row.child(press(title+38.,0.,w-title-217.,48.,json!(["hub","artist",id]),c).child(line(0.,0.,w-title-217.,48.,14.,480.,s(&v["artist"]).to_owned())).hover(|a|a.underline()))
 .child(line(w-168.,0.,59.,48.,13.,510.,clock(num(&v["dur"]))).text_center())
 .child(icon_action("plus",w-57.,7.,34.,15.,fg,json!(["add",id]),c))}
 row=row.child(start).child(self.like_button(if compact{w-59.}else{w-97.},8.,&v["id"],c));
 body=body.child(row)
 }
 if scroll{self.scroll_view(0.,0.,w,h,total,body,c)}else{r(0.,0.,w,h).overflow_hidden().child(body)}
 }
 fn library_view(&self,w:f32,h:f32,c:&mut Context<Self>)->Div{
 let page=self.hub.page.as_str();let artist=page=="artists";let grid=artist||page=="library";
 let label=match page{"recent"=>"最近播放","fav"=>"我的收藏",_=>"本地曲库"};
 let mut pagebox=r(0.,0.,w,h).child(heading(7.,0.,w-350.,29.,label));
 if page!="recent"&&!self.shown{pagebox=pagebox.child(self.search_field(w-302.,6.,299.,39.,true,c))}
 let y=if matches!(page,"recent"|"fav"){62.}else{
 for(i,(k,t))in [("songs","歌曲"),("library","专辑"),("artists","歌手"),("local","筛选与排序")].into_iter().enumerate(){
 pagebox=pagebox.child(press(6.+i as f32*78.,59.,if i==3{110.}else{72.},33.,if k=="local"{json!(["open","local"])}else{json!(["hub",k])},c).rounded(px(9.)).bg(if page==k{rgba(0x8980ed49).into()}else{self.wash()}).hover(|d|d.bg(rgba(0x8682da39))).child(line(0.,0.,if i==3{110.}else{72.},33.,14.,560.,t).text_center()));
 }
 pagebox=pagebox.child(self.chip(w-106.,59.,104.,33.,"本地打开",false,json!(["import"]),c));107.};
 let height=h-y;
 if !grid{return pagebox.child(self.panel(0.,y,w,height).child(self.songs_view(w-18.,height-18.,false,true,c).left(px(9.)).top(px(9.))))}
 let left=w*0.56;let right=w-left-14.;let g=echo_grid::geometry(left,w,false);let n=g.columns;let size=g.card_width;let stride=size+g.row_gap+46.;
 let ids=if artist{&self.hub.artists}else{&self.hub.covers};
 let total=ids.len().div_ceil(n)as f32*stride;let mut cards=r(0.,0.,left,total);
 let top=(self.scroll.min((total-height+50.).max(0.))/stride)as usize;
 for(i,k) in ids.iter().enumerate().skip(top*n).take(((height/stride).ceil()as usize+2)*n){
 let x=13.+(i%n)as f32*(size+g.column_gap);let yy=(i/n)as f32*stride;let v=&self.map[k];
 let mut bt=press(x,yy,size,stride-6.,json!(["hub",if artist{"artist"}else{"album"},k]),c).rounded(px(10.)).hover(|a|a.bg(rgba(0x7c77ac26)))
 .child(self.artbox(k,0.,0.,size,if artist{size*0.5}else{10.}));
 let label=line(0.,size+5.,size,22.,14.,650.,if artist{s(&v["artist"])}else{album(v)}.to_owned());
 if artist{bt=bt.child(label.text_center())}else{bt=bt.child(label).child(line(0.,size+27.,size,17.,12.,450.,s(&v["artist"]).to_owned()).opacity(0.7))}
 cards=cards.child(bt)
 }
 pagebox.child(self.panel(0.,y,left,height).child(line(16.,6.,left-32.,34.,16.,680.,format!("{}   {}",if artist{"歌手"}else{"专辑"},ids.len())))
 .child(self.scroll_view(0.,46.,left-1.,height-49.,total,cards,c)))
 .child(self.panel(left+14.,y,right,height).child(line(17.,6.,right-94.,34.,16.,680.,format!("歌曲   {}",self.hub.rows.len())))
 .child(press(right-91.,7.,80.,30.,json!(["hub","songs"]),c).child(line(0.,0.,74.,30.,13.,520.,"查看全部 ›").text_right()))
 .child(self.songs_view(right-6.,((height-50.)/50.).floor()*50.,true,false,c).left(px(6.)).top(px(43.))))
 }
 fn record_view(&self,w:f32,h:f32,c:&mut Context<Self>)->Div{
 let artist=self.hub.page=="artist";let id=&self.hub.key;let item=self.map.get(id).unwrap_or(&V::Null);
 let n=(h*0.405).min(310.);let x=n+50.;let hh=n+36.;let center=n*0.5;
 let seconds=self.hub.rows.iter().filter_map(|id|self.map.get(id)).map(|v|num(&v["dur"])).sum::<f32>();
 let desc=[s(&item["date"]),s(&item["genre"]),s(&item["fmt"])].into_iter().filter(|k|!k.is_empty()).collect::<Vec<_>>().join("    ·    ");
 let mut hero=self.panel(0.,0.,w,hh);
 if let Some(pic)=self.tile(&format!("large:{id}")){hero=hero.child(img(pic).absolute().left_0().top_0().size_full().object_fit(ObjectFit::Cover).opacity(0.12))}
 hero=hero.child(self.artbox(id,18.,17.,n,if artist{n*0.5}else{14.}))
 .child(line(x,18.,w-x-38.,22.,13.,680.,if artist{"歌 手"}else{"专 辑"}))
 .child(heading(x,39.,w-x-26.,(n*0.17).min(42.),if artist{s(&item["artist"])}else{album(item)}))
 .child(line(x,center+20.,w-x-32.,23.,13.,480.,format!("{} 首歌曲   ·   {} 分钟      {}",self.hub.rows.len(),(seconds/60.).round()as usize,desc)).opacity(0.8));
 if !artist{hero=hero.child(press(x,center-9.,w-x-34.,26.,json!(["hub","artist",id]),c).hover(|e|e.underline()).child(line(0.,0.,w-x-34.,26.,17.,640.,s(&item["artist"]).to_owned())))}
 hero=hero.child(press(x,hh-57.,106.,37.,json!(["hub_play",0]),c).rounded(px(11.)).bg(rgb(0x22264f)).child(icon("play",15.,12.,13.,0xffffff)).child(line(37.,0.,65.,37.,14.,600.,if self.data["roomJoined"]==true{"点首曲"}else{"播放"}).text_color(white())))
 .child(self.chip(x+118.,hh-57.,132.,37.,"全部加入队列",false,json!(["hub_batch"]),c))
 .child(self.chip(x+262.,hh-57.,105.,37.,"更多详情",false,json!(["detail",if artist{"artist"}else{"album"},id]),c));
 let mut list=self.panel(0.,hh+13.,w,h-hh-13.);
 for (xx,txt) in [(19.,"#"),(49.,"歌曲"),(w*0.43+44.,"歌手"),(w-158.,"时长")]{
 list=list.child(line(xx,6.,68.,30.,13.,640.,txt).opacity(0.73));
 }
 r(0.,0.,w,h).child(hero).child(list.child(self.songs_view(w-20.,h-hh-64.,false,true,c).left(px(10.)).top(px(41.))))
 }

 fn social(&self,w:f32,h:f32,c:&mut Context<Self>)->Div{
 let d=&self.data;let joined=d["roomJoined"]==true;
 let rw=(w*0.304).clamp(222.,390.);let left=w-rw-14.;let current=s(&d["current"]);let track=self.map.get(current).unwrap_or(&V::Null);
 let mut v=r(0.,0.,w,h);
 if joined{
 let people=arr(&d["roomPeople"]);
 let mut meta=self.panel(0.,0.,left,84.).child(self.artbox(current,12.,10.,62.,11.))
 .child(line(91.,9.,left-206.,29.,18.,680.,format!("一起听   ·   {} 人在线",people.len())))
 .child(self.chip(left-109.,24.,92.,34.,"退出同听",false,json!(["quick"]),c));
 for(i,p)in people.iter().take(7).enumerate(){
 meta=meta.child(press(90.+36.*i as f32,42.,29.,29.,json!(["party_tab","people"]),c).rounded_full().bg(alpha(0x7365b5,0.17)).child(line(0.,0.,29.,29.,13.,640.,s(&p["name"]).chars().take(1).collect::<String>()).text_center()));
 }
 v=v.child(meta).child(self.room_pane(left,h-82.,true,c).top(px(96.)));
 }else{
 v=v.child(self.panel(0.,0.,left,h).child(img(self.hub.banner.clone()).absolute().top_0().left_0().w_full().h(px(h*0.49)).object_fit(ObjectFit::Cover))
 .child(heading(27.,h*0.51,left-55.,30.,"一起听"))
 .child(line(28.,h*0.51+57.,left-48.,25.,14.,520.,if d["roomActive"]==true{"正在连接房间…"}else{"与朋友同步收听，退出后恢复自己的播放进度。"}))
 .child(self.chip(26.,h*0.51+102.,113.,39.,if d["roomActive"]==true{"取消连接"}else{"一键同听"},true,json!(["quick"]),c))
 .child(self.chip(149.,h*0.51+102.,114.,39.,"粘贴邀请",false,json!(["join_clip"]),c))
 .child(self.chip(274.,h*0.51+102.,114.,39.,"房间管理",false,json!(["desk","room"]),c)));
 }
 let mut now=self.panel(left+14.,0.,rw,179.).child(line(17.,10.,rw-32.,29.,17.,680.,"正在播放"))
 .child(self.artbox(current,16.,49.,67.,10.)).child(line(96.,55.,rw-110.,27.,15.,640.,s(&track["name"]).to_owned()))
 .child(line(96.,83.,rw-110.,24.,13.,480.,s(&track["artist"]).to_owned()).opacity(0.74));
 if joined{now=now.child(self.chip(15.,130.,85.,32.,format!("赞  {}",num(&d["roomLikes"])as usize),d["roomLiked"]==true,json!(["room","like"]),c))
 .child(line(110.,130.,rw-124.,32.,13.,510.,format!("{} 点播",s(&d["roomBy"]))));}
 else{now=now.child(self.chip(15.,130.,110.,32.,"沉浸播放",false,json!(["hub","now"]),c))}
 let q=if joined{arr(&d["roomQueue"])}else{let list=arr(&d["queue"]);&list[(num(&d["cursor"])as usize+1).min(list.len())..]};
 let mut next=self.panel(left+14.,192.,rw,h-192.).child(line(16.,9.,rw-82.,30.,16.,670.,format!("接下来   {}",q.len())))
 .child(icon_action("plus",rw-52.,6.,34.,16.,ink(self.dark()),json!(["open","lists"]),c));
 for(i,t)in q.iter().take(((h-246.)/57.)as usize).enumerate(){
 let item=if joined{t}else{self.map.get(s(t)).unwrap_or(&V::Null)};
 let id=if joined{s(&item["cloud"])}else{s(t)};
 next=next.child(press(12.,47.+57.*i as f32,rw-25.,54.,if joined{json!(["party_tab","waiting"])}else{json!(["open","queue"])},c).rounded(px(9.)).hover(|a|a.bg(rgba(0x7875a722)))
 .child(self.artbox(id,3.,4.,44.,7.)).child(line(59.,3.,rw-87.,23.,14.,640.,s(&item["name"]).to_owned())).child(line(59.,26.,rw-87.,20.,12.,450.,s(&item["artist"]).to_owned()).opacity(0.73)))
 }
 v.child(now).child(next)
 }
}

