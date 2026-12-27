//! Shared navigation, list state and native UI events. Only visible rows get images.
use super::*;
use design::*;
use std::collections::HashSet;
pub type Box3=[f32;3];
pub struct Saved {
 pub tab:String, pub detail:V,pub scroll:f32,pub albums:bool,pub art:Option<Pic>,pub tone:Option<Pic>,pub from:Option<Box3>,
 pub query:String,pub typed:String,pub selected:Vec<V>,pub multi:bool,pub expanded:bool,pub section:String,
 pub rail:f32,
}
#[derive(Clone)]
pub struct Flight {
 pub start:f32,pub origin:Box3,pub dest:Box3,pub pic:Pic,pub back:bool,
}
#[derive(Default)]
pub(super) struct Browse {
 pub hero_tone:Option<Pic>,pub sleeve_tone:Option<Pic>,pub avatar:Option<Pic>,pub section:String,pub covers:Vec<Pic>,pub nav:Vec<Saved>,
 pub tiles:HashMap<String,Pic>,pub pending:HashSet<String>,pub hero:Option<Pic>,
 pub albums:bool,pub selected:Vec<V>,pub multi:bool,pub more:bool,pub expanded:bool,
 pub hover:Option<(usize,Instant)>,pub flip:Option<Flight>,
 pub filter:String,pub sort:String,pub desc:bool,pub reverse:bool,pub pointer_row:Option<usize>,
 pub account_lists:Vec<V>,pub dates:Vec<V>,pub playlist:String,pub subtitle:String,
 pub row_menu:Option<(usize,f32,f32)>,pub drag:Option<(usize,usize,f32)>,pub entered:bool,
 pub left_scroll:f32,pub last_list:Option<Instant>,pub recent_queries:Vec<String>,
 pub page_from:Option<([f32;4],f32)>,pub prev_hover:Option<(usize,f32,f32)>,
 pub hero_alt:Option<(Pic,f32)>,pub art_error:HashSet<String>,pub note_input:bool,
}
pub fn lossless(item:&V)->bool{
 matches!(s(&item["fmt"]).to_ascii_uppercase().as_str(),"FLAC"|"WAV"|"ALAC"|"AIFF"|"AIF"|"APE"|"WV"|"DSF"|"DFF")||item["lossless"]==true
}
pub fn music_tab(t:&str)->bool{matches!(t,"lists"|"daily"|"dates"|"past"|"playlist"|"week"|"alltime"|"cloudrecent")}
pub fn cloud_tab(t:&str)->bool{music_tab(t)||t=="search"}
pub fn prompt(tab:&str)->&'static str{
 match tab{
 "party"=>"聊聊这首歌…   /昵称 新名字","search"=>"搜索歌曲名 / 歌手","local"=>"搜索歌曲、歌手、专辑或输入 / 指令","fav"=>"搜索本地歌曲、歌手或专辑","detail"=>"在这些歌曲中查找",
 "recent"=>"搜索已播歌曲",_=>"搜索歌曲"}
}
pub fn place(r:[f32;4],x:f32,y:f32,s:f32)->Box3{[r[0]+x,r[1]+y,s]}
pub fn contains(p:(f32,f32),x:f32,y:f32,w:f32,h:f32)->bool{p.0>=x&&p.1>=y&&p.0<x+w&&p.1<y+h}
fn fold_char(ch:char)->char{
 match ch{
  '\u{FF01}'..='\u{FF5E}'=>char::from_u32(ch as u32-0xFEE0).unwrap_or(ch),
  '\u{3000}'=>' ',
  '倫'=>'伦','鄧'=>'邓','陳'=>'陈','張'=>'张','學'=>'学','樂'=>'乐','愛'=>'爱','國'=>'国','華'=>'华',
  '風'=>'风','雲'=>'云','夢'=>'梦','聽'=>'听','詞'=>'词','語'=>'语','無'=>'无','雙'=>'双','離'=>'离',
  '線'=>'线','聲'=>'声','詩'=>'诗','歲'=>'岁','東'=>'东','亞'=>'亚','紅'=>'红','藍'=>'蓝','銀'=>'银',
  '飛'=>'飞','鳥'=>'鸟','魚'=>'鱼','龍'=>'龙','鳳'=>'凤','來'=>'来','歸'=>'归','過'=>'过','還'=>'还',
  '這'=>'这','個'=>'个','時'=>'时','間'=>'间','開'=>'开','關'=>'关','門'=>'门','問'=>'问','長'=>'长',
  '萬'=>'万','與'=>'与','為'=>'为','會'=>'会','說'=>'说','話'=>'话','請'=>'请','讓'=>'让','記'=>'记',
  '憶'=>'忆','戀'=>'恋','淚'=>'泪','獨'=>'独','遠'=>'远','邊'=>'边','靜'=>'静','響'=>'响','韻'=>'韵',
  '願'=>'愿','點'=>'点','傑'=>'杰',
  _=>ch
 }
}
fn fold_text(text:&str)->String{
 let mut out=String::with_capacity(text.len());
 for c in text.chars().map(fold_char){for lc in c.to_lowercase(){out.push(lc)}}
 out
}
fn norm_alnum(text:&str)->String{
 let mut out=String::with_capacity(text.len());
 for c in text.chars().map(fold_char){
  if c.is_alphanumeric(){for lc in c.to_lowercase(){out.push(lc)}}
 }
 out
}
fn tokenize_filter(input:&str)->Vec<(String,bool)>{
 let mut out=Vec::new();let mut buf=String::new();let mut quote:Option<char>=None;
 let mut in_tok=false;let mut started_quoted=false;let mut full_quoted=false;
 for ch in input.trim().chars(){
  if let Some(q)=quote{
   if ch==q{quote=None}else{buf.push(ch)}
   continue
  }
  if ch=='"'||ch=='\''{
   if !in_tok{started_quoted=true;full_quoted=true}else{full_quoted=false}
   quote=Some(ch);in_tok=true;continue
  }
  if ch.is_whitespace(){
   if in_tok{out.push((std::mem::take(&mut buf),started_quoted&&full_quoted));in_tok=false;started_quoted=false;full_quoted=false;}
   continue
  }
  if in_tok&&started_quoted&&quote.is_none(){full_quoted=false}
  buf.push(ch);in_tok=true;
 }
 if in_tok{out.push((buf,started_quoted&&full_quoted))}
 out
}
fn extract_year(item:&V)->i32{
 if let Some(y)=item["year"].as_i64().filter(|&y|y>0&&y<3000){return y as i32}
 if let Ok(y)=s(&item["year"]).trim().parse::<i32>() && y>0 && y<3000{return y}
 let d=s(&item["date"]).trim();
 if d.is_char_boundary(4) && let Ok(y)=d[..4].parse::<i32>() && (1800..=2099).contains(&y){return y}
 0
}
fn parse_year_spec(spec:&str)->Option<(i32,i32)>{
 let s=fold_text(spec);let s=s.trim();
 if s.is_empty(){return None}
 for sep in ["..","-","~"]{
  if let Some((a,b))=s.split_once(sep){
   if let (Ok(y1),Ok(y2))=(a.trim().parse::<i32>(),b.trim().parse::<i32>()) && (1800..=2099).contains(&y1) && (1800..=2099).contains(&y2){
    return Some((y1.min(y2),y1.max(y2)))
   }
  }
 }
 let decade_num=s.strip_suffix("年代").or_else(||s.strip_suffix('s')).map(str::trim);
 if let Some(d)=decade_num && let Ok(n)=d.parse::<i32>(){
  if d.len()==4 && (1800..=2090).contains(&n) && n%10==0{return Some((n,n+9))}
  if d.len()==2 && n%10==0{let base=if n<=20{2000+n}else{1900+n};return Some((base,base+9))}
 }
 if s.len()==4 && let Ok(y)=s.parse::<i32>() && (1800..=2099).contains(&y){return Some((y,y))}
 None
}
fn genre_canonicals(norm:&str)->&'static [&'static str]{
 match norm{
  "pop"|"流行"|"流行乐"|"流行音乐"|"cpop"|"华语流行"|"欧美流行"=>&["pop"],
  "mandopop"|"国语流行"=>&["mandopop"],
  "cantopop"|"粤语流行"|"港乐"=>&["cantopop"],
  "jpop"|"日语流行"|"日系流行"=>&["j-pop"],
  "kpop"|"韩语流行"|"韩流"=>&["k-pop"],
  "rock"|"摇滚"|"摇滚乐"=>&["rock"],
  "altrock"|"alternativerock"|"alternative"|"另类摇滚"|"另类"=>&["alt-rock"],
  "indierock"|"独立摇滚"=>&["indie-rock"],
  "postrock"|"后摇"|"后摇滚"=>&["post-rock"],
  "punk"|"朋克"|"庞克"=>&["punk"],
  "metal"|"重金属"|"金属"=>&["metal"],
  "hardrock"|"硬摇滚"=>&["hard-rock"],
  "electronic"|"electronica"|"电子"|"电音"|"电子乐"|"电子音乐"=>&["electronic"],
  "edm"|"dance"|"舞曲"|"电子舞曲"=>&["edm"],
  "house"|"浩室"=>&["house"],
  "techno"|"科技舞曲"=>&["techno"],
  "trance"|"迷幻舞曲"=>&["trance"],
  "dubstep"=>&["dubstep"],
  "ambient"|"氛围"|"氛围音乐"=>&["ambient"],
  "synthpop"|"合成器流行"=>&["synthpop"],
  "lofi"|"低保真"=>&["lofi"],
  "folk"|"民谣"|"民歌"=>&["folk"],
  "indiefolk"|"独立民谣"=>&["indie-folk"],
  "cityfolk"|"城市民谣"=>&["city-folk"],
  "singersongwriter"|"唱作人"|"创作歌手"=>&["singer-songwriter"],
  "jazz"|"爵士"|"爵士乐"=>&["jazz"],
  "bossanova"|"波萨诺瓦"=>&["bossa-nova"],
  "swing"|"摇摆乐"=>&["swing"],
  "fusion"|"jazzfusion"|"融合爵士"=>&["fusion"],
  "acidjazz"|"酸爵士"=>&["acid-jazz"],
  "classical"|"古典"|"古典乐"|"古典音乐"=>&["classical"],
  "orchestral"|"symphony"|"交响"|"交响乐"|"管弦乐"=>&["orchestral"],
  "chamber"|"chambermusic"|"室内乐"=>&["chamber"],
  "baroque"|"巴洛克"=>&["baroque"],
  "romantic"|"浪漫主义"|"浪漫派"=>&["romantic"],
  "hiphop"|"嘻哈"|"说唱"|"rap"=>&["hip-hop"],
  "trap"|"陷阱说唱"=>&["trap"],
  "rb"|"rnb"|"节奏布鲁斯"|"当代rb"=>&["r&b"],
  "soul"|"灵魂乐"=>&["soul"],
  "funk"|"放克"=>&["funk"],
  "blues"|"蓝调"|"布鲁斯"=>&["blues"],
  "country"|"乡村"|"乡村音乐"=>&["country"],
  "soundtrack"|"ost"|"原声"|"原声带"|"影视原声"|"配乐"|"score"=>&["soundtrack"],
  "anime"|"acg"|"动漫"|"动画原声"=>&["anime"],
  "game"|"vgm"|"游戏原声"|"游戏音乐"=>&["game"],
  "instrumental"|"纯音乐"|"轻音乐"|"器乐"|"easylistening"=>&["instrumental"],
  "newage"|"新世纪"=>&["new-age"],
  "reggae"|"雷鬼"|"ska"=>&["reggae"],
  "indie"|"独立"|"独立音乐"=>&["indie"],
  "citypop"|"都市流行"=>&["city-pop"],
  _=>&[],
 }
}
fn genre_children(canon:&str)->&'static [&'static str]{
 match canon{
  "pop"=>&["mandopop","cantopop","j-pop","k-pop","synthpop","city-pop"],
  "rock"=>&["alt-rock","indie-rock","post-rock","punk","metal","hard-rock"],
  "electronic"=>&["edm","house","techno","trance","dubstep","ambient","synthpop","lofi"],
  "folk"=>&["indie-folk","city-folk","singer-songwriter"],
  "jazz"=>&["bossa-nova","swing","fusion","acid-jazz"],
  "classical"=>&["orchestral","chamber","baroque","romantic"],
  "hip-hop"=>&["trap"],
  "r&b"=>&["soul","funk"],
  "soundtrack"=>&["anime","game"],
  "instrumental"=>&["new-age","ambient"],
  "indie"=>&["indie-rock","indie-folk"],
  _=>&[],
 }
}
fn genre_aliases(canon:&str)->&'static [&'static str]{
 match canon{
  "pop"=>&["pop","流行","流行乐","流行音乐","cpop","华语流行","欧美流行"],
  "mandopop"=>&["mandopop","国语流行","华语流行"],
  "cantopop"=>&["cantopop","粤语流行","港乐"],
  "j-pop"=>&["jpop","日语流行","日系流行"],
  "k-pop"=>&["kpop","韩语流行","韩流"],
  "rock"=>&["rock","摇滚","摇滚乐"],
  "alt-rock"=>&["altrock","alternativerock","alternative","另类摇滚","另类"],
  "indie-rock"=>&["indierock","独立摇滚"],
  "post-rock"=>&["postrock","后摇","后摇滚"],
  "punk"=>&["punk","朋克","庞克"],
  "metal"=>&["metal","重金属","金属"],
  "hard-rock"=>&["hardrock","硬摇滚"],
  "electronic"=>&["electronic","electronica","电子","电音","电子乐","电子音乐"],
  "edm"=>&["edm","dance","舞曲","电子舞曲"],
  "house"=>&["house","浩室"],
  "techno"=>&["techno","科技舞曲"],
  "trance"=>&["trance","迷幻舞曲"],
  "dubstep"=>&["dubstep"],
  "ambient"=>&["ambient","氛围","氛围音乐"],
  "synthpop"=>&["synthpop","合成器流行"],
  "lofi"=>&["lofi","低保真"],
  "folk"=>&["folk","民谣","民歌"],
  "indie-folk"=>&["indiefolk","独立民谣"],
  "city-folk"=>&["cityfolk","城市民谣"],
  "singer-songwriter"=>&["singersongwriter","唱作人","创作歌手"],
  "jazz"=>&["jazz","爵士","爵士乐"],
  "bossa-nova"=>&["bossanova","波萨诺瓦"],
  "swing"=>&["swing","摇摆乐"],
  "fusion"=>&["fusion","jazzfusion","融合爵士"],
  "acid-jazz"=>&["acidjazz","酸爵士"],
  "classical"=>&["classical","古典","古典乐","古典音乐"],
  "orchestral"=>&["orchestral","symphony","交响","交响乐","管弦乐"],
  "chamber"=>&["chamber","chambermusic","室内乐"],
  "baroque"=>&["baroque","巴洛克"],
  "romantic"=>&["romantic","浪漫主义","浪漫派"],
  "hip-hop"=>&["hiphop","嘻哈","说唱","rap"],
  "trap"=>&["trap","陷阱说唱"],
  "r&b"=>&["rb","rnb","节奏布鲁斯","当代rb"],
  "soul"=>&["soul","灵魂乐"],
  "funk"=>&["funk","放克"],
  "blues"=>&["blues","蓝调","布鲁斯"],
  "country"=>&["country","乡村","乡村音乐"],
  "soundtrack"=>&["soundtrack","ost","原声","原声带","影视原声","配乐","score"],
  "anime"=>&["anime","acg","动漫","动画原声"],
  "game"=>&["game","vgm","游戏原声","游戏音乐"],
  "instrumental"=>&["instrumental","纯音乐","轻音乐","器乐","easylistening"],
  "new-age"=>&["newage","新世纪"],
  "reggae"=>&["reggae","雷鬼","ska"],
  "indie"=>&["indie","独立","独立音乐"],
  "city-pop"=>&["citypop","都市流行"],
  _=>&[],
 }
}
fn match_genre(item_genre:&str,target:&str,exact:bool)->bool{
 if target.trim().is_empty(){return !item_genre.trim().is_empty()}
 if item_genre.trim().is_empty(){return false}
 let tnorm=norm_alnum(target);if tnorm.is_empty(){return false}
 let mut accepted:Vec<&str>=Vec::new();
 let roots=genre_canonicals(&tnorm);
 if roots.is_empty(){accepted.push(&tnorm)}
 else{
  let mut stack:Vec<&str>=roots.to_vec();let mut seen:Vec<&str>=Vec::new();
  while let Some(c)=stack.pop(){
   if seen.contains(&c){continue}
   seen.push(c);
   for &a in genre_aliases(c){accepted.push(a)}
   if !exact{stack.extend_from_slice(genre_children(c))}
  }
 }
 item_genre.split(['/',',',';','、','|','，','；']).map(str::trim).filter(|p|!p.is_empty()).any(|part|{
  let pnorm=norm_alnum(part);
  accepted.iter().any(|&a|pnorm==a||(!exact&&a.chars().count()>=2&&pnorm.contains(a)))
 })
}
fn match_folder(item_path:&str,target:&str,exact:bool)->bool{
 if item_path.is_empty(){return false}
 let norm_path=item_path.replace('\\', "/");
 let parent=norm_path.rsplit_once('/').map(|(p,_)|p).unwrap_or("");
 if parent.is_empty(){return false}
 let val=fold_text(target).replace('\\', "/");
 let val=val.trim_matches('/').trim();
 if val.is_empty(){return true}
 let pfold=fold_text(parent);
 let pfold=pfold.trim_end_matches('/');
 if exact{
  if val.contains('/'){pfold==val}else{pfold.rsplit('/').next()==Some(val)}
 }else{
  pfold==val||(pfold.starts_with(val)&&pfold.as_bytes().get(val.len())==Some(&b'/'))||pfold.split('/').any(|seg|seg==val)||pfold.contains(val)
 }
}
fn split_artists(artist:&str)->impl Iterator<Item=&str>{
 artist.split(['/','&','、','×',',','，']).map(str::trim).filter(|s|!s.is_empty())
}
fn match_artist(item:&V,target:&str,exact:bool)->bool{
 let tfold=fold_text(target);let tfold=tfold.trim();
 let talnum=norm_alnum(target);
 if tfold.is_empty()&&talnum.is_empty(){return false}
 let a=s(&item["artist"]);let aa=s(&item["albumartist"]);
 if exact{
  return [!talnum.is_empty()&&(norm_alnum(a)==talnum||norm_alnum(aa)==talnum||split_artists(a).any(|p|norm_alnum(p)==talnum)||split_artists(aa).any(|p|norm_alnum(p)==talnum)),
   fold_text(a).trim()==tfold||fold_text(aa).trim()==tfold].into_iter().any(|v|v);
 }
 fold_text(a).contains(tfold)||fold_text(aa).contains(tfold)||(!talnum.is_empty()&&(norm_alnum(a).contains(talnum.as_str())||norm_alnum(aa).contains(talnum.as_str())))
}
fn match_field_text(actual:&str,target:&str,exact:bool)->bool{
 let tfold=fold_text(target);let tfold=tfold.trim();
 let talnum=norm_alnum(target);
 if exact{
  return fold_text(actual).trim()==tfold||(!talnum.is_empty()&&norm_alnum(actual)==talnum);
 }
 (!tfold.is_empty()&&fold_text(actual).contains(tfold))||(!talnum.is_empty()&&norm_alnum(actual).contains(talnum.as_str()))
}
#[derive(Clone,Copy)]
enum GroupField{Artist,Album,Genre,Folder,Year,Format,Title}
enum FlagKind{All,Lossless,Lossy,MissingLyrics,HasLyrics,Duplicate,Offline,Online,Recent(u32),Unplayed,Liked,Ordered,EmptyAlbum}
enum QueryPred{
 Field{field:GroupField,value:String,exact:bool},
 ExactAny(String),
 Flag(FlagKind),
 YearRange(i32,i32),
 Keyword{fold:String,alnum:String,genre_alias:bool},
}
fn parse_flag(tok:&str,strict:bool)->Option<FlagKind>{
 match tok{
  "全部"|"全部音乐"=>Some(FlagKind::All),
  "all" if strict=>Some(FlagKind::All),
  "无损"|"无损音质"|"lossless"=>Some(FlagKind::Lossless),
  "有损"|"lossy"|"其他格式"=>Some(FlagKind::Lossy),
  "缺歌词"|"无歌词"|"missinglyrics"|"missing_lyrics"=>Some(FlagKind::MissingLyrics),
  "missing" if strict=>Some(FlagKind::MissingLyrics),
  "有歌词"|"haslrc"|"has_lrc"=>Some(FlagKind::HasLyrics),
  "重复"|"duplicate"=>Some(FlagKind::Duplicate),
  "dup" if strict=>Some(FlagKind::Duplicate),
  "离线"=>Some(FlagKind::Offline),
  "offline" if strict=>Some(FlagKind::Offline),
  "在线"=>Some(FlagKind::Online),
  "online" if strict=>Some(FlagKind::Online),
  "最近新增"=>Some(FlagKind::Recent(7)),
  "recent" if strict=>Some(FlagKind::Recent(7)),
  "未听"|"unplayed"=>Some(FlagKind::Unplayed),
  "已收藏"|"本地红心"|"红心"=>Some(FlagKind::Liked),
  "liked"|"like"|"fav" if strict=>Some(FlagKind::Liked),
  "今天点过"|"已点"|"ordered"=>Some(FlagKind::Ordered),
  "缺少专辑"|"无专辑"|"emptyalbum"|"empty"=>Some(FlagKind::EmptyAlbum),
  _=>None
 }
}
fn parse_predicates(query:&str)->Vec<QueryPred>{
 let tokens=tokenize_filter(query);
 let mut preds=Vec::with_capacity(tokens.len());let mut i=0;
 while i<tokens.len(){
  let (ref tok,quoted)=tokens[i];
  let tok_cf=fold_text(tok);let tok_cf=tok_cf.trim();
  if !quoted && let Some(rest)=tok.strip_prefix('=') && !rest.trim().is_empty(){
   preds.push(QueryPred::ExactAny(rest.trim().to_owned()));i+=1;continue
  }
  if !quoted && let Some(pos)=tok.find([':','=']){
   let exact=tok.as_bytes()[pos]==b'=';
   let k_cf=fold_text(&tok[..pos]);let k_cf=k_cf.trim();
   let v=tok[pos+1..].trim();
   if matches!(k_cf,"is"|"状态"){
    let v_cf=fold_text(v);
    if let Some(f)=parse_flag(v_cf.trim(),true){preds.push(QueryPred::Flag(f));i+=1;continue}
   }
   if matches!(k_cf,"最近新增"|"recent"){
    let days=v.trim_end_matches('d').parse::<u32>().unwrap_or(7).max(1);
    preds.push(QueryPred::Flag(FlagKind::Recent(days)));i+=1;continue
   }
   let field=match k_cf{
    "歌手"|"艺人"|"artist"=>Some(GroupField::Artist),
    "专辑"|"album"=>Some(GroupField::Album),
    "流派"|"genre"=>Some(GroupField::Genre),
    "文件夹"|"目录"|"folder"|"dir"|"path"=>Some(GroupField::Folder),
    "年代"|"year"|"decade"=>Some(GroupField::Year),
    "格式"|"fmt"|"format"=>Some(GroupField::Format),
    "歌名"|"曲名"|"title"|"name"=>Some(GroupField::Title),
    _=>None
   };
   if let Some(field)=field{
    preds.push(QueryPred::Field{field,value:v.to_owned(),exact});i+=1;continue
   }
  }
  if !quoted && i+1<tokens.len(){
   let field=match tok_cf{
    "年代"|"year"|"decade"=>Some(GroupField::Year),
    "流派"|"genre"=>Some(GroupField::Genre),
    "文件夹"|"目录"|"folder"|"dir"=>Some(GroupField::Folder),
    "歌手"|"艺人"|"artist"=>Some(GroupField::Artist),
    "专辑"|"album"=>Some(GroupField::Album),
    "格式"|"fmt"|"format"=>Some(GroupField::Format),
    _=>None
   };
   if let Some(field)=field{
    let next_val=&tokens[i+1].0;
    let next_cf=fold_text(next_val);
    let ok=match field{
     GroupField::Year=>parse_year_spec(next_val).is_some(),
     GroupField::Folder=>next_val.contains('/')||next_val.contains('\\')||next_val.contains(':'),
     _=>parse_flag(next_cf.trim(),true).is_none()
    };
    if ok{preds.push(QueryPred::Field{field,value:next_val.to_owned(),exact:false});i+=2;continue}
   }
  }
  if !quoted && let Some(flag)=parse_flag(tok_cf,false){
   if !matches!(flag,FlagKind::All){preds.push(QueryPred::Flag(flag));}
   i+=1;continue
  }
  if !quoted && (tok_cf.contains("年代")||tok_cf.ends_with('s')||tok_cf.contains('-')) && let Some((lo,hi))=parse_year_spec(tok_cf){
   preds.push(QueryPred::YearRange(lo,hi));i+=1;continue
  }
  let alnum=norm_alnum(tok);
  let genre_alias=!genre_canonicals(&alnum).is_empty();
  preds.push(QueryPred::Keyword{fold:tok_cf.to_owned(),alnum,genre_alias});
  i+=1;
 }
 preds
}
impl Player{
 pub fn hit(&self,x:f32,y:f32,w:f32,h:f32)->bool{
  let [l,t,_,_]=self.frame_rect();
  contains(self.ui.pointer,l+x,t+y,w,h)
 }
 pub fn sheet_ink(&self)->u32{
  let bg=if self.dark(){0x141d2b}else{0xf1f6fa};
  accessible_ink(if self.dark(){0xf5f7fb}else{0x13222d},bg,7.0)
 }
 pub fn sheet_muted(&self)->u32{
  let bg=if self.dark(){0x141d2b}else{0xf1f6fa};
  accessible_ink(if self.dark(){0xc8d6e0}else{0x3b5361},bg,4.5)
 }
 pub fn sheet_accent(&self)->u32{
  let bg=if self.dark(){0x141d2b}else{0xf1f6fa};
  let base=if self.dark(){self.tone()}else{mix(self.tone(),0x001821,0.28)};
  accessible_ink(base,bg,4.5)
 }
 pub fn click_ref(&self,x:f32,y:f32,width:f32,z:f32,kind:&str,item:&V,cx:&mut Context<Self>)->Div{
  let label=s(&item[if kind=="song"{"name"}else{kind}]);
  let a=self.link_action(kind,item,None);
  press(x,y,width,z*1.5,a,cx).hover(|el|el.underline()).child(text(0.,0.,width,z,label.to_string()))
 }
 pub fn link_action(&self,kind:&str,item:&V,origin:Option<Box3>)->V{
   if (s(&item["id"]).starts_with('w')||s(&item["id"]).starts_with('a'))&&
      ((kind=="artist"&&num(&item["aid"])<=0.)||(kind=="album"&&num(&item["alid"])<=0.)){
     json!(["lookup",item[kind]])
   }else{json!(["detail",kind,item["id"],origin])}
 }
 pub fn replace_input(&mut self,txt:&str,cx:&mut Context<Self>){
   let hint=if self.browser.note_input{"写下关于这首歌的想法"}else{prompt(&self.tab)};
   self.input.update(cx,|i,c|{i.assign(txt,hint);c.notify()});
 }
 pub fn top(&mut self){
  self.ui.controls.menu.clear();self.ui.controls.scrolling=0.;self.ui.controls.max_scroll=0.;
  self.ui.controls.scroll_target=0.;self.scroll=0.;self.browser.left_scroll=0.;
  self.browser.row_menu=None;self.browser.drag=None;self.browser.hover=None;self.browser.prev_hover=None;
  self.browser.pending.clear();
 }
 pub fn filter(&mut self){
  let tab=self.tab.as_str();let b=&self.browser;
  let key=match tab{"local"=>"library","fav"=>"favorites","recent"=>"history","queue"=>"queue",_=>"results"};
  let source=if tab=="detail"{arr(&self.data["detail"][if b.albums{"albums"}else{"tracks"}])}
   else if tab=="lists"{&b.account_lists[..]}
   else if tab=="dates"{&b.dates[..]}else{arr(&self.data[key])};
  let preds=if tab=="search"||tab=="queue"{Vec::new()}else{parse_predicates(&self.query)};
  let start=if tab=="queue" && !s(&self.data["current"]).is_empty()&&source.get(num(&self.data["cursor"])as usize)==Some(&self.data["current"]){1+num(&self.data["cursor"])as usize}else{0};
  let fav_set:HashSet<&str>=if (tab=="local"&&b.filter=="like")||preds.iter().any(|p|matches!(p,QueryPred::Flag(FlagKind::Liked))){
   arr(&self.data["favorites"]).iter().chain(arr(&self.data["liked"]).iter()).map(s).filter(|k|!k.is_empty()).collect()
  }else{HashSet::new()};
  let orders_set:HashSet<&str>=if (tab=="local"&&b.filter=="ordered")||preds.iter().any(|p|matches!(p,QueryPred::Flag(FlagKind::Ordered))){
   arr(&self.data["orders"]).iter().map(s).filter(|k|!k.is_empty()).collect()
  }else{HashSet::new()};
  let played_set:HashSet<&str>=if preds.iter().any(|p|matches!(p,QueryPred::Flag(FlagKind::Unplayed))){
   arr(&self.data["history"]).iter().chain(arr(&self.data["playedBefore"]).iter()).map(s).filter(|k|!k.is_empty()).collect()
  }else{HashSet::new()};
  let now_secs=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs_f64();
  let mut output:Vec<V>=source.iter().skip(start).filter(|id|{
    let sid=s(id);
    let Some(x)=self.map.get(sid)else{return false};
    if tab=="local"&&!match b.filter.as_str(){
     "lossless"=>lossless(x),"lossy"=>!lossless(x),"like"=>fav_set.contains(sid),
     "empty"=>s(&x["album"]).trim().is_empty(),"missing"=>x["has_lrc"]==false||x["missingLyrics"]==true,
     "ordered"=>orders_set.contains(sid),_=>true
    }{return false}
    preds.iter().all(|pred|match pred{
     QueryPred::Flag(f)=>match f{
      FlagKind::All=>true,
      FlagKind::Lossless=>lossless(x),
      FlagKind::Lossy=>!lossless(x),
      FlagKind::MissingLyrics=>x["has_lrc"]==false||x["missingLyrics"]==true,
      FlagKind::HasLyrics=>x["has_lrc"]==true&&x["missingLyrics"]!=true,
      FlagKind::Duplicate=>x["duplicate"]==true||s(&x["keywords"]).contains("重复"),
      FlagKind::Offline=>x["offline"]==true||s(&x["keywords"]).contains("离线"),
      FlagKind::Online=>x["offline"]!=true&&!s(&x["keywords"]).contains("离线"),
      FlagKind::Recent(days)=>{
       let fs=x["firstSeen"].as_f64().unwrap_or(0.);
       let ts=if fs>1e12{fs/1000.}else{fs};
       (ts>0.&&ts>=now_secs-(*days as f64)*86400.)||(*days==7&&s(&x["keywords"]).contains("最近新增"))
      }
      FlagKind::Unplayed=>!played_set.contains(sid),
      FlagKind::Liked=>fav_set.contains(sid),
      FlagKind::Ordered=>orders_set.contains(sid),
      FlagKind::EmptyAlbum=>s(&x["album"]).trim().is_empty(),
     },
     QueryPred::YearRange(lo,hi)=>{let y=extract_year(x);y>=*lo&&y<=*hi},
     QueryPred::Field{field,value,exact}=>match field{
      GroupField::Artist=>match_artist(x,value,*exact),
      GroupField::Album=>match_field_text(s(&x["album"]),value,*exact),
      GroupField::Title=>match_field_text(s(&x["name"]),value,*exact),
      GroupField::Genre=>match_genre(s(&x["genre"]),value,*exact),
      GroupField::Folder=>match_folder(s(&x["path"]),value,*exact),
      GroupField::Year=>if let Some((lo,hi))=parse_year_spec(value){let y=extract_year(x);y>=lo&&y<=hi}else if value.trim().is_empty(){extract_year(x)>0}else{false},
      GroupField::Format=>{
       let f=s(&x["fmt"]).to_ascii_uppercase();let v=value.trim().to_ascii_uppercase();
       if v.is_empty(){!f.is_empty()}else if *exact{f==v}else{f.contains(v.as_str())}
      }
     },
     QueryPred::ExactAny(value)=>{
      let vfold=fold_text(value);let vfold=vfold.trim();
      let valnum=norm_alnum(value);
      (!vfold.is_empty()&&(match_field_text(s(&x["name"]),value,true)||match_field_text(s(&x["album"]),value,true)||match_artist(x,value,true)||match_genre(s(&x["genre"]),value,true)||match_folder(s(&x["path"]),value,true)||s(&x["fmt"]).eq_ignore_ascii_case(vfold)))
      ||(!valnum.is_empty()&&norm_alnum(s(&x["name"]))==valnum)
     }
     QueryPred::Keyword{fold,alnum,genre_alias}=>{
      if fold.is_empty(){return true}
      let fields=[s(&x["name"]),s(&x["artist"]),s(&x["album"]),s(&x["albumartist"]),s(&x["keywords"]),s(&x["genre"]),s(&x["fmt"]),s(&x["date"]),s(&x["path"])];
      if fields.iter().any(|f|!f.is_empty()&&fold_text(f).contains(fold.as_str())){return true}
      if !alnum.is_empty()&&[s(&x["name"]),s(&x["artist"]),s(&x["album"]),s(&x["albumartist"]),s(&x["keywords"]),s(&x["genre"])].iter().any(|f|!f.is_empty()&&norm_alnum(f).contains(alnum.as_str())){return true}
      *genre_alias&&match_genre(s(&x["genre"]),fold,false)
     }
    })
  }).cloned().collect();
  if matches!(tab,"local"|"fav"){
    if !b.sort.is_empty() {let k=b.sort.as_str();
     if matches!(k,"mtime"|"dur"){
       output.sort_by(|a,b|self.map.get(s(b)).and_then(|v|v[k].as_f64()).partial_cmp(&self.map.get(s(a)).and_then(|v|v[k].as_f64())).unwrap_or(std::cmp::Ordering::Equal))
     }else{output.sort_by_cached_key(|v|self.map.get(s(v)).map(|m|s(&m[k]).to_lowercase()).unwrap_or_default())}
    }
    if b.desc{output.reverse()}
  }
  self.visible=output;
 }
 pub fn live_filter(&mut self,cx:&mut Context<Self>){
  if self.tab=="party"&&self.browser.section=="shared"{self.top();return}
  if !self.shown||self.browser.note_input||!matches!(self.tab.as_str(),"local"|"fav"|"detail"|"recent"){return}
  let value=self.input.read(cx).content.trim();
  if self.query!=value{self.query=value.to_owned();self.top();self.filter()}
 }
 pub fn queue_start(&self)->usize{arr(&self.data["queue"]).len().saturating_sub(self.visible.len())}
 fn track_offset(&self)->f32{
  let start=match self.tab.as_str(){
    "daily"=>77.,
    "past"=>{let cols=(((self.frame_rect()[2]-58.)/114.)as usize).max(1);169.+35.*(self.browser.dates.len().div_ceil(cols).saturating_sub(1)as f32)},
    "playlist"=>151.+38.*(1+self.browser.account_lists.iter().position(|v|s(v).strip_prefix('p')==Some(self.browser.playlist.as_str())).unwrap_or(0))as f32,
    "week"|"alltime"|"cloudrecent"=>166.+38.*self.browser.account_lists.len()as f32+match self.tab.as_str(){"week"=>40.,"alltime"=>80.,_=>120.},
    _=>return 0.
  };
  start+72.
 }
 pub fn tiles(&mut self){
  if !self.shown||self.fade<0.05||controls::is_settings(&self.tab){return}
  let [_,_,w,h]=self.frame_rect();
  let (stride,cols)=if self.tab=="detail"&&self.browser.albums{
   let gw=w*0.56;let cols=((gw/180.).floor()as usize).clamp(2,4);
   let wide=(gw/cols as f32-28.).min(160.);(wide+98.,cols)
  }else if self.tab=="detail"&&self.data["detail"]["kind"]=="song"{(70.,1)}
  else{(if matches!(self.tab.as_str(),"local"|"fav"){64.}else{60.},1)};
  let offset=self.track_offset();
  let vis_first=((self.scroll-offset).max(0.)/stride)as usize;
  let vis_rows=(h/stride).ceil()as usize+1;
  let scroll_delta=if self.ui.controls.scrolling>self.ui.now{self.ui.controls.scroll_target-self.scroll}else{0.};
  let (before,after)=if scroll_delta>24.{(2,8)}else if scroll_delta< -24.{(8,2)}else{(3,5)};
  let first=vis_first.saturating_sub(before)*cols;
  let take=(vis_rows+before+after)*cols;
  let skip_album_rows=self.tab=="detail"&&!self.browser.albums&&self.data["detail"]["kind"]!="song"&&self.data["detail"]["kind"]!="artist";
  if self.browser.pending.len()>=18{
   let keep:HashSet<String>=self.visible.iter().skip(first).take(take).map(|v|s(v).to_owned()).collect();
   self.browser.pending.retain(|id|keep.contains(id));
  }
  if self.browser.tiles.len()>220{
   let keep_start=vis_first.saturating_sub(24)*cols;
   let keep_take=(vis_rows+48)*cols;
   let mut keep:HashSet<String>=self.visible.iter().skip(keep_start).take(keep_take).map(|v|s(v).to_owned()).collect();
   for k in [s(&self.data["current"]),s(&self.data["requestCard"]["id"]),s(&self.data["nextCard"]["id"])]{
    if !k.is_empty(){keep.insert(k.to_owned());}
   }
   self.browser.tiles.retain(|id,_|id.starts_with("notice-")||keep.contains(id));
  }
  let mut ids=Vec::new();
  if self.tab!="lists"&&self.tab!="dates"&&!skip_album_rows{
    for id in self.visible.iter().skip(first).take(take).map(s){
     if self.browser.pending.len()>=24||ids.len()==16{break}
     if !id.is_empty() && !self.browser.tiles.contains_key(id)&&!self.browser.art_error.contains(id)&&self.browser.pending.insert(id.into()){
       ids.push(id.to_owned())
     }
    }
  }
  if !ids.is_empty(){self.send(json!(["tiles",ids]))}
  if self.tab=="detail"&&self.browser.albums&&self.data["detail"]["albumMore"]==true&&!self.browser.more&&
     self.scroll+h+430.>self.visible.len().div_ceil(cols)as f32*stride{
     self.browser.more=true;self.send(json!(["album_more",self.data["detail"]["remote"],self.data["detail"]["title"],self.visible.len()]))
  }
  if cloud_tab(&self.tab)&&self.data["more"]==true&&!self.visible.is_empty()&&!self.browser.more&&self.data["busy"]!=true&&
     self.scroll+h+370.-offset>self.visible.len()as f32*if self.tab=="lists"{38.}else{60.}{
     self.browser.more=true;let (k,v)=self.cloud.clone();self.page(&k,&v,self.visible.len())
  }
 }
 pub fn tile(&self,id:&str)->Option<Pic>{
  if id==s(&self.data["current"])&&self.data["art"].is_string(){Some(self.art.clone())}else{self.browser.tiles.get(id).cloned()}
 }
 pub fn start_frame(&self,x:f32,y:f32,w:f32,h:f32)->Div{
  let dark=self.dark();
  let mut layer=self.frame_base(x,y,w,h,24.)
    .bg(self.frosting(if dark{0x121824}else{0xfafcff},if dark{0.78}else{0.67},26.,0.115,1.45).party_paper(if dark{0.055}else{0.08}))
    .shadow(vec![shadow(0x0a1a33,0.18,20.,70.,0.),shadow(0x0a1423,0.07,2.,10.,0.)])
    .border_color(alpha(if dark{0xffffff}else{0x32495a},if dark{0.15}else{0.26}))
    .text_color(rgb(self.sheet_ink()));
  let tone=if self.tab=="detail"{self.browser.hero_tone.as_ref().or(self.browser.sleeve_tone.as_ref())}else{self.browser.sleeve_tone.as_ref()};
  if let Some(tone)=tone{
    layer=layer.child(img(tone.clone()).absolute().left_0().top_0().size_full().rounded(px(23.)).object_fit(ObjectFit::Fill).opacity(if dark{0.20}else{0.24}));
  }
  layer
 }
 pub fn close_action(&self,w:f32,c:&mut Context<Self>)->Div{
    icon_action("close",w-47.,15.,34.,12.,self.sheet_muted(),json!(["close"]),c)
 }
 pub fn subpage(&mut self,k:&str,id:&str,w:&mut Window,c:&mut Context<Self>){self.drill(k,id,None,w,c)}
 pub fn drill(&mut self,k:&str,id:&str,origin:Option<Box3>,w:&mut Window,c:&mut Context<Self>){
  let alias=format!("w{}",s(&self.data["roomSong"]));
  let id=if id.starts_with('r')&&self.data["roomJoined"]==true{
    if !self.map.contains_key(&alias){self.toast_msg("这首房间歌曲没有网易云详情");return}alias.as_str()
  }else{id};
  if id.is_empty()||!self.map.contains_key(id){return}
  let was=self.shown;let before=self.frame_rect();
  if was{
   if self.browser.nav.len()>=12{self.browser.nav.remove(0);}
   self.browser.nav.push(Saved{tab:self.tab.clone(),detail:self.data["detail"].take(),scroll:self.scroll,albums:self.browser.albums,art:self.browser.hero.take(),tone:self.browser.hero_tone.take(),from:origin,query:std::mem::take(&mut self.query),typed:self.input.read(c).content.to_string(),multi:self.browser.multi,selected:std::mem::take(&mut self.browser.selected),expanded:self.browser.expanded,section:std::mem::take(&mut self.browser.section),rail:self.browser.left_scroll});
  }else{self.open("detail",w,c)}
  self.top();
  self.ui.controls.last_tab=self.ui.now;
  self.tab="detail".into();self.browser.albums=false;self.browser.expanded=false;self.browser.note_input=false;
  self.browser.multi=false;self.browser.hero=self.tile(id);
  self.browser.hero_alt=None;self.browser.hero_tone=None;
  self.data["detail"]=json!({"kind":k,"id":id,"title":self.map.get(id).map(|v|s(&v[if k=="song"{"name"}else{k}])).unwrap_or("")});
  self.browser.page_from=if was{Some((before,self.ui.now))}else{None};
  self.browser.flip=if let (Some(o),Some(pic))=(origin,self.browser.hero.clone()){Some(Flight{start:self.ui.now,origin:o,dest:self.hero_rect(),pic,back:false})}else{None};
  self.replace_input("",c);w.focus(&self.focus);
  self.visible.clear();self.data["detailBusy"]=json!(true);
  self.send(json!(["detail",k,id]))
 }
 pub fn back(&mut self,win:&mut Window,cx:&mut Context<Self>){
  if self.browser.note_input{self.end_note(win,cx);return}
  if self.tab=="devices"{self.open("audio",win,cx);return}
  if self.tab=="detail"{self.send(json!(["cancel_detail"]));}
  if let Some(saved)=self.browser.nav.pop(){
   let old=self.frame_rect();let src=self.hero_rect();
   self.browser.flip=if let(Some(to),Some(pic))=(saved.from,self.browser.hero.clone()){Some(Flight{start:self.ui.now,origin:src,dest:to,pic,back:true})}else{None};
   self.top();self.browser.page_from=Some((old,self.ui.now));
   self.tab=saved.tab;self.data["detailBusy"]=json!(false);self.browser.albums=saved.albums;
   self.browser.hero=saved.art;self.browser.hero_tone=saved.tone;self.browser.hero_alt=None;self.data["detail"]=saved.detail;
   self.browser.multi=saved.multi;self.browser.selected=saved.selected;
   self.browser.expanded=saved.expanded;self.browser.section=saved.section;
   self.query=saved.query;self.replace_input(&saved.typed,cx);win.focus(&self.focus);
   self.scroll=saved.scroll;self.browser.left_scroll=saved.rail;
   self.filter();self.ui.controls.last_tab=self.ui.now;
  }else if matches!(self.tab.as_str(),"past"|"dates"|"playlist"|"daily"|"week"|"alltime"|"cloudrecent"){
   self.action(json!(["fold"]),win,cx)
  }else{self.action(json!(["close"]),win,cx)}
 }
}


