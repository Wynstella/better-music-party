//! Stage layout is computed once per track/viewport/font change. Long timed
//! lines keep their byte ranges when wrapped, so timing survives line breaks.
use super::*;
use crate::{design::*,stage::Layout};
use std::ops::Range;
use unicode_segmentation::UnicodeSegmentation;
pub fn wrap(w:&Window,t:&str,z:f32,width:f32,font:Font,limit:usize)->Vec<Range<usize>>{
 let mut rows=Vec::new();
 let mut base=0;
 for paragraph in t.split('\n'){
  if !paragraph.is_empty() {
   let shape=measure(w,paragraph,z,font.clone());
   let mut first=0;let mut word=0;
   let at=|i:usize|f32::from(shape.x_for_index(i));
   for (i,ch) in paragraph.grapheme_indices(true){
    let end=i+ch.len();
    let ascii=ch.chars().all(|x|x.is_ascii_alphanumeric()||"'’-".contains(x));
    let forbidden="、，。!?？！：；）》」…,.\"".contains(ch);
    if !ascii && !forbidden && !ch.trim().is_empty(){word=i}
    if i>first && at(end)-at(first)>width && !ch.trim().is_empty(){
      let stop=if word>first && word<=i{word}else{i};
      rows.push(base+first..base+stop);
      if rows.len()==limit{return rows}
      first=stop;
      if first<i&&at(end)-at(first)>width {rows.push(base+first..base+i);first=i;if rows.len()==limit{return rows}}
    }
    if ch.trim().is_empty(){word=end}
   }
   if first<paragraph.len(){rows.push(base+first..base+paragraph.len());if rows.len()==limit{return rows}}
  }
  base+=paragraph.len()+1;
 }
 rows
}

