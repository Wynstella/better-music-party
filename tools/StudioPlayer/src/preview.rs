//! A self-contained, opt-in rendering harness for --bench. No live-room calls.
//! Each frame is acknowledged before the next action can be requested.
use super::*;
#[derive(Default)]
pub struct Preview {
 pub enabled:bool,pub index:usize,pub pos:Option<f32>,pub pointer:Option<(f32,f32)>,
 pub clock:Option<f32>,pub ready_at:Option<Instant>,pub epoch:usize,
}
impl Player{
 pub fn reference_tick(&mut self,w:&mut Window,c:&mut Context<Self>){
  if self.born.elapsed().as_secs()>210 {c.quit();return}
  if let Some(ready)=self.ui.preview.ready_at{
   if ready<Instant::now() {
     self.ui.preview.ready_at=None;
     let f=&self.ui.preview;
     let _=fs::write(format!("testdata/frame-{}.json",f.index),json!({
       "view":self.tab,"pos":f.pos,"t":self.ui.now,"capsule":self.ui.capsule.value(),
       "list":self.visible.len(),"fade":self.fade,"stage":self.ui.stage.moving,
       "motion":!s(&self.data["clip"]).is_empty(),"epoch":f.epoch
     }).to_string());self.ui.preview.index+=1;
   }
   return
  }
  if !self.data["art"].is_string()||self.data["paused"]!=false{return}
  if self.ui.preview.index==0 && self.data.get("palette").is_none(){return}
  let Ok(bytes)=fs::read(format!("testdata/action-{}.json",self.ui.preview.index))else{return};
  let Ok(cmd)=serde_json::from_slice::<V>(&bytes)else{return};
  if cmd["quit"]==true{c.quit();return}
  if cmd["size"].is_array(){w.resize(size(px(num(&cmd["size"][0])),px(num(&cmd["size"][1]))))}
  if cmd.get("time").is_some(){self.ui.preview.pos=cmd["time"].as_f64().map(|x|x as f32)}
  if let Some(v)=cmd.get("clock"){self.ui.preview.clock=v.as_f64().map(|x|x as f32)}
  if let Some(v)=cmd.get("pointer"){
    self.ui.preview.pointer=Some((num(&v[0]),num(&v[1])));
  }
  if let Some(d)=cmd["prefs"].as_object(){for (k,v) in d{self.data["prefs"][k]=v.clone()}}
  if let Some(v)=cmd.get("notice"){self.receive(json!({"requestCard":v}))}
  if let Some(d)=cmd["fixture"].as_object(){for (k,v) in d{self.data[k]=v.clone()}self.filter()}
  if let Some(tab)=cmd["open"].as_str(){self.open(tab,w,c)}
  if let Some(kind)=cmd["detail"].as_str(){
    let id=s(&self.data["current"]).to_owned();self.subpage(kind,&id,w,c);
  }
  if cmd["action"].is_array(){
   let a=cmd["action"].clone();
   if matches!(s(&a[0]),"hub"|"desk"|"period"|"cloud_section"|"day"|"skin"|"close"|"back"|"albums"|"section"|"expand"|"multi"|"open"|"report"|"party_tab"|"next"|"prev"|"mark"|"search"|"detail"){self.action(a,w,c)}
  }
  if let Some(v)=cmd["scroll"].as_f64(){self.scroll=v as f32}
  if let Some(v)=cmd["hover"].as_u64(){self.browser.hover=Some((v as usize,Instant::now()))}
  if let Some(x)=self.ui.preview.pointer && self.shown {self.anchor=x;}
  self.ui.preview.ready_at=Some(Instant::now()+Duration::from_millis(cmd["wait"].as_u64().unwrap_or(650)));
  self.ui.preview.epoch+=1;
 }
}