impl Player {
 pub fn import_files(&mut self,paths:&[std::path::PathBuf]){
  if paths.is_empty(){return}
  let list:Vec<_>=paths.iter().filter_map(|p|p.to_str()).collect();
  self.send(json!(["import",list]));
 }
 fn browse_again(&mut self,win:&mut Window,c:&mut Context<Self>){
  if !s(&self.data["account"]).is_empty()&&self.tab=="lists"{self.browser.last_list=None;}
  if cloud_tab(&self.tab){let (k,v)=self.cloud.clone();self.send(json!(["uncache",k,v]));self.page(&k,&v,0)}
  else{let t=self.tab.clone();self.open(&t,win,c)}
 }
 pub fn browse_action(&mut self,op:&str,a:&V,win:&mut Window,c:&mut Context<Self>)->bool{
  match op{
   "import"=>{
     let pick=c.prompt_for_paths(PathPromptOptions{files:true,directories:false,multiple:true,prompt:Some("添加到播放列表".into())});
     c.spawn(async move|player,app|{if let Ok(Ok(Some(list)))=pick.await{let _=player.update(app,|p,_|p.import_files(&list));}}).detach();
   }
   "reset_query"=>{self.replace_input("",c);self.run_search(c);win.focus(&self.input.read(c).focus_handle(c))}
   "local_filter"=>{self.open("local",win,c);self.browser.filter=s(&a[1]).to_owned();self.filter()}
   "filter"=>{self.browser.filter=s(&a[1]).to_owned();self.top();self.filter()}
   "sort"=>{let k=s(&a[1]);self.browser.desc=self.browser.sort==k&&!self.browser.desc;self.browser.sort=k.to_owned();self.top();self.filter()}
   "all_mark"=>{
    let sel:HashSet<&str>=self.browser.selected.iter().map(s).collect();
    if !self.visible.is_empty()&&self.visible.iter().all(|id|sel.contains(s(id))){self.browser.selected.clear()}
    else{self.browser.selected=self.visible.clone()}
   }
   "play_marked"=>{if !self.browser.selected.is_empty(){self.send(json!(["list",self.browser.selected,0]));self.browser.selected.clear();self.browser.multi=false}}
   "rowmenu"=>{
    let i=num(&a[1])as usize;let [x,y,_,_]=self.frame_rect();let m=win.mouse_position();
    self.browser.row_menu=if self.browser.row_menu.is_some_and(|r|r.0==i){None}else{Some((i,f32::from(m.x)-x,f32::from(m.y)-y))}
   }
   "fold"=>{
    let (k,v)=if self.tab=="past"{("dates","")}else{("lists","")};
    self.send(json!(["cancel_page"]));self.top();self.cloud=(k.into(),v.into());
    self.browser.multi=false;self.browser.selected.clear();self.tab=k.into();self.query.clear();self.replace_input("",c);
    self.data["more"]=json!(false);self.data["results"]=if k=="dates"{json!(self.browser.dates)}else{json!(self.browser.account_lists)};
    self.filter();self.ui.controls.last_tab=self.ui.now;
   }
   "group"=>{
    let key=s(&a[1]);let arg=s(&a[2]);
    if s(&self.data["account"]).is_empty(){
     self.open("login",win,c);
    }else if self.tab==key&&self.cloud.1==arg{self.action(json!(["fold"]),win,c)}
    else{
     self.send(json!(["cancel_page"]));self.browser.multi=false;self.browser.selected.clear();
     self.browser.playlist=arg.into();self.browser.subtitle=s(&a[3]).to_string();
     self.tab=key.into();self.ui.controls.last_tab=self.ui.now;
     self.query.clear();self.replace_input("",c);win.focus(&self.focus);self.page(key,arg,0);self.scroll=(self.track_offset()-132.).max(0.);self.ui.controls.scroll_target=self.scroll
    }
   }
   "reload"=>self.browse_again(win,c),
   "copy_name"=>{if let Some(v)=self.map.get(s(&a[1])){let t=format!("{} - {}",s(&v["artist"]),s(&v["name"]));c.write_to_clipboard(ClipboardItem::new_string(t));self.toast_msg("已复制歌曲信息")}}
   "hide_menu"=>{self.ui.controls.menu.clear();self.browser.row_menu=None}
   "next_in_line"=>{self.send(json!(["insert_next",a[1]]))}
   "move_next"=>{let start=self.queue_start();self.send(json!(["reorder",start+num(&a[1])as usize,start]))}
   "remove_at"=>{self.send(json!(["remove",self.queue_start()+num(&a[1])as usize]));}
   "mark_and_add"=>{self.send(json!(["batch",self.visible]))}
   _=>return false
  }
  true
 }
}

