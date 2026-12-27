use super::*;
use design::*;
impl Player {
 pub fn shared_rail(&self,key:&str,h:f32,c:&mut Context<Self>)->Div{
  let name=s(&self.data["account"]);let name=if name.is_empty(){"本地听众"}else{name};
  let mut rail=r(0.,0.,234.,h);
  let avatar=if let Some(pic)=&self.browser.avatar{r(7.,6.,36.,36.).child(img(pic.clone()).size_full().rounded_full())}
    else{line(7.,6.,36.,36.,16.,660.,name.chars().take(1).collect::<String>()).text_center().rounded_full().bg(self.wash())};
  let total=num(&self.data["lifetime"]).max(num(&self.data["report"]["total"])) as u64;
  rail=rail.child(press(12.,12.,210.,48.,json!(["open","login"]),c).child(avatar)
    .child(line(54.,1.,150.,24.,15.,680.,name.to_owned()))
    .child(line(54.,25.,150.,18.,11.,480.,format!("累计听歌  {} 小时 {} 分",total/3600,total/60%60)).text_color(rgb(self.subtext()))));
  let step=((h-101.)/16.).min(42.);
  let mut y=69.;
  for (i,(k,icon_id,title,is_desk)) in [
    ("home","grid","首页",true),("now","play","正在播放",false),("library","folder","音乐库",true),("room","chat","一起听",true),
    ("sources","search","网络来源",true),("book","chart","音乐档案",false),("tools","settings","扩展工具",true),
    ("audio","headphones","播放与音频",false),("sound","gear","音频链路",true),("mix","settings","均衡器",true),
    ("sync","lyrics","歌词与校时",true),("look","palette","外观与背景",false),
    ("storage","folder","本地索引",false),("privacy","privacy","隐私与数据",false),("keys","keyboard","快捷键",false),("backup","download","备份与诊断",true)
  ].into_iter().enumerate(){
   if i==6{rail=rail.child(r(23.,y+6.,188.,1.).bg(self.faint()));y+=14.;}
   let on=k==key||matches!((k,key),("sync","lyrics"|"candidates")|("room","party"|"handset")|("library","filters"|"groups"|"tags")|("sound","probe"))||k=="tools"&&["organize","validation","transitions","subscriptions","mastering","wincontrols","lab","options"].iter().any(|p|key.starts_with(p));
   let action=if matches!(k,"home"|"now"|"library"|"room"){json!(["hub",k])}else if k=="room"&&self.data["roomJoined"]==true&&key!="party"{json!(["open","party"])}else if is_desk{json!(["desk",k])}else{json!(["open",k])};
   let tone=if on{self.sheet_accent()}else{self.sheet_ink()};
   rail=rail.child(press(12.,y,210.,step-2.,action,c).rounded(px(11.)).bg(if on{self.wash()}else{alpha(0,0.)})
    .hover(|v|v.bg(rgba(0x84899522))).child(icon(icon_id,14.,step*0.5-9.,16.,tone))
    .child(line(44.,0.,160.,step-2.,14.,if on{680.}else{480.},title).text_color(rgb(tone))));
   y+=step;
  }
  rail
 }
 pub fn party(&self,x:f32,y:f32,c:&mut Context<Self>)->Div{
   let [_,_,w,h]=self.frame_rect();
   self.frame_base(x,y,w,h,26.).child(self.shared_rail("party",h,c)).child(self.room_pane(w-242.,h,false,c).left(px(234.)).top(px(6.)))
 }
 pub fn room_pane(&self,width:f32,h:f32,embedded:bool,c:&mut Context<Self>)->Div{
   let d=&self.data;let inside=width-44.;
   let key=match self.browser.section.as_str(){"shared"=>"shared","waiting"=>"waiting","played"=>"played","people"=>"people",_=>"chat"};
   let mut pane=r(0.,0.,width,h-14.).rounded(px(19.)).bg(if embedded{alpha(if self.dark(){0x14172d}else{0xffffff},0.34)}else{self.wash()}).border_1().border_color(self.faint())
    .child(line(22.,12.,inside-280.,38.,21.,700.,"一起听"))
    .child(icon_action(if embedded{"gear"}else{"close"},width-47.,14.,30.,14.,self.sheet_ink(),if embedded{json!(["desk","room"])}else{json!(["close"])},c))
    .child(self.chip(width-220.,15.,76.,30.,"点歌",true,json!(["open","lists"]),c))
    .child(self.chip(width-138.,15.,80.,30.,"刷新",false,json!(["room","refresh"]),c));
   let muted=self.subtext();
   let subtitle=format!("{}  ·  {}",s(&d["roomStatus"]),if d["roomOwner"]==true{"房主"}else{"成员"});
   pane=pane.child(line(22.,49.,inside,22.,13.,490.,subtitle).text_color(rgb(muted)));
   let mut left=22.;let slot=(inside/5.).min(96.);
   for (id,label,field) in [("chat","动态","roomLog"),("waiting","待播","roomQueue"),("played","已播","roomHistory"),("people","在线","roomPeople"),("shared","曲库","roomShared")]{
    let count=arr(&d[field]).len();
    pane=pane.child(self.chip(left,82.,slot-5.,32.,if id=="chat"{"聊天".into()}else if id=="shared"||slot<80.{label.into()}else{format!("{label}  {count}")},id==key,json!(["party_tab",id]),c));left+=slot;
   }
   if d["roomOwner"]==true{pane=pane.child(self.chip(width-142.,48.,120.,30.,if d["roomStatus"]=="房间暂停"{"全房间继续"}else{"全房间暂停"},false,json!(["room","toggle"]),c))}
   let field=match key{"shared"=>"roomShared","waiting"=>"roomQueue","played"=>"roomHistory","people"=>"roomPeople",_=>"roomLog"};
   let host=d["roomOwner"]==true;
   let rules=&d["roomRules"];
   let configured=rules.as_object().map(|v|!v.is_empty()).unwrap_or(false);
   let moving=host||!configured||rules["guestsMove"]==true;
   let mut wait=num(&d["duration"])-num(&d["pos"]);
   let mut known=wait>=0.&&num(&d["duration"])>0.&&d["roomStatus"]!="房间暂停";
   let filter=self.input.read(c).content.trim().to_lowercase();
   let rows=arr(&d[field]).iter().filter(|item|key!="shared"||filter.is_empty()||["name","artist","album","format"].iter().any(|k|s(&item[*k]).to_lowercase().contains(&filter))).collect::<Vec<_>>();let total=rows.len() as f32*62.+6.;let vh=h-214.;
   let mut body=r(0.,0.,inside,total.max(vh));
   if rows.is_empty(){body=body.child(line(0.,vh*0.4,inside,34.,15.,500.,match key{"chat"=>"还没有人发言","waiting"=>"队列空了，点一首歌吧","played"=>"今天还没有播放记录","shared"=>match s(&d["roomLibraryState"]){"unavailable"=>"房间未开放曲库或连接失败","loading"=>"正在读取共享曲库",_ if !filter.is_empty()=>"没有找到匹配的歌曲",_=>"曲库暂无歌曲"},_=>"正在获取在线成员"}).text_center().text_color(rgb(muted)))}
   for(i,&item)in rows.iter().enumerate(){
    let eta=if known{format!("约 {} 后",clock(wait))}else{String::new()};
    let secs=num(&item["dur"]);known=known&&secs>0.;wait+=secs;
    let y=i as f32*62.;if y+62.<self.scroll.min((total-vh).max(0.))||y>self.scroll+vh+65.{continue}
    let id=&item["id"];let mut row=r(0.,y,inside,62.).border_b_1().border_color(self.faint());
    if key=="chat"{
     let kind=s(&item["kind"]);let text=match kind{"chat"=>s(&item["text"]).to_owned(),"join"=>"加入了音趴".into(),"order"=>format!("点了《{}》",s(&item["song"])),"like"=>format!("赞了《{}》",s(&item["song"])),_=>format!("{}  {}",s(&item["text"]),s(&item["song"]))};
     let bubble=(line_width(&text)*14.5+26.).clamp(64.,inside-126.);
     let avatar=s(&item["name"]).chars().take(1).collect::<String>();
     let col=[0x8c80dd,0x728ad7,0xd27a9b,0x549e90][avatar.bytes().last().unwrap_or(0)as usize%4];
     row=r(0.,y,inside,62.).child(press(0.,9.,34.,34.,json!(["draft",format!("@{} ",s(&item["name"]))]),c).rounded_full().bg(alpha(col,0.26)).child(line(0.,0.,34.,34.,15.,680.,avatar).text_center()))
       .child(line(45.,0.,inside-120.,22.,12.,575.,format!("{}    {}",s(&item["name"]),s(&item["time"]))).text_color(rgb(muted)))
       .child(r(44.,23.,bubble,31.).rounded(px(12.)).bg(if kind=="chat"{self.wash()}else{alpha(col,0.12)}).child(line(11.,0.,bubble-20.,31.,14.,500.,text)));
     if kind=="chat"{
       let reply=format!("@{} 「{}」 ",s(&item["name"]),s(&item["text"]).chars().take(52).collect::<String>());
       row=row.child(self.chip(inside-64.,2.,62.,27.,format!("赞 {}",num(&item["likes"])as u32),false,json!(["room","react",id]),c))
        .child(self.chip(inside-64.,31.,62.,27.,"引用",false,json!(["draft",reply]),c));
     }
    }else if key=="people"{
     row=row.child(press(2.,0.,inside-155.,60.,json!(["draft",format!("@{} ",s(&item["name"]))]),c).hover(|d|d.underline()).child(line(0.,0.,inside-155.,60.,15.,640.,s(&item["name"]).to_owned()))).child(line(inside-150.,0.,146.,60.,13.,470.,format!("累计 {} 分钟",(num(&item["seconds"])/60.)as u32)).text_right().text_color(rgb(muted)));
    }else{
     let cloud=s(&item["cloud"]);
     let mut right=inside;
     if key=="waiting"{
       for(act,label,show)in [("delete","移除",host||!configured||rules["guestsDelete"]==true||item["mine"]==true),("down","下移",moving&&i+1<rows.len()),("up","上移",moving&&i>0),("top","置顶",moving&&i>1)]{
         if show{right-=53.;row=row.child(self.chip(right,16.,50.,30.,label,false,json!(["room",act,id]),c));}
       }
     }else if key=="shared"||!cloud.is_empty(){
       right-=70.;
       let act=if key=="shared"{json!(["room","shared_play",id])}else{json!(["add",cloud])};
       row=row.child(self.chip(right,16.,70.,30.,if key=="shared"{"点歌"}else{"再点"},false,act,c));
     }
     if !cloud.is_empty(){right-=40.;row=row.child(self.like_button(right,15.,&item["cloud"],c));}
     if key=="waiting"&&!eta.is_empty()&&right>280.{
        right-=86.;row=row.child(line(right,16.,79.,30.,12.,500.,eta).text_color(rgb(muted)).text_right());
     }
     let avail=right-8.;
     let title=line(0.,0.,avail,25.,15.,650.,s(&item["name"]).to_owned());
     if cloud.is_empty(){row=row.child(r(2.,5.,avail,25.).child(title));}
     else{row=row.child(press(2.,5.,avail,25.,json!(["detail","song",cloud]),c).hover(|d|d.underline()).child(title));}
     if key=="shared"{
       let meta=["artist","album","format"].iter().map(|k|s(&item[*k])).filter(|t|!t.is_empty()).collect::<Vec<_>>().join("  ·  ");
       row=row.child(line(2.,31.,avail,22.,13.,450.,meta).text_color(rgb(muted)));
     }else{
       let mut meta=(*item).clone();meta["id"]=item["cloud"].clone();
       let credit=format!("{} 点播",s(&item["by"]));
       let cw=(avail*0.38).min(130.);
       row=row.child(line(2.,31.,cw,20.,13.,460.,credit).text_color(rgb(muted)));
       if !cloud.is_empty(){row=row.child(self.info_line(6.+cw,31.,avail-cw-6.,&meta,None,c));}
       else{row=row.child(line(6.+cw,31.,avail-cw-6.,20.,13.,450.,s(&item["artist"]).to_string()).text_color(rgb(muted)));}
     }
    }
    body=body.child(row);
   }
   pane=pane.child(self.scroll_view(22.,126.,inside,vh,total,self.view_transition(body),c));
   if (key=="chat"||key=="people"||key=="shared")&&(!embedded||!self.shown){
     pane=pane.child(self.search_field(22.,h-75.,inside-88.,40.,false,c)).child(self.chip(width-100.,h-72.,76.,34.,if key=="shared"{"清空"}else{"发送"},true,json!(["party_send"]),c));
   }else{
     pane=pane.child(line(22.,h-75.,inside-132.,40.,13.,470.,if rules["round"]==true{"轮流点歌"}else{"顺序播放"}).text_color(rgb(muted)));if host||!configured||rules["guestsSkip"]==true{pane=pane.child(self.chip(width-118.,h-71.,96.,32.,"下一首",false,json!(["next"]),c))}
   }
   if key=="people" && d["quickRoom"]=="http://127.0.0.1:5000" && d["roomOwner"]!=true{
     pane=pane.child(self.chip(width-151.,49.,126.,29.,"本机房间扫码",false,json!(["room","login"]),c));
   }
   if let Some(pic)=&self.room_qr{
     pane=pane.child(r(0.,0.,width,h-14.).occlude().rounded(px(19.)).bg(rgba(0xf7f9fcff)).text_color(rgb(0x192432))
       .child(line(0.,h*0.5-185.,width,38.,21.,680.,"登录本机房间").text_center())
       .child(img(pic.clone()).absolute().left(px(width*0.5-104.)).top(px(h*0.5-133.)).size(px(208.)))
       .child(line(0.,h*0.5+87.,width,30.,13.,520.,"扫码后由本机房间服务保存登录，用于识别房主和统计听歌时长").text_center())
       .child(self.chip(width*0.5-56.,h*0.5+130.,112.,34.,"取消",true,json!(["room","cancel"]),c)));
   }
   pane
 }
}
