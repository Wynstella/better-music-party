use super::*;
use design::*;
use stage::Layout;
impl Player {
 pub fn workspace(&self,x:f32,y:f32,c:&mut Context<Self>)->Div{
  let [_,_,w,h]=self.frame_rect();
  let muted=self.subtext();let accent=self.sheet_accent();
  let rail=234.;let wide=w-242.;
  let section=s(&self.data["desk"]["key"]);
  let root=self.frame_base(x,y,w,h,26.).child(self.shared_rail(section,h,c));
  let d=&self.data["desk"];
  let mut page=r(rail,6.,wide,h-14.).rounded(px(18.)).bg(self.wash()).overflow_hidden()
    .child(line(24.,13.,wide-90.,42.,23.,720.,s(&d["title"]).to_owned()))
    .child(press(wide-48.,14.,34.,34.,json!(["close"]),c).rounded_full().hover(|b|b.bg(rgba(0x80808024))).child(line(0.,0.,34.,34.,23.,400.,"×").text_center()));
  let item=&self.data["current"];
  let track=self.map.get(s(item)).unwrap_or(&V::Null);
  let banner=(h*0.205).min(122.);
  let art=banner-24.;
  let mut hero=r(20.,64.,wide-40.,banner).rounded(px(15.)).bg(alpha(accent,0.085))
    .child(img(self.art.clone()).absolute().left(px(12.)).top(px(12.)).size(px(art)).rounded(px(10.)).object_fit(ObjectFit::Cover))
    .child(line(art+30.,banner*0.5-33.,wide-art-90.,30.,19.,690.,s(&track["name"]).to_owned()))
    .child(line(art+30.,banner*0.5-3.,wide-art-90.,23.,13.,500.,s(&track["artist"]).to_owned()).text_color(rgb(muted)));
  let mut desc=s(&d["subtitle"]).to_owned();
  if section=="room" && self.data["roomJoined"]==true{
   desc=format!("{}    ·    漂移 P95   {:.0} ms",s(&self.data["roomStatus"]),num(&self.data["roomStats"]["drift"]["p95Ms"]));
  }
  if section=="sync"{
   let t=self.pos()+num(&self.data["offset"])+num(&self.data["trackOffset"]);
   let lines=arr(&self.data["lines"]);let idx=lines.partition_point(|v|num(&v[0])<=t);
   if idx>0{desc=format!("{}    {}",clock(t),s(&lines[idx-1][1]));}
  }
  hero=hero.child(line(art+30.,banner*0.5+18.,wide-art-90.,22.,12.,560.,desc).text_color(rgb(accent)));
  if section=="mix"{
   let bands:Vec<_>=arr(&d["bands"]).iter().map(|v|num(v).clamp(-24.,12.)).collect();
   let bh=banner;let bw=wide-40.;let step=(bw-54.)/9.;let axis=bh*0.44;
   let selected=num(&d["selected"])as usize;
   hero=r(20.,64.,bw,banner).rounded(px(14.)).bg(alpha(accent,0.07));
   for j in -1..=1{hero=hero.child(r(16.,axis+j as f32*bh*0.26,bw-32.,1.).bg(alpha(accent,0.15)))}
   let points=bands.clone();
   hero=hero.child(canvas(|_,_,_|(),move|bounds,_,win,_|{
     let mut path=PathBuilder::stroke(px(2.));
     for (j,v) in points.iter().enumerate(){
      let point=point(bounds.origin.x+px(27.+step*j as f32),bounds.origin.y+px(axis-v*bh/48.));
      if j==0{path.move_to(point)}else{path.line_to(point)}
     }
     if let Ok(p)=path.build(){win.paint_path(p,alpha(accent,0.95))}
   }).size_full());
   for (j,hz) in ["31","62","125","250","500","1k","2k","4k","8k","16k"].iter().enumerate(){
    let val=bands.get(j).copied().unwrap_or(0.);let x0=27.+j as f32*step;
    let y0=axis-val*bh/48.;
    hero=hero.child(press(x0-20.,0.,40.,bh,json!(["desk",null,"choose",j]),c).rounded(px(10.)).hover(|v|v.bg(rgba(0x88888816)))
      .child(r(14.,y0-6.,12.,12.).rounded_full().bg(if j==selected{rgb(accent)}else{rgb(if self.dark(){0x213038}else{0xffffff})}).border_2().border_color(rgb(accent)))
      .child(line(0.,bh-23.,40.,20.,12.,560.,hz.to_string()).text_center()));
   }
  }
  page=page.child(hero);
  let rows=arr(&d["rows"]);let height=(h-banner-110.)/rows.len().max(1) as f32;
  for (i,row) in rows.iter().enumerate(){
   let hh=height.min(85.);let buttons=arr(&row[2]);let bw=((wide*0.53)/buttons.len().max(1)as f32).min(107.);
   let left=wide-48.-bw*buttons.len()as f32;
   let mut rowdiv=r(24.,77.+banner+i as f32*hh,wide-48.,hh).border_b_1().border_color(self.faint())
     .child(line(0.,hh*0.5-20.,left-6.,23.,14.,620.,s(&row[0]).to_owned()))
     .child(line(0.,hh*0.5+2.,left-6.,18.,12.,420.,s(&row[1]).to_owned()).text_color(rgb(muted)));
   for(j,b)in buttons.iter().enumerate(){
    rowdiv=rowdiv.child(self.chip(left+bw*j as f32,hh*0.5-15.,bw-4.,30.,s(&b[0]).to_owned(),b[2]==true,b[1].clone(),c));
   }
   page=page.child(rowdiv)
  }
  root.child(self.view_transition(page))
 }
 pub fn reminders(&self,g:Layout,pos:f32,dur:f32)->Div{
  let mut layer=r(0.,0.,g.w,g.h);let d=&self.data;
  let age=self.ui.now-num(&d["requestTime"]);
  let reduced=d["prefs"]["reduced"]==true;
  let remaining=dur-pos;
  let mut cards=vec![];
  let next=if d["roomJoined"]==true{&d["nextCard"]}else if d["mode"]==1||d["stopAfter"]==true{&V::Null}else{
    let q=arr(&d["queue"]);let i=num(&d["cursor"])as usize+if d["mode"]==2{0}else{1};
    q.get(i%q.len().max(1)).and_then(|id|self.map.get(s(id))).unwrap_or(&V::Null)
  };
  if remaining>0.&&remaining<=5.&&d["paused"]==false&&d["loading"]!=true&&d["stalled"]!=true&&self.drag.is_none()&&!s(&next["name"]).is_empty(){
   cards.push((next,"下一首".to_owned(),(5.-remaining)/0.38))
  }
  let req=&d["requestCard"];
  let mut list=self.ui.notices.iter().map(|(item,at)|(item,self.ui.now-*at)).collect::<Vec<_>>();
  if list.is_empty()&&age<4.8&&!s(&req["name"]).is_empty(){list.push((req,age))}
  let shift=if reduced{1.}else{ease((age/0.31).clamp(0.,1.))};
  let mut requests=Vec::new();
  for(item,dt) in list{
    if dt>=4.8{continue}
    let by=s(&item["by"]);let label=if by.is_empty(){"已加入待播".into()}else{format!("{by} 点了")};
    requests.push((item,label,(dt/0.36).min((4.8-dt)/0.3)));
  }
  let n=requests.len();requests.extend(cards);
  let width=(g.w*0.183).clamp(188.,244.);
  for(i,(card,label,t))in requests.into_iter().enumerate(){
   let a=if reduced{1.}else{ease(t.clamp(0.,1.))};
   let departing=if i<n&&!reduced{(1.-a)*9.}else{0.};
   let shift_x=if i>0{1.-shift}else{0.};
   let x=if i==n&&n>0{g.w-g.edge-width}else{g.edge+(width+9.)*(i as f32-shift_x)};
   let mut cardbox=self.pill(x-departing,g.h-143.+14.*(1.-a),width,65.).rounded(px(17.)).opacity(a)
    .child(line(63.,5.,width-76.,17.,11.,650.,label).text_color(rgb(self.sheet_accent())))
    .child(line(63.,21.,width-76.,22.,14.,700.,s(&card["name"]).to_owned()))
    .child(line(63.,42.,width-76.,17.,11.,470.,s(&card["artist"]).to_owned()).text_color(rgb(self.subtext())));
   if let Some(pic)=self.browser.tiles.get(s(&card["id"])){
    cardbox=cardbox.child(img(pic.clone()).absolute().left(px(8.)).top(px(9.)).size(px(46.)).rounded(px(9.)).object_fit(ObjectFit::Cover))
   }else{cardbox=cardbox.child(line(9.,10.,44.,44.,21.,500.,"♫").text_center().rounded(px(9.)).bg(self.wash()))}
   layer=layer.child(cardbox)
  }
  layer
 }
}
