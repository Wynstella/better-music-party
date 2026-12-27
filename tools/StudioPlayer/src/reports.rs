//! Native report grids. All coordinates relative to the scrollable book page.
use super::*;
use design::*;
use portrait::{duration,LABELS};
impl Player {
 fn report_rows(&self,mut page:Div,items:&[V],start:f32,w:f32,c:&mut Context<Self>)->Div{
  for (i,row) in items.iter().enumerate(){
   let y=start+i as f32*65.;let key=s(&row[3]);let title=s(&row[0]);
   let mut entry=r(25.,y,w-50.,65.).border_t_1().border_color(self.book_rule())
     .child(line(0.,0.,26.,64.,13.,430.,format!("{:02}",i+1)).opacity(0.76))
     .child(self.local_image(key,title,27.,10.,44.,8.))
     .child(line(84.,9.,w-345.,22.,14.,660.,title.to_owned()))
     .child(self.caption(84.,31.,w-345.,s(&row[1]).to_owned()));
   let plays=if num(&self.data["report"]["old"])>0.{String::new()}else{format!("{} 次 · ",num(&row[4])as i32)};
   entry=entry.child(line(w-277.,0.,145.,65.,14.,440.,format!("{plays}{}",duration(num(&row[2])))).text_right());
   if self.map.contains_key(key){
    entry=entry.child(press(24.,5.,w-330.,54.,json!(["detail","song",key]),c))
     .child(self.book_chip(w-109.,14.,59.,"再点",false,json!(["add",key]),c).bg(self.book_rule()));
   }else if let Some(raw)=key.strip_prefix('w'){
    entry=entry.child(self.book_chip(w-109.,14.,59.,"再点",false,json!(["import_song",raw]),c).bg(self.book_rule()));
   }
   page=page.child(entry);
  }page
 }
 fn rankings(&self,x:f32,y:f32,w:f32,h:f32,title:&str,rows:&[V],by_duration:bool)->Div{
   let mut page=self.book_card(x,y,w,h,title);
   if rows.is_empty(){return page.child(self.caption(25.,68.,w-50.,"暂无可用样本"))}
   for (i,entry) in rows.iter().take(6).enumerate(){
     let label=if by_duration{duration(num(&entry[1]))}else{format!("{} 次",num(&entry[1])as i32)};
     page=page.child(r(25.,64.+i as f32*44.,w-50.,44.).border_t_1().border_color(self.book_rule())
      .child(self.caption(0.,10.,28.,format!("{:02}",i+1)))
      .child(line(28.,0.,w-167.,43.,14.,650.,s(&entry[0]).to_owned()))
      .child(line(w-137.,0.,87.,43.,14.,610.,label).text_right()));
   }page
 }
 pub fn overview_page(&self,mut page:Div,y:f32,w:f32,c:&mut Context<Self>)->(Div,f32){
   let report=&self.data["report"];let half=(w-14.)*0.5;let week=num(&report["week"]);let old=num(&report["previous"]);
   let text=if old<=0.{"还没有上周的对照数据".into()}else{format!("比上周{:+.0}%",(week-old)/old*100.)};
   page=page.child(self.book_card(0.,y,half,203.,"最近七天")
     .child(line(25.,61.,half-50.,47.,30.,710.,duration(week)))
     .child(self.caption(25.,122.,half-50.,text))
     .child(self.book_chip(25.,143.,108.,"翻开报告 →",false,json!(["open","report"]),c)));
   let mut recent=self.book_card(half+14.,y,half,203.,"最近收听");
   let latest=arr(&report["recent"]);
   if latest.is_empty(){recent=recent.child(self.caption(25.,65.,half-50.,"播放第一首歌后，回忆会出现在这里。"))}
   for (i,row) in latest.iter().take(3).enumerate(){
     let key=s(&row[3]);let act=if self.map.contains_key(key){json!(["detail","song",key])}else{json!(["open","report"])};
     recent=recent.child(press(25.,58.+i as f32*43.,half-50.,42.,act,c).hover(|e|e.bg(rgba(0x7c95a523)))
       .child(self.local_image(key,s(&row[0]),0.,4.,34.,7.))
       .child(line(44.,0.,half-190.,42.,14.,570.,s(&row[0]).to_string())).child(self.caption(half-138.,9.,88.,s(&row[5]).to_owned()).text_right()));
   }
   page=page.child(recent);
   let h=89.+44.*arr(&report["artists"]).len().clamp(1,6)as f32;
   page=page.child(self.rankings(0.,y+217.,w,h,"常听歌手",arr(&report["artists"]),false));
   (page,y+217.+h)
 }
 fn histogram(&self,x:f32,y:f32,w:f32,heading:&str,values:&[V],footer:String,labels:&[V])->Div{
   let mut card=self.book_card(x,y,w,225.,heading);
   if values.is_empty(){return card.child(self.caption(25.,104.,w-50.,"暂无可用样本")).child(self.caption(25.,181.,w-50.,footer))}
   let cnt=values.len().min(((w-50.)/3.)as usize).max(1);
   let unit=(w-50.)/cnt as f32;
   let bars:Vec<_>=(0..cnt).map(|i|values[i*values.len()/cnt..(i+1)*values.len()/cnt].iter().map(num).sum::<f32>()).collect();
   let max=bars.iter().copied().fold(1f32,f32::max);
   let mut label=footer;
   for (i,b) in bars.into_iter().enumerate(){
    let high=(104.*b/max).max(2.);
    let xx=25.+i as f32*unit;
    let over=self.hit(33.+x+xx,67.+y+64.-self.scroll,unit,105.);
    if over{
      let j=i*values.len()/cnt;let end=(i+1)*values.len()/cnt;
      let at=if labels.is_empty(){format!("{j} 时")}else if end>j+1{format!("{} 至 {}",s(&labels[j]),s(&labels[end-1]))}else{s(&labels[j]).to_owned()};
      label=format!("{at} · {}",duration(b))
    }
    card=card.child(r(xx,169.-high,(unit-2.).max(1.),high).rounded(px(5.)).bg(rgb(self.book_color())).opacity(if over{0.68}else{1.}))
   }
   card.child(self.caption(25.,181.,w-50.,label))
 }
 fn metrics_cards(&self,page:Div,y:f32,w:f32,rep:&V)->(Div,f32){
  let half=(w-14.)*0.5;
  let plays=num(&rep["plays"])as i32;let unique=num(&rep["unique"])as i32;
  let repeats=if rep["repeats"].is_number(){num(&rep["repeats"])as i32}else{(plays-unique).max(0)};
  let skips=num(&rep["skips"])as i32;let finished=num(&rep["finished"])as i32;let days=num(&rep["days"])as i32;
  let avg=if rep["trends"]["avgSeconds"].is_number(){num(&rep["trends"]["avgSeconds"])}else if days>0{num(&rep["total"])/days as f32}else{0.};
  let old=num(&rep["old"])>0.;
  let cw=(half-50.)/3.;
  let finish_sub=if old{"含旧记录".into()}else if plays>0{format!("完播 {finished} 次 · {:.0}%",finished as f32*100./plays as f32)}else{"暂无完播".into()};
  let skip_sub=if old{"旧记录不计跳过".into()}else if plays>0{format!("跳过率 {:.0}%",skips as f32*100./plays as f32)}else{"暂无跳过".into()};
  let left=self.book_card(0.,y,half,134.,"有效收听")
   .child(self.caption(25.,58.,cw-6.,"有效播放")).child(line(25.,79.,cw-6.,26.,18.,690.,format!("{plays} 次"))).child(self.caption(25.,104.,cw-6.,format!("日均 {}",duration(avg))))
   .child(self.caption(25.+cw,58.,cw-6.,"重听 · 完播")).child(line(25.+cw,79.,cw-6.,26.,18.,690.,format!("{repeats} 次重听"))).child(self.caption(25.+cw,104.,cw-6.,finish_sub))
   .child(self.caption(25.+cw*2.,58.,cw-6.,"主动跳过")).child(line(25.+cw*2.,79.,cw-6.,26.,18.,690.,format!("{skips} 次"))).child(self.caption(25.+cw*2.,104.,cw-6.,skip_sub));
  let mut right=self.book_card(half+14.,y,half,134.,"口径分列");
  let src=&rep["sources"];let col_w=(half-64.)*0.5;
  if src.is_object(){
   let loc=&src["local"];let cld=&src["cloud"];
   let loc_plays=num(&loc["plays"])as i32;let cld_plays=num(&cld["plays"])as i32;
   right=right
    .child(self.caption(25.,58.,col_w,"本机曲库"))
    .child(line(25.,79.,col_w,26.,18.,690.,if loc_plays>0{duration(num(&loc["seconds"]))}else{"暂无播放".into()}))
    .child(self.caption(25.,104.,col_w,if loc_plays>0{format!("{} 首 · {loc_plays} 次",num(&loc["tracks"])as i32)}else{"未计入曲库曲目".into()}))
    .child(self.caption(25.+col_w+14.,58.,col_w,"云端曲目（本机）"))
    .child(line(25.+col_w+14.,79.,col_w,26.,18.,690.,if cld_plays>0{duration(num(&cld["seconds"]))}else{"暂无播放".into()}))
    .child(self.caption(25.+col_w+14.,104.,col_w,if cld_plays>0{format!("{} 首 · {cld_plays} 次",num(&cld["tracks"])as i32)}else{"不混入云端榜单".into()}));
  }else{
   right=right.child(self.caption(25.,58.,half-50.,format!("明细 {unique} 首 · 活跃 {days} 天")))
    .child(self.caption(25.,84.,half-50.,"仅统计本机有效收听，与云端榜单分开列示。"));
  }
  (page.child(left).child(right),y+148.)
 }
 pub fn listening_page(&self,mut page:Div,mut y:f32,w:f32,c:&mut Context<Self>)->(Div,f32){
  let rep=&self.data["report"];let half=(w-14.)*0.5;
  if num(&rep["total"])<=0.{
   return (page.child(self.book_card(0.,y,half,94.,"").child(line(25.,17.,half-48.,29.,16.,520.,"这段时间暂无明细。")).child(self.caption(25.,47.,half-50.,"有效收听后会自动记录，暂停和拖动进度不计时。"))),y+94.)
  }
  let dates=arr(&rep["calendar"]);let values=arr(&rep["trend"]);
  let cols=dates.len().min(((w-46.)/17.)as usize).max(1);let cw=(w-46.)/cols as f32;
  let n=dates.len().div_ceil(cols);let selected=&self.book_state.day;
  let rows=if !selected.is_empty()&&self.data["selectedDay"]==*selected{arr(&self.data["dayTracks"])}else{&[]};
  let h=118.+22.*n as f32+65.*rows.len()as f32;
  let mut cal=self.book_card(0.,y,w,h,"听歌日历").child(self.caption(101.,24.,w-136.,format!("活跃 {} 天 · 最长连续 {} 天 · 点日期查曲目",num(&rep["days"])as i32,num(&rep["streak"])as i32)));
  let high=values.iter().map(num).fold(1f32,f32::max);
  let mut text=if selected.is_empty(){format!("{}    —    {}",dates.first().map(s).unwrap_or(""),dates.last().map(s).unwrap_or(""))}else{format!("{selected} · {} 首",rows.len())};
  for (i,cell) in dates.iter().enumerate(){
    let v=values.get(i).map(num).unwrap_or(0.);let x=25.+(i%cols)as f32*cw;let yy=64.+(i/cols)as f32*22.;
    if self.hit(33.+x,67.+y+yy-self.scroll,cw,21.){text=format!("{} · {}",s(cell),duration(v))}
    let mut box1=if v>0.{press(x,yy,cw-4.,18.,json!(["day",cell]),c)}else{r(x,yy,cw-4.,18.)};
    if *cell==*selected{box1=box1.border_2().border_color(rgb(self.book_ink()))}
    cal=cal.child(box1.rounded(px(4.)).bg(alpha(self.book_color(),if v>0.{0.28+0.72*(v/high).sqrt()}else{0.09})));
  }
  cal=cal.child(self.caption(25.,75.+n as f32*22.,w-50.,text));
  page=page.child(self.report_rows(cal,rows,104.+n as f32*22.,w,c));y+=h+14.;
  let sec=match self.browser.section.as_str(){"trend"|"heat"|"artist"|"genre"=>self.browser.section.as_str(),_=>""};
  let mut bar=r(0.,y,w,51.).rounded(px(20.)).bg(self.book_sheet());
  let mut sx=10.;
  for (key,label,bw) in [("","全部",62.),("trend","趋势",62.),("heat","热力图",74.),("artist","歌手",62.),("genre","流派",62.)]{
   bar=bar.child(self.book_chip(sx,7.,bw,label,sec==key,json!(["section",key]),c));sx+=bw+5.;
  }
  page=page.child(bar);y+=65.;
  if matches!(sec,""|"trend"|"heat"){(page,y)=self.metrics_cards(page,y,w,rep);}
  let hours=arr(&rep["hours"]);let night:f32=hours.iter().take(5).map(num).sum();
  let avg_day=if num(&rep["days"])>0.{num(&rep["total"])/num(&rep["days"])}else{0.};
  let day_peak=values.iter().enumerate().filter(|(_,t)|num(t)>0.).max_by(|a,b|num(a.1).total_cmp(&num(b.1)))
   .and_then(|(i,v)|dates.get(i).map(|d|format!("峰值 {} · {} · 日均 {}",s(d),duration(num(v)),duration(avg_day))))
   .unwrap_or_else(||"暂无有效收听".into());
  let hour_peak=hours.iter().enumerate().filter(|(_,t)|num(t)>0.).max_by(|a,b|num(a.1).total_cmp(&num(b.1)))
   .map(|(i,_)|format!("最常听 {i} 时 · 零点至五点 {}",duration(night)))
   .unwrap_or_else(||"旧记录未区分小时".into());
  if matches!(sec,""|"trend"){
   page=page.child(self.histogram(0.,y,half,"每日收听",values,day_peak,dates))
    .child(self.histogram(half+14.,y,half,"一天里的声音",hours,hour_peak,&[]));y+=239.;
   let songs=arr(&rep["top"]);let songs=&songs[..songs.len().min(6)];
   let h=89.+65.*songs.len()as f32;
   let repeats=if rep["repeats"].is_number(){num(&rep["repeats"])as usize}else{(num(&rep["plays"])as usize).saturating_sub(num(&rep["unique"])as usize)};
   let sub=if num(&rep["old"])>0.{"含旧记录，历史播放次数不完整".into()}else{format!("完播 {} 次 · 重听 {repeats} 次 · 跳过 {} 次",num(&rep["finished"])as usize,num(&rep["skips"])as usize)};
   let card=self.book_card(0.,y,w,h,"反复听的歌").child(self.caption(123.,24.,w-155.,sub));
   page=page.child(self.report_rows(card,songs,64.,w,c));y+=h+14.;
  }else if sec=="heat"{
   let heat_vals=arr(&rep["heat"]);let heat_dates=arr(&rep["dates"]);
   let heat_peak=heat_vals.iter().enumerate().filter(|(_,t)|num(t)>0.).max_by(|a,b|num(a.1).total_cmp(&num(b.1)))
    .and_then(|(i,v)|heat_dates.get(i).map(|d|format!("16 周峰值 {} · {}",s(d),duration(num(v)))))
    .unwrap_or_else(||"暂无近 16 周热力记录".into());
   page=page.child(self.histogram(0.,y,half,"近 16 周热力",heat_vals,heat_peak,heat_dates))
    .child(self.histogram(half+14.,y,half,"一天里的声音",hours,hour_peak,&[]));y+=239.;
  }
  if matches!(sec,""|"artist"){
   let h=89.+44.*arr(&rep["artists"]).len().max(arr(&rep["albums"]).len()).clamp(1,6)as f32;
   page=page.child(self.rankings(0.,y,half,h,"常听歌手",arr(&rep["artists"]),false))
    .child(self.rankings(half+14.,y,half,h,"常听专辑",arr(&rep["albums"]),false));y+=h+14.;
   if sec=="artist"&&!arr(&rep["artistSeconds"]).is_empty(){
    let ah=89.+44.*arr(&rep["artistSeconds"]).len().clamp(1,6)as f32;
    page=page.child(self.rankings(0.,y,w,ah,"歌手收听时长",arr(&rep["artistSeconds"]),true));y+=ah+14.;
   }
  }
  if matches!(sec,""|"genre"){
   let h=89.+44.*arr(&rep["genres"]).len().max(arr(&rep["languages"]).len()).clamp(1,6)as f32;
   page=page.child(self.rankings(0.,y,half,h,"常听流派",arr(&rep["genres"]),false))
    .child(self.rankings(half+14.,y,half,h,"歌词语言 · 估算",arr(&rep["languages"]),false));y+=h+14.;
   if sec=="genre"&&!arr(&rep["genreSeconds"]).is_empty(){
    let gh=89.+44.*arr(&rep["genreSeconds"]).len().clamp(1,6)as f32;
    page=page.child(self.rankings(0.,y,w,gh,"流派收听时长",arr(&rep["genreSeconds"]),true));y+=gh+14.;
   }
  }
  (page,(y-14.).max(0.))
 }


