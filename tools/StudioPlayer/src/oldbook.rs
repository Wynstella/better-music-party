use super::*;
fn duration(n:f32)->String{if n>=3600.{format!("{:.1} 小时",n/3600.)}else if n>=60.{format!("{} 分钟",(n/60.) as i32)}else{format!("{} 秒",n as i32)}}
impl Player{
 pub(super) fn accent(&self)->u32{self.tone()}
 pub(super) fn shell(&self,x:f32,y:f32)->Div{
  let dark=self.data["prefs"]["dark"]==true;
  glass(x,y,896.,548.).occlude().bg(self.frosting(if dark{0x182637}else{0xffffff},if dark{0.6}else{0.22},10.,0.65,1.08)).text_color(rgb(if dark{0xf6f2ff}else{0x1e3044})).border_color(rgba(0xffffff50))
   .child(img(self.bg.clone()).object_fit(ObjectFit::Cover).absolute().size_full().rounded(px(25.)).opacity(if dark{0.055}else{0.18}))
 }
 pub(super) fn book(&self,x:f32,y:f32,c:&mut Context<Self>)->Div{
  let rep=&self.data["report"];let period=s(&rep["period"]);let mut panel=self.archive_nav(self.shell(x,y),c);
  for(i,(k,t))in [("month","本月"),("year","今年"),("all","全部")].iter().enumerate(){
    panel=panel.child(btn(561.+i as f32*82.,21.,74.,33.,*t,json!(["report",k]),c).bg(rgba(if period==*k{0x8070bc65}else{0xffffff22})))
  }
  let mut heat=r(30.,77.,836.,152.).rounded(px(18.)).bg(rgba(0xffffff3f)).child(text(22.,17.,200.,15.,"听歌日历  ·  近 16 周").font_weight(FontWeight::SEMIBOLD));
  for(i,v)in arr(&rep["heat"]).iter().enumerate(){
    let secs=num(v);let color=if secs>0.{(self.accent()<<8)+(86.+169.*(secs/3600.).min(1.))as u32}else{0x7f739029};
    heat=heat.child(r(22.+(i/7)as f32*20.,46.+(i%7)as f32*14.,17.,11.).rounded(px(3.)).bg(rgba(color)))
  }
  for (i,(t,v))in [("收听时长",duration(num(&rep["total"]))),("听过的歌",format!("{} 首",num(&rep["unique"]) as usize)),("活跃天数",format!("{} 天",num(&rep["days"])as usize))].iter().enumerate(){
   let x=369.+i as f32*155.;heat=heat.child(text(x,44.,142.,14.,*t).opacity(0.71)).child(text(x,75.,145.,21.,v.clone()).font_weight(FontWeight::BOLD))
  }
  panel=panel.child(heat);
  for(i,(k,t))in [("songs","常听歌曲"),("artists","常听歌手")].iter().enumerate(){
   let mut col=r(30.+i as f32*425.,242.,411.,236.).rounded(px(18.)).bg(rgba(0xffffff40)).child(text(20.,15.,220.,18.,*t).font_weight(FontWeight::BOLD));
   if arr(&rep[*k]).is_empty(){col=col.child(text(20.,84.,370.,14.,"在独立版播放后，这里会显示你的排行").opacity(0.65))}
   for(j,v)in arr(&rep[*k]).iter().enumerate(){
    let yy=55.+j as f32*34.;col=col.child(text(20.,yy,275.,14.,format!("0{}    {}",j+1,s(&v[0])))).child(text(293.,yy,99.,13.,duration(num(&v[2-i]))).text_right().opacity(0.69))
   }
   panel=panel.child(col)
  }
  panel.child(text(34.,498.,810.,13.,"只统计这台电脑独立版的有效播放时间  ·  按北京时间归档").opacity(0.7))
 }
}