#[derive(Clone,Copy)]
struct WordSpan{
 word_index:usize,
 x_start:f32,
 x_end:f32,
 y_top:f32,
 y_bottom:f32,
 start_t:f32,
 end_t:f32,
 max_t:f32,
}
#[derive(Clone,Copy)]
struct WordDrag{
 line_index:usize,
 word_index:usize,
 origin_x:f32,
 origin_time:f32,
 cur_time:f32,
 lo:f32,
 hi:f32,
 sec_per_px:f32,
}
struct Row{
 top:f32,h:f32,column:usize,main:Vec<Range<usize>>,other:Vec<Range<usize>>,phonetic:Vec<Range<usize>>,
 is_bg:bool,side:i8,agent:String,end:Option<f32>,main_sz:f32,sec_sz:f32,phon_sz:f32,py:f32,indent:f32,
}
impl Row{fn center(&self)->f32{self.top+self.h*0.5}}
#[derive(Default)]
pub struct Rail{
 signature:[i32;8],rows:Vec<Row>,offset:f32,velocity:f32,target:f32,active:usize,prior:usize,
 last:f32,changed:f32,manual_until:f32,tracking:Option<(f32,f32)>,pub moving:bool,
 hot_line:Option<usize>,hot_words:Vec<WordSpan>,word_drag:Option<WordDrag>,
}
impl Rail{
 pub fn reset(&mut self){
  self.signature=[-1;8];self.tracking=None;self.manual_until=0.;self.last=0.;
  self.hot_line=None;self.hot_words.clear();self.word_drag=None;
 }
 fn update(&mut self,t:f32,focus:usize,h:f32,instant:bool,follow:Option<f32>,auto_follow:bool){
  let anchor=follow.unwrap_or_else(||(h*0.42-self.rows[focus].center()).max(-self.rows[focus].top+4.-(h-self.rows[focus].h-8.).max(0.)));
  let (min_y,max_y)=match (self.rows.iter().find(|r|r.h>0.),self.rows.iter().rfind(|r|r.h>0.)){
   (Some(a),Some(b))=>(h*0.42-b.center(),h*0.42-a.center()),
   _=>(-0.,0.),
  };
  let clamped_anchor=anchor.clamp(min_y.min(max_y),max_y.max(min_y));
  if self.last==0.||(auto_follow&&instant&&self.manual_until<t&&self.tracking.is_none()){
    self.active=focus;self.prior=focus;self.offset=clamped_anchor;self.target=clamped_anchor;self.velocity=0.;self.changed=t-1.;
  }
  if focus!=self.active{self.prior=self.active;self.changed=t;self.active=focus}
  if auto_follow && self.manual_until<t && self.tracking.is_none(){self.target=clamped_anchor;}
  else{self.target=self.target.clamp(min_y.min(max_y),max_y.max(min_y));}
  if (self.target-self.offset).abs()>h*1.3{
    self.offset=self.target+(self.offset-self.target).signum()*h;self.velocity=0.;
  }
  let mut left=(t-self.last).clamp(0.,0.11);self.last=t;
  while left>0. {
   let dt=left.min(1./120.);
   self.velocity+=((self.target-self.offset)*142.-self.velocity*28.)*dt;
   self.offset+=self.velocity*dt;left-=dt;
  }
  self.moving=(auto_follow&&self.manual_until>t)||(self.target-self.offset).abs()>0.06||self.velocity.abs()>0.15||t-self.changed<0.5;
  if !self.moving{self.offset=self.target;self.velocity=0.}
 }
 fn browse(&mut self,t:f32,h:f32,y:f32){
  if let (Some(a),Some(b))=(self.rows.iter().find(|r|r.h>0.),self.rows.iter().rfind(|r|r.h>0.)){
    self.target=y.clamp(h*0.42-b.center(),h*0.42-a.center());self.manual_until=t+2.8;self.moving=true;
  }
 }
 pub fn drag(&mut self,t:f32,h:f32,y:f32)->bool{
  if self.word_drag.is_some(){return false}
  if let Some((origin,start))=self.tracking && (origin-y).abs()>4.{
   self.browse(t,h,start+y-origin);return true
  }
  false
 }
 pub fn release(&mut self){self.tracking=None;}
 fn is_word_dragging(&self)->bool{self.word_drag.is_some()}
 fn start_word_drag(&mut self,line_index:usize,mx:f32,my:f32)->bool{
  if self.hot_line!=Some(line_index)||self.hot_words.is_empty(){return false}
  let mut best:Option<(f32,&WordSpan,bool)>=None;
  for span in &self.hot_words{
   let dy=if my<span.y_top{span.y_top-my}else if my>span.y_bottom{my-span.y_bottom}else{0.};
   if dy>12.{continue}
   let dx=if mx<span.x_start{span.x_start-mx}else if mx>span.x_end{mx-span.x_end}else{0.};
   let near_left=span.word_index>0 && mx>=span.x_start-6. && (mx-span.x_start).abs()<(span.x_end-mx).abs() && (mx-span.x_start).abs()<=7.;
   let score=dy*4.+dx;
   let better=match best{None=>true,Some((b,..))=>score<b};
   if better{best=Some((score,span,near_left))}
  }
  let Some((_,chosen,near_left))=best else{return false};
  let target_idx=if near_left{chosen.word_index-1}else{chosen.word_index};
  let Some(span)=self.hot_words.iter().find(|w|w.word_index==target_idx).or(Some(chosen))else{return false};
  let lo=span.start_t+0.02;
  let hi=if span.max_t.is_finite(){span.max_t.max(lo)}else{span.start_t+30.};
  let sec_per_px=if span.max_t.is_finite(){
   let px_w=(span.x_end-span.x_start).max(18.);
   let dur=(span.end_t-span.start_t).max(0.05);
   (dur/px_w).clamp(0.002,0.015)
  }else{0.005};
  self.tracking=None;
  self.word_drag=Some(WordDrag{
   line_index,word_index:span.word_index,origin_x:mx,origin_time:span.end_t,cur_time:span.end_t,lo,hi,sec_per_px,
  });
  true
 }
 fn move_word_drag(&mut self,mx:f32){
  if let Some(d)=&mut self.word_drag{
   d.cur_time=(d.origin_time+(mx-d.origin_x)*d.sec_per_px).clamp(d.lo,d.hi);
  }
 }
}
impl Player{
 fn finish_word_drag(&mut self)->bool{
  let Some(d)=self.ui.stage.word_drag.take()else{return false};
  let t=(d.cur_time*1000.).round()/1000.;
  if (t-d.origin_time).abs()>=0.002{
   if let Some(words)=self.data.get_mut("lines").and_then(|v|v.get_mut(d.line_index)).and_then(|r|r.get_mut(4)).and_then(|w|w.as_array_mut()){
    apply_boundary_edit(words,d.word_index,t);
   }
   self.send(json!(["desk",null,"boundary",[d.line_index,d.word_index,t]]));
  }
  true
 }
}
fn apply_boundary_edit(words:&mut [V],word_index:usize,new_time:f32){
 let min_dur=0.02_f32;
 if word_index>=words.len(){return}
 let cur_start=num(&words[word_index][0]);
 let lo=cur_start+min_dur;
 if word_index+1<words.len(){
  let nxt_start=num(&words[word_index+1][0]);
  let nxt_dur=num(&words[word_index+1][1]);
  let nxt_end=nxt_start+nxt_dur;
  let hi=(nxt_end-min_dur).max(lo);
  let t=new_time.clamp(lo,hi);
  let cur_end=cur_start+num(&words[word_index][1]);
  let was_adjacent=(nxt_start-cur_end).abs()<0.002;
  let new_cur_dur=((t-cur_start).max(min_dur)*10000.).round()/10000.;
  words[word_index][1]=json!(new_cur_dur);
  if was_adjacent||t>nxt_start{
   let t_round=(t*10000.).round()/10000.;
   let new_nxt_dur=((nxt_end-t_round).max(min_dur)*10000.).round()/10000.;
   words[word_index+1][0]=json!(t_round);
   words[word_index+1][1]=json!(new_nxt_dur);
  }
 }else{
  let t=new_time.max(lo);
  let new_cur_dur=((t-cur_start).max(min_dur)*10000.).round()/10000.;
  words[word_index][1]=json!(new_cur_dur);
 }
}
fn visuals(distance:i32,pre:bool)->(f32,f32,f32){
 if distance==0{return if pre{(0.74,0.985,0.)}else{(1.,1.,0.)}}
 let n=distance.abs();
 let opacity=if distance<0{(0.52*0.68_f32.powi(n-1)).max(0.14)}else{(0.64*0.72_f32.powi(n-1)).max(0.18)};
 (opacity,(1.-n as f32*0.032).max(0.86),(n as f32*0.72).min(3.2))
}
fn lit_progress(syllables:&[V],time:f32,text:&str,run:&Range<usize>,shape:&ShapedLine,full:&ShapedLine)->(f32,f32){
 let mut start=0;let mut filled=0.;let mut glow=0.;
 let get=|n|f32::from(shape.x_for_index(n));
 for syllable in syllables{
   let end=start+s(&syllable[2]).len();
   if start>=run.end{break}
   if end>text.len(){break}
   if end>run.start{
     let elapsed=time-num(&syllable[0]);let dur=num(&syllable[1]).max(0.001);
     let q=(elapsed/dur).clamp(0.,1.);
     let span=|a,b|f32::from(full.x_for_index(b)-full.x_for_index(a)).abs();
     let total=span(start,end).max(0.01);
     let before=span(start,start.max(run.start));
     let here=span(start.max(run.start),end.min(run.end)).max(0.01);
     let p=((q*total-before)/here).clamp(0.,1.);
     let x0=get(start.saturating_sub(run.start));
     let x1=get(end.min(run.end)-run.start);
     if elapsed>=0.{
       filled=lerp(x0,x1,p);
       glow=if elapsed<dur{0.45+0.55*(std::f32::consts::PI*p).sin()}else{(1.-(elapsed-dur)/0.38).max(0.)};
     }
     if q<1.{break}
   }
   start=end;
 }
 (filled,glow)
}
fn track_info<'a>(data:&'a V,row:&'a V,idx:usize)->(bool,&'a str,Option<f32>,Option<i8>){
 let meta=if row.get(5).is_some_and(|v|!v.is_null()){&row[5]}
   else if let Some(m)=data["lineMeta"].get(idx).filter(|v|!v.is_null()){m}
   else if let Some(m)=data["tracks"].get(idx).filter(|v|!v.is_null()){m}
   else{&V::Null};
 let (mut is_bg,mut agent,mut end,mut side)=(false,"",None,None);
 if meta.is_object(){
  let role=s(&meta["role"]);
  is_bg=role.eq_ignore_ascii_case("bg")||role.eq_ignore_ascii_case("x-bg")||meta["bg"]==true;
  agent=s(&meta["agent"]);
  end=meta["end"].as_f64().map(|v|v as f32);
  side=match s(&meta["side"]){ "right"=>Some(1),"center"=>Some(0),"left"=>Some(-1),_=>None };
 }else if let Some(tag)=meta.as_str(){
  if tag.eq_ignore_ascii_case("bg")||tag.eq_ignore_ascii_case("x-bg"){is_bg=true}else{agent=tag}
 }
 if end.is_none(){
  end=arr(&row[4]).last().map(|a|num(&a[0])+num(&a[1]));
 }
 (is_bg,agent,end,side)
}
fn is_shared_agent(agent:&str)->bool{
 matches!(agent.to_ascii_lowercase().as_str(),"all"|"both"|"duet"|"chorus")
}
fn is_generic_agent(agent:&str)->bool{
 agent.is_empty()||(agent.starts_with('v')&&agent[1..].chars().all(|c|c.is_ascii_digit()))
}
fn has_inst_hint(text:&str)->bool{
 let low=text.to_ascii_lowercase();
 text.contains("纯音乐")||text.contains("伴奏")||low.contains("instrumental")||low.contains("off vocal")||low.contains("karaoke")||low.contains("backing track")||low.contains("inst.")
}
fn state_card(g:Layout,accent:u32,fg:u32,badge:&str,heading:&str,detail:&str)->Div{
 let mut card=r(32.,g.lh*0.36,g.column-48.,96.);
 if !badge.is_empty(){
  card=card.child(r(0.,0.,76.,24.).rounded_full().bg(alpha(accent,0.14)).border_1().border_color(alpha(accent,0.28))
   .child(line(0.,0.,76.,24.,12.,640.,badge.to_owned()).text_center().text_color(rgb(accent))));
 }
 let y0=if badge.is_empty(){10.}else{32.};
 card=card.child(line(0.,y0,g.column-48.,34.,22.,620.,heading.to_owned()).text_color(rgb(fg)).opacity(0.68));
 if !detail.is_empty(){
  card=card.child(line(0.,y0+36.,g.column-48.,22.,13.,450.,detail.to_owned()).text_color(rgb(fg)).opacity(0.46));
 }
 card
}
impl Player{
 pub fn words(&mut self,g:Layout,w:&Window,c:&mut Context<Self>,pos:f32)->Div{
  let accent=self.song_ink();let fg=ink(self.dark());let t=self.ui.now;
  let shown=self.shown;let cursor=self.ui.pointer;
  let id=s(&self.data["current"]).to_owned();
  let item=self.map.get(id.as_str()).unwrap_or(&V::Null);
  let title=s(&item["name"]).to_owned();
  let album=s(&item["album"]).to_owned();
  let item_missing=item["missingLyrics"]==true;
  let dur=if self.data["duration"].is_number(){num(&self.data["duration"])}else{num(&item["dur"])};
  let data=&self.data;let prefs=&data["prefs"];let lines=arr(&data["lines"]);
  let time=pos+num(&data["offset"])+num(&data["trackOffset"]);
  let mut stage=r(g.x,g.ly,g.column,g.lh).overflow_hidden();

  let status=s(&data["lyricStatus"]);
  let alt_status=s(&data["lyricsState"]);
  let inst_flag=status=="instrumental"||alt_status=="instrumental"||data["instrumental"]==true;
  let failed_flag=status=="failed"||alt_status=="failed"||status=="error"||data["lyricError"].is_string();
  let single_inst=lines.len()==1&&has_inst_hint(s(&lines[0][1]));

  if lines.is_empty()||inst_flag||single_inst{
    self.ui.stage.hot_line=None;self.ui.stage.hot_words.clear();
    if id.is_empty(){
     return stage.child(state_card(g,accent,fg,"","打开歌单，选一首歌","本地曲库或网易云歌单均可直接播放"))
    }
    if data["loading"]==true{
     return stage.child(state_card(g,accent,fg,"","正在准备播放…",""))
    }
    if inst_flag||single_inst||(has_inst_hint(&title)||has_inst_hint(&album)){
     return stage.child(state_card(g,accent,fg,"纯音乐","纯音乐，请欣赏","当前音轨为纯音乐 / 伴奏，无同步歌词"))
    }
    if failed_flag{
     let msg=s(&data["lyricError"]);
     let sub=if msg.is_empty(){"请检查网络连接，或放置同名 .lrc / .ttml 本地歌词"}else{msg};
     return stage.child(state_card(g,accent,fg,"获取失败","歌词加载失败",sub))
    }
    if data["paused"]==true&&pos==0.&&status!="missing"&&!item_missing{
     return stage.child(state_card(g,accent,fg,"","点击播放，开始收听",""))
    }
    return stage.child(state_card(g,accent,fg,"暂无歌词","暂无同步歌词","可在工作区「歌词与校时」打点，或拖入本地歌词"))
  }

  let scale=(prefs["size"].as_f64().unwrap_or(100.)as f32/100.).clamp(0.75,1.5);
  let quiet=prefs["reduced"]==true;
  let original=prefs["original"]!=false;let trans=prefs["translation"]!=false;let roman=prefs["roman"]==true;
  let show_bg=prefs["bg"]!=false;
  let auto_follow=prefs["follow"]!=false;

  let mut singers:Vec<&str>=Vec::new();
  let mut track_sig=0_i32;
  for (idx,row) in lines.iter().enumerate(){
   let (is_bg,agent,_,side)=track_info(data,row,idx);
   if is_bg{track_sig^=((idx as i32+1)*31).wrapping_add(7);}
   if !agent.is_empty()&&!is_shared_agent(agent)&&!singers.contains(&agent){singers.push(agent);}
   if let Some(sd)=side{track_sig^=((idx as i32+1)*17).wrapping_add(sd as i32+2);}
  }
  let has_duet=singers.len()>=2||lines.iter().enumerate().any(|(idx,row)|track_info(data,row,idx).3.is_some());
  let meta_sig=track_sig^(singers.len() as i32*131);

  let pad=(g.w*0.024).clamp(13.6,36.);let inset=(g.w*0.015).clamp(10.4,16.);
  let py=(g.h*0.01).clamp(7.2,11.52);let gap=(g.h*0.014).clamp(10.4,18.4);
  let width=g.column-2.*(pad+inset);
  let main=(g.w*0.0255).clamp(21.6,38.4)*scale;let second=(g.w*0.0132).clamp(13.44,16.32)*scale;
  let phon=(g.w*0.0115).clamp(12.48,15.04)*scale;

  let state=&mut self.ui.stage;
  let flags=(original as i32)*8+(trans as i32)*4+(roman as i32)*2+(show_bg as i32);
  let signature=[g.w as i32,g.h as i32,lines.len()as i32,(scale*100.)as i32,flags,(g.ly*10.)as i32,meta_sig,if lines.is_empty(){0}else{s(&lines[0][1]).len() as i32}];
  let rebuild=state.signature!=signature;
  if rebuild{
   state.rows.clear();state.signature=signature;state.manual_until=0.;state.hot_words.clear();state.hot_line=None;state.word_drag=None;
   let mut y=0.;
   for (idx,row) in lines.iter().enumerate(){
    let (is_bg,agent,end,explicit_side)=track_info(data,row,idx);
    let side=if let Some(sd)=explicit_side{sd}
      else if has_duet && is_shared_agent(agent){0}
      else if has_duet && !agent.is_empty(){
       if singers.iter().position(|a|*a==agent).is_some_and(|p|p%2==1){1}else{-1}
      }else{-1};
    if is_bg && !show_bg{
     state.rows.push(Row{top:y,h:0.,column:1,main:vec![],other:vec![],phonetic:vec![],is_bg,side,agent:agent.to_owned(),end,main_sz:main,sec_sz:second,phon_sz:phon,py:0.,indent:0.});
     continue
    }
    let translated=trans&&!s(&row[2]).trim().is_empty();let rom=roman&&!s(&row[3]).trim().is_empty();
    let column=if original{1}else if translated{2}else if rom{3}else{1};
    let main_sz=if is_bg{main*0.76}else{main};
    let sec_sz=if is_bg{second*0.88}else{second};
    let phon_sz=if is_bg{phon*0.88}else{phon};
    let row_py=if is_bg{py*0.54}else{py};
    let indent=if is_bg{14.}else{0.};
    let avail=(width-indent).max(60.);
    let a=wrap(w,s(&row[column]),main_sz,avail,ui_font(if is_bg{520.}else{650.}),48);
    let b=if translated&&column!=2{wrap(w,s(&row[2]),sec_sz,avail,ui_font(500.),24)}else{vec![]};
    let p=if rom&&column!=3{wrap(w,s(&row[3]),phon_sz,avail,ui_font(450.),24)}else{vec![]};
    let tag_pad=if has_duet&&!is_bg&&!is_generic_agent(agent){15.}else{0.};
    let h=2.*row_py+tag_pad+main_sz*1.38*a.len().max(1)as f32+sec_sz*1.45*b.len()as f32+phon_sz*1.42*p.len()as f32+
       (if b.is_empty(){0.}else{4.})+(if p.is_empty(){0.}else{4.});
    state.rows.push(Row{top:y,h,column,main:a,other:b,phonetic:p,is_bg,side,agent:agent.to_owned(),end,main_sz,sec_sz,phon_sz,py:row_py,indent});
    y+=h+if is_bg{gap*0.68}else{gap};
   }
  }
  if state.rows.iter().all(|r|r.h<=0.){
   state.hot_line=None;state.hot_words.clear();
   return stage.child(state_card(g,accent,fg,"和声已隐藏","当前歌词仅含和声轨","开启和声显示或切换曲目"))
  }

  let current=lines.partition_point(|row|num(&row[0])<=time);
  let idx=current.saturating_sub(1);
  let active_tail=state.rows[..current.min(state.rows.len())].iter().filter_map(|r|r.end).reduce(f32::max);
  let gap_now=active_tail.is_some_and(|v|current<lines.len()&&num(&lines[current][0])-v>6.&&time>v+0.45);
  let outro=current==lines.len()&&active_tail.is_some_and(|v|time>v+0.6);
  let raw_focus=if gap_now{current}else{idx};
  let focus=if state.rows[raw_focus].h>0.{raw_focus}
   else{(0..=raw_focus).rev().find(|&i|state.rows[i].h>0.).or_else(||(raw_focus..state.rows.len()).find(|&i|state.rows[i].h>0.)).unwrap_or(raw_focus)};
  let pre=current==0||gap_now;

  let jumped=focus.abs_diff(state.active)>3;
  if jumped&&auto_follow{state.manual_until=0.;state.tracking=None;}
  let hot=&state.rows[focus];
  let follow=if auto_follow&&hot.h>g.lh*0.82 && hot.column==1 && !pre && !outro && !arr(&lines[focus][4]).is_empty(){
    let byte=arr(&lines[focus][4]).iter().take_while(|v|num(&v[0])<=time).map(|v|s(&v[2]).len()).sum::<usize>();
    let index=hot.main.partition_point(|range|range.end<byte);
    Some(g.lh*0.42-hot.top-hot.py-(index as f32+0.5)*hot.main_sz*1.38)
  }else{None};
  state.update(t,focus,g.lh,rebuild||quiet||jumped,follow,auto_follow);
  let shift=state.offset;
  let q=if quiet{1.}else{bezier((t-state.changed)/0.46,0.22,1.,0.36,1.)};
  let scroll=state.manual_until>t||!auto_follow;
  let drag_snap=state.word_drag;
  let first=state.rows.partition_point(|row|row.top+row.h+shift< -8.);
  let mut next_hot_words=Vec::new();
  let mut next_hot_line=None;

  for n in first..lines.len(){
   let row=&state.rows[n];
   if row.h<=0.{continue}
   let top=row.top+shift;
   if top>g.lh+10.{break}
   let source=&lines[n];
   let start=num(&source[0]);
   let overlapping=has_duet&&!pre&&!outro&&start<=time&&row.end.is_some_and(|e|time<e);
   let active=(n==focus&&!pre&&!outro)||overlapping;
   let over=!shown && cursor.0>=g.x+pad&&cursor.0<=g.x+g.column-pad&&cursor.1>=g.ly+top&&cursor.1<=g.ly+top+row.h;
   let (oa,sa,ba)=visuals(n as i32-state.prior as i32,pre||outro);
   let (ob,sb,bb)=visuals(n as i32-focus as i32,pre||outro);
   let mut amount=if over{1.}else if scroll{0.84}else{lerp(oa,ob,q)};
   if row.is_bg{amount*=if active{0.82}else{0.66}}
   let zoom=if quiet||over{1.}else{lerp(sa,sb,q)};
   let blur=if quiet||over||scroll{0.}else{lerp(ba,bb,q)};
   let drag_on_line=drag_snap.filter(|d|d.line_index==n);
   let mut cell=r(pad,top,g.column-2.*pad,row.h).rounded(px(14.)).cursor_pointer()
     .opacity(amount).party_focus(blur,g.ly,g.ly+g.lh)
     .on_mouse_down(MouseButton::Left,c.listener(move|p,e:&MouseDownEvent,_,cx|{
       if e.modifiers.alt && p.ui.stage.start_word_drag(n,e.position.x.into(),e.position.y.into()){
        p.ui.scrolled=false;cx.stop_propagation();cx.notify();return
       }
       let rail=&mut p.ui.stage;rail.tracking=Some((e.position.y.into(),rail.offset));p.ui.scrolled=false;cx.stop_propagation()
     }))
     .on_mouse_up(MouseButton::Left,c.listener(move|p,_,_,cx|{
       if p.finish_word_drag(){cx.stop_propagation();cx.notify();return}
       if p.ui.stage.tracking.is_some()&&!p.ui.scrolled{
        p.ui.stage.manual_until=0.;p.send(json!(["seek",(start-num(&p.data["offset"])-num(&p.data["trackOffset"])).max(0.)]));
       }
       p.ui.stage.release();cx.notify()
     }));
   if over||drag_on_line.is_some(){cell=cell.bg(alpha(fg,if drag_on_line.is_some(){0.075}else{0.055}))}

   let voice_accent=if row.side==1{mix(accent,0x5cc8ff,0.28)}else{accent};
   let text=s(&source[row.column]);let raw_timed=arr(&source[4]);
   let mut preview_words;
   let timed:&[V]=if let Some(d)=drag_on_line{
    preview_words=raw_timed.to_vec();
    apply_boundary_edit(&mut preview_words,d.word_index,d.cur_time);
    &preview_words
   }else{raw_timed};
   let has_words=!timed.is_empty()&&row.column==1&&timed.iter().map(|v|s(&v[2])).collect::<String>()==text;
   let synced=(active||drag_on_line.is_some())&&has_words&&prefs["words"]!=false;
   let inactive=mix(fg,voice_accent,0.22);
   let col=if active{mix(inactive,voice_accent,q)}else if !pre&&!outro&&n==state.prior{mix(voice_accent,inactive,q)}else{inactive};
   let mut y=row.py;

   if has_duet&&!row.is_bg&&!is_generic_agent(&row.agent){
    let mut tag=line(inset,y-2.,width,14.,10.5,600.,row.agent.clone()).text_color(rgb(voice_accent)).opacity(if active{0.85}else{0.55});
    tag=match row.side{1=>tag.text_right(),0=>tag.text_center(),_=>tag};
    cell=cell.child(tag);
    y+=15.;
   }else if has_duet&&!row.is_bg{
    let dot_x=match row.side{1=>inset+width-5.,0=>inset+width*0.5-2.5,_=>inset-9.};
    cell=cell.child(r(dot_x,y+row.main_sz*0.55,5.,5.).rounded_full().bg(alpha(voice_accent,if active{0.9}else{0.42})));
   }

   let main_sz=row.main_sz;
   let weight=if row.is_bg{if active{520.}else{440.}}else if active{680.}else{560.};
   let full=synced.then(||measure(w,text,main_sz,ui_font(weight)));
   let track_hits=n==focus&&has_words;
   if track_hits{next_hot_line=Some(n);}

   let mut word_ranges=Vec::new();
   if track_hits{
    let mut wb=0usize;
    for (wj,wv) in timed.iter().enumerate(){
     let wlen=s(&wv[2]).len();
     let ws=num(&wv[0]);let wd=num(&wv[1]).max(0.02);
     let max_t=if wj+1<timed.len(){(num(&timed[wj+1][0])+num(&timed[wj+1][1])-0.02).max(ws+0.02)}else{f32::INFINITY};
     word_ranges.push((wj,wb..wb+wlen,ws,ws+wd,max_t));
     wb+=wlen;
    }
   }

   for range in &row.main{
     let fragment=&text[range.clone()];
     let shape=if synced||track_hits||row.side>=0{Some(measure(w,fragment,main_sz,ui_font(weight)))}else{None};
     let glyph_span=shape.as_ref().map(|sh|(f32::from(sh.width)-fragment.chars().count() as f32*main_sz*0.015).max(1.)).unwrap_or(width);
     let text_dx=match row.side{
      1=>(width-row.indent-glyph_span).max(0.),
      0=>((width-glyph_span)*0.5).max(0.),
      _=>row.indent,
     };
     let layer=||line(text_dx,0.,width+7.,main_sz*1.38,main_sz,weight,fragment.to_string()).text_color(rgb(col)).party_tracking(-main_sz*0.015);
     let mut strip=r(inset,y,width+8.,main_sz*1.38);

     if track_hits && let Some(sh)=shape.as_ref(){
      let scale_x=glyph_span/f32::from(sh.width).max(1.);
      let base_win_x=g.x+pad+inset;
      let row_win_y=g.ly+top+y;
      for &(wj,ref wr,ws,we,max_t) in &word_ranges{
       if wr.end<=range.start||wr.start>=range.end{continue}
       let ls=wr.start.max(range.start)-range.start;
       let le=wr.end.min(range.end)-range.start;
       let x0_local=text_dx+f32::from(sh.x_for_index(ls))*scale_x;
       let x1_local=text_dx+f32::from(sh.x_for_index(le))*scale_x;
       if wr.end<=range.end{
        next_hot_words.push(WordSpan{
         word_index:wj,x_start:base_win_x+x0_local,x_end:base_win_x+x1_local,
         y_top:row_win_y,y_bottom:row_win_y+main_sz*1.38,start_t:ws,end_t:we,max_t,
        });
       }
       if let Some(d)=drag_on_line && d.word_index==wj{
        let w_span=(x1_local-x0_local).max(6.);
        strip=strip.child(r(x0_local,2.,w_span,main_sz*1.3).rounded(px(6.)).bg(alpha(voice_accent,0.18)));
        if wr.end<=range.end{
         strip=strip.child(r(x1_local-1.,1.,2.,main_sz*1.32).rounded_full().bg(rgb(voice_accent)));
         let badge_x=(x1_local-41.).clamp(0.,(width-82.).max(0.));
         let badge_y=if row_win_y-g.ly<22.{main_sz*1.38+2.}else{-19.};
         let dt_ms=(d.cur_time-d.origin_time)*1000.;
         strip=strip.child(r(badge_x,badge_y,82.,18.).rounded_full().bg(rgb(voice_accent))
          .child(line(0.,0.,82.,18.,10.5,640.,format!("{:.2}s ({:+.0}ms)",d.cur_time,dt_ms)).text_center().text_color(white())));
        }
       }
      }
     }

     if let (Some(full),Some(sh))=(full.as_ref(),shape.as_ref()) {
       let (raw,glow)=lit_progress(timed,time,text,range,sh,full);
       let edge=if raw>=f32::from(sh.width)-0.01 {glyph_span+6.}else{raw*glyph_span/f32::from(sh.width).max(1.)};
       let band=4.;
       let x=g.x+pad+inset+text_dx+edge;
       let next=mix(fg,voice_accent,0.49);
       let drawn=r(0.,0.,width+8.,main_sz*1.38).party_sweep(x-band,x.max(x-band+0.002),next,0.527).child(layer());
       if glow>0.03&&!quiet{
         let intensity=if row.is_bg{0.18}else{0.32};
         let glow_layer=r(0.,0.,width+8.,main_sz*1.38).party_sweep(x-band,x.max(x-band+0.002),next,0.11)
           .child(r(0.,0.,width+8.,main_sz*1.38).opacity(glow*intensity).party_focus(3.3,g.ly,g.ly+g.lh).child(layer()));
         strip=strip.child(glow_layer)
       }
       strip=strip.child(drawn);
     }else{strip=strip.child(layer())}
     cell=cell.child(strip);y+=main_sz*1.38;
   }
   for (index,ranges,sz,lh,opacity) in [(2,&row.other,row.sec_sz,1.45,if active{0.88}else{0.72}),(3,&row.phonetic,row.phon_sz,1.42,if active{0.82}else{0.64})]{
     if !ranges.is_empty(){y+=4.}
     for range in ranges{
       let lx=if row.side==-1{inset+row.indent}else{inset};
       let lw=(width-row.indent).max(60.);
       let mut sub=line(lx,y,lw+4.,lh*sz,sz,if active{520.}else{460.},s(&source[index])[range.clone()].to_owned())
        .opacity(opacity).text_color(rgb(if active{mix(fg,voice_accent,if index==2{0.58}else{0.48})}else{inactive}));
       sub=match row.side{1=>sub.text_right(),0=>sub.text_center(),_=>sub};
       cell=cell.child(sub);
       y+=lh*sz;
     }
   }
   stage=stage.child(r(0.,0.,g.column,g.lh).party_transform(zoom,(g.x+pad)*(1.-zoom),(g.ly+top+row.h*0.5)*(1.-zoom)).child(cell))
  }

  self.ui.stage.hot_words=next_hot_words;
  self.ui.stage.hot_line=next_hot_line;

  if pre&&!scroll{
   let row=&self.ui.stage.rows[focus];
   let y=(row.top+shift-28.).max(4.);
   let ix=match row.side{1=>g.column-pad-inset-84.,0=>g.column*0.5-21.,_=>pad+inset};
   for k in 0..3{
     let a=if quiet{1.}else{0.6+0.4*(t*4.-k as f32*0.6).sin()};
     stage=stage.child(r(ix+k as f32*14.,y-a*3.,7.,7.).rounded_full().bg(alpha(accent,a)));
   }
   let rem=(num(&lines[focus][0])-time).max(0.);
   if rem>2.5{
    let tag=if current==0{"前奏"}else{"间奏"};
    stage=stage.child(line(ix+46.,y-8.,92.,20.,11.5,580.,format!("{tag} · {}s",rem.ceil() as i32)).text_color(rgb(accent)).opacity(0.82));
   }
  }else if outro&&!scroll{
   let row=&self.ui.stage.rows[focus];
   let y=(row.top+row.h+shift+14.).clamp(8.,(g.lh-32.).max(8.));
   let label=if dur>time+1.{format!("尾奏 · {}",clock((dur-time).max(0.)))}else{"尾奏 · 即将结束".to_owned()};
   stage=stage.child(r(pad+inset,y,138.,24.).rounded_full().bg(alpha(accent,0.12)).border_1().border_color(alpha(accent,0.22))
    .child(line(0.,0.,138.,24.,11.5,600.,label).text_center().text_color(rgb(accent))));
  }

  if !auto_follow||self.ui.stage.manual_until>t{
   let bx=g.column-pad-166.;let by=g.lh-34.;
   let follow_label=if auto_follow{"跟随: 开"}else{"跟随: 关"};
   stage=stage
    .child(r(bx,by,78.,26.).rounded_full().bg(alpha(fg,0.08)).border_1().border_color(alpha(fg,0.14)).cursor_pointer().hover(|b|b.bg(alpha(fg,0.15)))
     .child(line(0.,0.,78.,26.,11.5,600.,"回到当前").text_center().text_color(rgb(fg)))
     .on_mouse_down(MouseButton::Left,c.listener(move|p,_, _,cx|{
      p.ui.stage.manual_until=0.;
      p.ui.stage.last=0.;
      cx.stop_propagation();cx.notify()
     })))
    .child(r(bx+84.,by,78.,26.).rounded_full().bg(alpha(if auto_follow{accent}else{fg},if auto_follow{0.18}else{0.08})).border_1().border_color(alpha(accent,0.25)).cursor_pointer().hover(|b|b.bg(alpha(accent,0.24)))
     .child(line(0.,0.,78.,26.,11.5,600.,follow_label).text_center().text_color(rgb(if auto_follow{accent}else{fg})))
     .on_mouse_down(MouseButton::Left,c.listener(move|p,_,_,cx|{
      let next=p.data["prefs"]["follow"]==false;
      p.data["prefs"]["follow"]=json!(next);
      if next{p.ui.stage.manual_until=0.;}
      p.send(json!(["prefs","follow",next]));
      cx.stop_propagation();cx.notify()
     })));
  }

  stage
   .on_mouse_move(c.listener(move|p,e:&MouseMoveEvent,_,cx|{
    if p.ui.stage.is_word_dragging(){
     if e.pressed_button==Some(MouseButton::Left){p.ui.stage.move_word_drag(e.position.x.into());}
     else{p.finish_word_drag();}
     cx.stop_propagation();cx.notify();
    }
   }))
   .on_mouse_up(MouseButton::Left,c.listener(move|p,_,_,cx|{
    if p.finish_word_drag(){cx.stop_propagation();cx.notify();}
   }))
   .on_mouse_up_out(MouseButton::Left,c.listener(move|p,_,_,cx|{
    if p.finish_word_drag(){cx.notify();}
   }))
   .on_scroll_wheel(c.listener(move|p,e:&ScrollWheelEvent,_,cx|{
    let dy:f32=e.delta.pixel_delta(px(32.)).y.into();
    let target=p.ui.stage.target+dy;p.ui.stage.browse(p.ui.now,g.lh,target);
    cx.stop_propagation();cx.notify()
   }))
 }
}