 fn cloud_sections(&self)->&[V]{
   if self.book_state.list==2&&!self.book_state.imported.is_empty(){return &self.book_state.imported}
   arr(&self.data["portrait"]["sections"][LABELS[self.book_state.list]])
 }
 pub fn cloud_page(&self,page:Div,y:f32,w:f32,_:&Window,c:&mut Context<Self>)->(Div,f32){
   let active=self.can_cloud();let label=LABELS[self.book_state.list];let rows=self.cloud_sections();
   let local=label=="最近播放"&&!self.book_state.imported.is_empty();
   let num_rows=rows.len().min(self.book_state.limit);let more=rows.len()>num_rows;
   let mut bottom=141.+65.*num_rows as f32;
   let mut card=self.book_card(0.,y,w,1.,"我的网易云");
   let guide=if self.data["permissions"]["offline"]==true{"仅使用本机数据。可导入 JSON 清单，关闭档案即清除。"}else if !active{"登录网易云后，在「隐私与数据」中选择允许读取的栏目。"}else{"已授权栏目自动加载，临时缓存 10 分钟。榜单与最近播放最多 100 首，最近专辑、红心样本及歌单最多 50 项。"};
   card=card.child(self.caption(25.,62.,w-160.,guide))
    .child(self.small_action(w-134.,21.,110.,28.,"隐私与数据",json!(["open","privacy"]),c));
   let mut x=25.;
   for (i,t) in LABELS.iter().enumerate(){
     let width=30.+14.*t.chars().count()as f32;
     card=card.child(self.book_chip(x,102.,width,t,i==self.book_state.list,json!(["cloud_section",i]),c));x+=width+5.;
   }
   if num_rows==0{
    let text=if self.book_state.pending{"正在读取已授权栏目…"}else if arr(&self.data["portrait"]["errors"]).iter().any(|v|v==label){"当前栏目暂不可用，请刷新重试"}else if !self.data["portrait"]["sections"][label].is_array(){"此栏目尚未授权"}else{"当前栏目暂无数据"};
    card=card.child(self.caption(25.,bottom+9.,w-53.,text));bottom+=49.;
   }
   for (i,t) in rows.iter().take(num_rows).enumerate(){
    let yy=141.+i as f32*65.;
    if yy+y-self.scroll>self.frame_rect()[3]||yy+y+75.<self.scroll{continue}
    let id=s(&t[2]);let title=s(&t[0]);let mut l=0.;
    let mut row=r(25.,yy,w-50.,65.).border_t_1().border_color(self.book_rule());
    if let Some(pic)=self.book_state.photos.get(id).or_else(||self.browser.covers.get(i%self.browser.covers.len().max(1)).filter(|_|self.test)){
     row=row.child(img(pic.clone()).absolute().top(px(10.)).left_0().size(px(44.)).rounded(px(8.)));l=58.;
    }
    row=row.child(line(l,9.,w-l-240.,22.,14.,650.,title.to_owned())).child(self.caption(l,31.,w-l-240.,s(&t[1]).to_owned()));
    if num(&t[3])>0.{row=row.child(line(w-249.,0.,116.,64.,14.,440.,format!("{} 次",num(&t[3])as i32)).text_right())}
    if !id.is_empty(){
     let play=id.starts_with('w');
     let act=if local{json!(["import_song",&id[1..]])}else{json!(["profile_use",id,if play{"add"}else{"view"}])};
     if !local{row=row.child(press(0.,0.,w-225.,63.,json!(["profile_use",id,"view"]),c))}
     row=row.child(self.book_chip(w-110.,14.,59.,if play{"点歌"}else{"打开"},false,act,c).bg(self.book_rule()));
    }
    card=card.child(row)
   }
   if more{
    card=card.child(self.book_chip(20.,bottom,197.,&format!("继续显示 · 还剩 {} 项",rows.len()-num_rows),false,json!(["load_rows"]),c));bottom+=42.;
   }
   let open=self.book_state.show_import;
   card=card.child(press(25.,bottom+8.,286.,38.,json!(["more_archive"]),c).child(icon(if open{"down"}else{"forward"},0.,12.,13.,self.book_ink())).child(line(22.,0.,246.,38.,16.,475.,"仅在本机导入 JSON 清单")));
   bottom+=50.;
   if open{
    card=card.child(self.caption(25.,bottom,w-50.,"每首包含 name 或 title，可选 id、artists 和 album。最多 2,000 首，只有点击点歌才会提交歌曲 ID。"))
     .child(self.book_chip(25.,bottom+29.,112.,"选择文件",true,json!(["import_archive"]),c));
    if local{card=card.child(self.book_chip(142.,bottom+29.,124.,"清除导入",false,json!(["clear_import"]),c))}
    bottom+=79.;
   }
   (page.child(card.h(px(bottom+20.))),y+bottom+20.)
 }
 fn radar_plot(&self,w:f32,scores:[f32;6])->Div{
   let tone=self.book_color();let ink=self.book_ink();
   let mut chart=r(25.,64.,w-50.,260.);
   chart=chart.child(canvas(|_,_,_|(),move|bounds,_,win,_|{
    let cx=bounds.origin.x+px((w-50.)*0.5);let cy=bounds.origin.y+px(130.);
    for ring in 1..=6{
     let mut path=if ring==5{PathBuilder::fill()}else{PathBuilder::stroke(px(if ring==6{2.}else{1.}))};
     for (i,v) in scores.iter().enumerate(){
      let length=if ring<=4{25.*ring as f32}else{100.*v.clamp(0.,1.)};let angle=i as f32*std::f32::consts::PI/3.;
      let position=point(cx+px(angle.sin()*length),cy-px(angle.cos()*length));
      if i==0{path.move_to(position)}else{path.line_to(position)}
     }
     path.close();
     if let Ok(p)=path.build(){win.paint_path(p,if ring<=4{alpha(ink,0.21)}else{alpha(tone,if ring==5{0.26}else{1.})})}
    }
   }).size_full());
   for (i,title) in ["探索","完整","重听","集中","喜欢","夜间"].iter().enumerate(){
    let theta=i as f32*std::f32::consts::PI/3.;
    chart=chart.child(line((w-50.)*0.5-30.+124.*theta.sin(),121.-120.*theta.cos(),60.,19.,11.,470.,*title).text_center());
   }
   chart
 }
 pub fn taste_page(&self,mut page:Div,mut y:f32,w:f32,win:&Window,c:&mut Context<Self>)->(Div,f32){
   if self.data["permissions"]["portrait"]==false{
    return (page.child(self.book_card(0.,y,w,107.,"音乐画像已关闭").child(self.caption(25.,55.,w-200.,"开启后只在这台电脑上计算音乐偏好。")).child(self.book_chip(w-165.,34.,135.,"隐私与数据",true,json!(["open","privacy"]),c))),y+107.)
   }
   let report=&self.data["report"];let online=&self.data["portrait"];let half=(w-14.)*0.5;
   let mut unique=std::collections::HashSet::new();let mut artists=HashMap::new();let mut albums=HashMap::new();
   let mut selection=vec![];
   for label in ["周榜","历史榜","最近播放","红心"]{
    let entries=if label=="最近播放"&&!self.book_state.imported.is_empty(){&self.book_state.imported[..]}else{arr(&online["sections"][label])};
    for row in entries{
     let key=if s(&row[2]).is_empty(){s(&row[0])}else{s(&row[2])};
     if !unique.insert(key){continue}
     for name in s(&row[1]).split(" / ").filter(|t|!t.is_empty()){*artists.entry(name).or_insert(0)+=1}
     if !s(&row[5]).is_empty(){*albums.entry(s(&row[5])).or_insert(0)+=1}
     if selection.len()<8{selection.push(row)}
    }
   }
   let rank=|m:HashMap<&str,i32>|{let mut v:Vec<_>=m.into_iter().collect();v.sort_by_key(|(k,n)|(-*n,*k));v.into_iter().take(6).map(|v|json!(v)).collect::<Vec<_>>()};
   let ar=rank(artists);let al=rank(albums);
   let n=unique.len();let total=num(&report["unique"])as i32;
   if n>0{
    let mut card=self.book_card(0.,y,w,194.,"收藏与收听").child(self.caption(122.,23.,w-152.,format!("去重后 {n} 首 · 与本机时长分开统计")));
    let size=((w-50.-7.*10.)/8.).min(105.);
    for (i,row) in selection.iter().enumerate(){
     let id=s(&row[2]);let x=25.+i as f32*(size+10.);
     let pic=self.book_state.photos.get(id).or_else(||self.browser.tiles.get(id));
     if let Some(pic)=pic{
       card=card.child(img(pic.clone()).absolute().left(px(x)).top(px(66.)).size(px(size)).rounded(px(10.)).object_fit(ObjectFit::Cover))
     }else{
       card=card.child(r(x,66.,size,size).rounded(px(10.)).bg(alpha(self.book_color(),0.13)).child(line(6.,size*0.5-10.,size-12.,20.,13.,540.,s(&row[0]).to_owned()).text_center()));
     }
    }
    page=page.child(card);y+=208.;
   }
   let chart_ok=total>=5&&num(&report["plays"])>=10.;
   let h=if chart_ok{407.}else{285.};
   let mut left=self.book_card(0.,y,half,h,"音乐画像");
   if chart_ok{
    let mut scores:[f32;6]=std::array::from_fn(|i|num(&report["scores"][i]));
    scores[2]=1.-total as f32/num(&report["plays"]).max(1.);
    left=left.child(self.radar_plot(half,scores));
    (left,_,_)=self.paragraph(left,25.,334.,half-50.,"探索按首次听到的歌曲占比计算，重听按重复播放占比计算，集中度取最常听歌手的播放占比。",13.,410.,22.,3,self.subtext(),win);
   }else{
    left=left.child(self.caption(25.,63.,half-50.,format!("当前明细 {total} 首，累计 5 首和 10 次播放后显示雷达图。")))
     .child(self.book_chip(25.,109.,140.,"查看听歌报告",true,json!(["open","report"]),c))
   }
   let bpm=num(&report["bpm"])as i32;
   let mut right=self.book_card(half+14.,y,half,h,"听感与节奏")
    .child(line(25.,62.,half-50.,46.,if bpm>0{30.}else{22.},695.,if bpm>0{format!("{bpm} BPM")}else{"节奏样本积累中".into()}))
    .child(self.caption(25.,119.,half-50.,if bpm>0{format!("约 {} 首可辨识低频节拍，仅为速度估算。",num(&report["samples"])as usize)}else{"开启波形或律动后，鼓点清晰的歌曲可参与估算。".into()}))
    .child(line(25.,144.,half-50.,28.,18.,690.,"封面色谱"));
   if let Some(pic)=&self.active_deck().stripe{
    right=right.child(img(pic.clone()).absolute().left(px(25.)).top(px(185.)).w(px(half-50.)).h(px((h-205.).min(104.))).rounded(px(6.)).object_fit(ObjectFit::Fill))
   }else{right=right.child(self.caption(25.,188.,half-50.,"有带封面的收听记录后生成"))}
   page=page.child(left).child(right);y+=h+14.;
   for (a,b,u,v) in [("歌词语言 · 估算","发行年代 · 已载入的网易云曲目",arr(&report["languages"]),arr(&online["years"])),("风格线索 · 歌单标签","网易云样本 · 歌手出现次数",arr(&online["tags"]),ar.as_slice())]{
    let ht=86.+44.*u.len().max(v.len()).clamp(1,6)as f32;
    page=page.child(self.rankings(0.,y,half,ht,a,u,false)).child(self.rankings(half+14.,y,half,ht,b,v,false));y+=ht+14.;
   }
   if !arr(&report["genres"]).is_empty()||!arr(&report["artistSeconds"]).is_empty(){
    let u=arr(&report["genres"]);let v=arr(&report["artistSeconds"]);
    let ht=86.+44.*u.len().max(v.len()).clamp(1,6)as f32;
    page=page.child(self.rankings(0.,y,half,ht,"本机流派 · 有效收听",u,false)).child(self.rankings(half+14.,y,half,ht,"本机歌手 · 累计时长",v,true));y+=ht+14.;
   }
   let h=(87.+44.*al.len()as f32).max(200.);
   let common=arr(&report["ids"]).iter().filter(|id|unique.contains(s(id))).count();
   let mut comparison=self.book_card(half+14.,y,half,h,"在本机与网易云之间");
   let summary=if n>0{format!("载入的 {n} 首中，有 {common} 首也在这里听过。仅按网易云歌曲 ID 匹配。")}else{"在网易云页载入排行或最近曲目，或导入本地清单后比较。".into()};
   (comparison,_,_)=self.paragraph(comparison,25.,65.,half-50.,&summary,13.,430.,22.,3,self.subtext(),win);
   comparison=comparison.child(self.caption(25.,138.,half-50.,format!("本期首次记录 {} 首，之前听过 {} 首。",num(&report["explore"])as i32,total-num(&report["explore"])as i32)));
   page=page.child(self.rankings(0.,y,half,h,"网易云样本 · 专辑出现次数",&al,false)).child(comparison);
   (page,y+h)
 }
}

