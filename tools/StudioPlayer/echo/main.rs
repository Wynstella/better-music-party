#![windows_subsystem="windows"]
// MusicParty adapter. All native layout, chrome, transitions, collections and
// playback controls are rendered by Twilight Echo's upstream crates.
mod frame;
#[path="fonts.rs"] mod fonts;
use gpui::*;
use twilight_pages::local_pages::{*,LocalPagesAction as L,LocalPageRoute as R,LibraryDetailSection as D,SongListDisplayMode as Mode,catalog_table::Gesture};
use twilight_shell::{AppShellView,ResolvedShellGeometry,view_model::{*,ShellAction as S},title_bar::TitleBarTool as Tool};
use twilight_core::twilight_db::collection_view::{Kind,Sort};
use twilight_theme::ThemeMode;
use twilight_ui::{ActiveThemeState,ActiveLocaleState,UiLocale};
use serde_json::{Value as V,json};
use std::{io::{BufRead,BufReader,Write},sync::{Arc,mpsc::*},process::{Command,Stdio},os::windows::process::CommandExt,time::Duration,collections::{HashMap,BTreeMap,HashSet}};
use raw_window_handle::{HasWindowHandle,RawWindowHandle};
#[link(name="user32")]
unsafe extern "system"{fn ShowWindow(hwnd:isize,cmd:i32)->i32;}
fn show(w:&Window,mode:i32){
 if let Ok(h)=HasWindowHandle::window_handle(w){if let RawWindowHandle::Win32(hwnd)=h.as_raw(){unsafe {ShowWindow(hwnd.hwnd.get(),mode);}}}
 if mode!=0{w.activate_window()}
}
fn strv(x:&V)->String{x.as_str().unwrap_or_default().to_string()}
fn ids(x:&V)->Vec<String>{x.as_array().into_iter().flatten().filter_map(|v|v.as_str().map(String::from)).collect()}
fn n(x:&V)->f64{x.as_f64().unwrap_or(0.)}
enum Event{Shell(S),Page(L),Data(V),Exit}
struct Music {
 bounds:V,shell:Entity<AppShellView>,page:Entity<LocalPagesView>,tx:Sender<V>,data:V,items:HashMap<String,V>,art:HashMap<String,String>,
 rows:Vec<String>,route:String,selected:String,trail:Vec<(String,String)>,query:String,sort:Sort,genre:Option<String>,version:u64,
 requested:HashSet<String>,hidden:bool,remote:String,dirty:bool,dark:bool,accent:Option<String>,notice:String,deadline:std::time::Instant,
}
fn set_theme(cx:&mut App,dark:bool,accent:Option<String>){
 let t=if dark{ThemeMode::Dark}else{ThemeMode::Light};
 let mut state=ActiveThemeState::new(Default::default(),None,t,dark,Default::default(),twilight_theme::default_appearance_layers(),accent);
 state.font_family="Noto Sans SC".into();
 cx.set_global(state);
}
fn accent_from_ink(v:&V)->Option<String>{
 let n=v.as_u64()? & 0x00ff_ffff;
 if n==0{None}else{Some(format!("#{n:06X}"))}
}
fn nav()->Vec<NavigationPageEntry>{
 [("home","首页","home"),("room","一起听","zones"),("playing","沉浸播放","radio"),
 ("allSongs","全部歌曲","songs"),("albums","专辑","albums"),("artists","歌手","artists"),
 ("favorite","我的收藏","favorite"),("recent","最近播放","recent"),("lists","网易云歌单","playlists"),("daily","每日推荐","streaming"),("search","搜索发现","cloud"),("book","音乐档案","analytics"),("settings","设置","plugin")]
 .into_iter().map(|(id,title,icon)| NavigationPageEntry{id:id.into(),title:title.into(),icon:format!("navigation.{icon}"),group_id:None,group_title:None,custom_icon:None,visible:true}).collect()
}
impl Music{
 fn engine(&self,a:V){let _=self.tx.send(json!(["engine",a]));}
 fn stage(&self,a:V){let _=self.tx.send(json!(["show",a,self.bounds]));}
 fn open(&self,tab:&str){self.stage(json!(["open",tab]))}
 fn toast(&mut self,t:&str){self.notice=t.to_string();self.deadline=std::time::Instant::now()+Duration::from_secs(3);}
 fn play(&self,id:&str){
 if id.is_empty(){return}
 if self.data["roomJoined"]==true{self.engine(json!(["add",id]));return}
 if let Some(i)=self.rows.iter().position(|t|t==id){self.engine(json!(["list",self.rows,i]))}
 else{self.engine(json!(["list",[id],0]))}
 }
 fn pause(&self){if strv(&self.data["current"]).is_empty(){if let Some(id)=self.rows.first(){self.play(id)}}else{self.engine(json!(["pause"]))}}
 fn heart(&self,id:&str){if !id.is_empty(){self.engine(json!(["heart",id]))}}
 fn queue(&self){if self.data["roomJoined"]==true{self.stage(json!(["hub","room"]))}else{self.open("queue")}}
 fn go(&mut self,k:&str,id:&str){
 let k=match k{
 "home"|"allSongs"|"albums"|"artists"|"recent"|"favorite"|"album"|"artist"|"daily"|"lists"|"playlist"|"book"=>k,
 "recentPlayback"|"recent-playback"=>"recent","library"|"songs"=>"allSongs",
 "room"|"zones"=>return self.stage(json!(["hub","room"])),
 "playing"|"playingMusic"=>return self.stage(json!(["hub","now"])),
 "settings"=>return self.open("audio"),
 "analytics"|"listeningAnalytics"=>"book",
 "playlists"=>"lists","radio"|"streaming-home"|"discover"=>"daily",
 "search"=>return self.open("search"),
 _=>{self.open("local");return}
 };
 if matches!(k,"daily"|"lists"|"playlist") && strv(&self.data["account"]).is_empty(){self.open("login");return}
 if k!=self.route||id!=self.selected{
 self.trail.push((self.route.clone(),self.selected.clone()));if self.trail.len()>36{self.trail.remove(0);}
 }
 self.route=k.into(); self.selected=id.into();self.query.clear();self.genre=None;self.dirty=true;
 self.remote.clear();
 if matches!(k,"lists"|"playlist"|"daily"){
 self.remote=k.into();self.data["results"]=json!([]);self.engine(json!(["page",k,id.trim_start_matches('p'),0]));
 }
 }
 fn back(&mut self){if let Some((k,id))=self.trail.pop(){let save=std::mem::take(&mut self.trail);self.go(&k,&id);self.trail=save}else{self.go("home","")}}
 fn analytics_model(&self)->Option<AnalyticsV2Model>{
  let r=self.data.get("report")?;
  let total=n(&r["total"]);
  let plays=r["plays"].as_u64().unwrap_or(0);
  let day=strv(&self.data["day"]);
  let mut tracks=Vec::new();
  if let Some(top)=r["top"].as_array(){for row in top.iter().take(100){
   let a=row.as_array();if a.is_none(){continue}let a=a.unwrap();
   let name=a.get(0).and_then(V::as_str).unwrap_or("").to_string();
   let artist=a.get(1).and_then(V::as_str).unwrap_or("").to_string();
   let sec=a.get(2).and_then(V::as_f64).unwrap_or(0.);let id=a.get(3).and_then(V::as_str).unwrap_or("").to_string();
   let count=a.get(4).and_then(V::as_i64).unwrap_or(0);
   tracks.push(json!({"statKey":id,"resolvedTrackId":id,"title":name,"artist":artist,"coverUrl":self.art.get(&id),"seconds":sec,"plays":count}));
  }}
  let mut artists=Vec::new();if let Some(rows)=r["artistSeconds"].as_array(){for row in rows.iter().take(20){if let Some(a)=row.as_array(){let name=a.get(0).and_then(V::as_str).unwrap_or("").to_string();let sec=a.get(1).and_then(V::as_f64).unwrap_or(0.);artists.push(json!({"id":name,"name":name,"localArtistKey":name,"providerId":null,"coverUrl":null,"trackCount":0,"plays":0,"seconds":sec}));}}}
  let mut days=Vec::new();if let (Some(ds),Some(vs))=(r["calendar"].as_array(),r["trend"].as_array()){for (i,d) in ds.iter().enumerate(){let key=d.as_str().unwrap_or("");if key.is_empty(){continue}days.push(json!({"dayKey":key,"seconds":vs.get(i).and_then(V::as_f64).unwrap_or(0.),"plays":0,"skips":0,"completions":0}));}}
  let active=days.iter().filter(|d|n(&d["seconds"])>0.).count() as u32;let best=days.iter().max_by(|a,b|n(&a["seconds"]).partial_cmp(&n(&b["seconds"])).unwrap_or(std::cmp::Ordering::Equal)).cloned();
  let bestday=best.clone();
  let summary=json!({"rangeDays":days.len().max(1),"totalSeconds":total,"activeDays":active,"averageSeconds":if active>0{total/active as f64}else{0.},"longestStreak":0,"bestDay":bestday,"previousPeriodSeconds":r["previous"].as_f64().unwrap_or(0.),"deltaPercent":null,"trendDirection":"same","days":days});
  let date_parts:Vec<i32>=day.split('-').filter_map(|x|x.parse().ok()).collect();
  serde_json::from_value(json!({"utcYear":date_parts.first().copied().unwrap_or(0),"utcMonth":date_parts.get(1).copied().unwrap_or(0),"utcDay":date_parts.get(2).copied().unwrap_or(0),"todayKey":day,"totalSeconds":total,"totalPlays":plays,"distinctTracks":r["unique"].as_u64().unwrap_or(0),"favoriteTrack":tracks.first(),"formats":[],"rhythmRangeDays":days.len().max(1),"rhythmSummary":summary,"rhythmHourly":r["hours"],"rhythmWeekday":[],"footprintDays":days,"footprintActiveDays":active,"footprintLongestStreak":0,"footprintBestDay":best,"rankingsTab":"tracks","rankingsSort":"seconds","rankedTracks":tracks,"rankedArtists":artists,"clearNotice":null})).ok()
 }
 fn album_key(&self,t:&LibraryTrackItem)->String{
 let artist=self.items.get(&t.id).and_then(|v|v["albumartist"].as_str()).filter(|s|!s.is_empty()).unwrap_or(&t.artist);
 format!("{}\u{1f}{}",t.album,artist)
 }
 fn track(&self,id:&str)->LibraryTrackItem{
 let v=self.items.get(id).unwrap_or(&V::Null);let artist=strv(&v["artist"]);
 let title=strv(&v["name"]);let mut album=strv(&v["album"]);if album.is_empty(){album=title.clone()}
 LibraryTrackItem{id:id.into(),title,artist:artist.clone(),album,duration_sec:n(&v["dur"]),format_badge:v["fmt"].as_str().or_else(||v["format"].as_str()).unwrap_or("").to_uppercase(),
 cover_url:self.art.get(id).cloned(),local_artist_links:vec![(artist.clone(),artist)],sample_rate_hz:v["rate"].as_i64(),bit_depth:v["depth"].as_i64(),..Default::default()}
 }
 fn list(&self,key:&str)->Vec<LibraryTrackItem>{ids(&self.data[key]).iter().filter(|id|self.items.contains_key(*id)).map(|id|self.track(id)).collect()}
 fn rebuild(&mut self,cx:&mut Context<Self>){
 self.dirty=false;self.version+=1;
 let mut m=LocalPagesViewModel::default();m.viewport_width_px=self.shell.read(cx).model.window.width;m.theme_mode=if self.dark{ThemeMode::Dark}else{ThemeMode::Light};
 m.home_page_mode=twilight_core::HomePageMode::Local;
 m.content_revision=self.version;m.history_revision=self.version;
 let mut tracks=self.list("library");m.total_library_tracks=tracks.len();m.total_library_duration_sec=tracks.iter().map(|t|t.duration_sec).sum();
 let mut albums=BTreeMap::new();let mut artists=BTreeMap::new();let mut records:HashMap<String,HashSet<String>>=HashMap::new();
 let mut genres=std::collections::BTreeSet::new();
 for t in &tracks{
 let v=&self.items[&t.id];let genre=strv(&v["genre"]);if !genre.is_empty(){genres.insert(genre.clone());}
 let date=strv(&v["date"]);let date=if date.is_empty(){strv(&v["year"])}else{date};
 let key=self.album_key(t);let a=albums.entry(key.clone()).or_insert_with(||AlbumSummaryItem{id:key,title:t.album.clone(),artist:v["albumartist"].as_str().filter(|s|!s.is_empty()).unwrap_or(&t.artist).to_owned(),release_date:(!date.is_empty()).then_some(date),track_count:0,cover_url:t.cover_url.clone(),genre:(!genre.is_empty()).then_some(genre),rating:0,compilation:false});
 a.track_count+=1;if a.cover_url.is_none(){a.cover_url=t.cover_url.clone()}
 let x=artists.entry(t.artist.clone()).or_insert_with(||ArtistProfileModel{id:t.artist.clone(),name:t.artist.clone(),aliases:vec![],bio:String::new(),cover_url:t.cover_url.clone(),album_count:0,track_count:0});
 if x.cover_url.is_none(){x.cover_url=t.cover_url.clone()}
 x.track_count+=1;x.album_count={let r=records.entry(t.artist.clone()).or_default();r.insert(t.album.clone());r.len()};
 }
 m.albums=albums.into_values().collect();m.artists=artists.into_values().collect();
 m.recent_tracks=self.list("history");m.added_tracks=tracks.iter().take(30).cloned().collect();if self.route=="book"{if let Some(a)=self.analytics_model(){m.analytics_v2=a;}}
 m.home_shelves.albums=m.albums.iter().take(20).cloned().collect();
 m.home_shelves.library_revision=self.version as i64;
 m.search_query=self.query.clone();let query=self.query.to_lowercase();
 m.route=R::SongList;
 match self.route.as_str(){
 "home"=>m.route=R::Home,
 "albums"|"artists"=>{
 let a=self.route=="albums";m.song_display_mode=if a{Mode::AlbumGrid}else{Mode::ArtistGrid};
 m.albums.retain(|t|format!("{} {}",t.title,t.artist).to_lowercase().contains(&query)&&self.genre.as_ref().is_none_or(|s|t.genre.as_ref()==Some(s)));
 m.artists.retain(|t|t.name.to_lowercase().contains(&query));
 if self.sort==Sort::NameDesc{m.albums.reverse();m.artists.reverse()}
 m.collection_grid=Some(CollectionGridModel{kind:if a{Kind::Albums}else{Kind::Artists},state:twilight_core::twilight_db::collection_view::State{sort:self.sort,genre:self.genre.clone()},search:self.query.clone(),albums:m.albums.clone(),artists:m.artists.clone(),genres:genres.into_iter().collect(),loading:false,error:None,letter_offsets:None,artwork:Default::default(),artwork_token:None});
 },
 "album"=>{m.detail_section=D::AlbumDetail;m.selected_album=m.albums.iter().find(|a|a.id==self.selected).cloned();tracks.retain(|t|self.album_key(t)==self.selected);tracks.sort_by_key(|t|(n(&self.items[&t.id]["disc"]) as i64,n(&self.items[&t.id]["track"]) as i64));
 m.album_detail_facts=Some(AlbumDetailFacts{duration_sec:tracks.iter().map(|t|t.duration_sec).sum(),formats:tracks.iter().map(|t|t.format_badge.clone()).collect::<std::collections::BTreeSet<_>>().into_iter().collect(),genres:vec![],quality_label:None,genre_separators:"/".into()});},
 "artist"=>{m.detail_section=D::ArtistDetail;m.selected_artist=m.artists.iter().find(|a|a.id==self.selected).cloned();tracks.retain(|t|t.artist==self.selected);m.albums.retain(|a|tracks.iter().any(|t|self.album_key(t)==a.id))},
 "recent"=>{m.route=R::RecentPlayback;tracks=m.recent_tracks.clone()},
 "book"=>{m.route=R::ListeningAnalytics;},
 "favorite"=>{tracks=self.list("favorites");tracks.extend(self.list("liked"))},
 "lists"=>{m.route=R::Playlists;tracks.clear();m.playlists=self.list("results").into_iter().map(|t|PlaylistCardItem{id:t.id.clone(),title:t.title,track_count:t.artist.split_whitespace().next().unwrap_or("").parse().unwrap_or(0),is_aggregate:false,pinned:false,rule_summary:None,cover_url:t.cover_url,external_source_label:Some("网易云音乐".into())}).collect()},
 "daily"|"playlist"=>{tracks=self.list("results");m.total_library_tracks=tracks.len()},
 _=>{}
 }
 if !query.is_empty(){tracks.retain(|t|format!("{} {} {}",t.title,t.artist,t.album).to_lowercase().contains(&query))}
 self.rows=tracks.iter().map(|t|t.id.clone()).collect();
 let mut req=vec![];
 for id in std::iter::once(strv(&self.data["current"])).chain(m.recent_tracks.iter().map(|t|t.id.clone())).chain(self.rows.iter().cloned()).chain(m.playlists.iter().map(|t|t.id.clone())){
 if !id.is_empty()&&self.requested.insert(id.clone()){req.push(id)}
 }
 if matches!(self.route.as_str(),"artist"|"album"){if let Some(id)=self.rows.first(){if self.requested.insert(format!("large:{id}")){self.engine(json!(["sleeves",[id]]))}}}
 for chunk in req.chunks(16){self.engine(json!(["tiles",chunk]))}
 m.tracks=tracks.iter().take(140).cloned().collect();let tracks=Arc::new(tracks);
 let rows=LibraryRowsSource{total:tracks.len(),sample:None,read_render:None,read:Arc::new(move|range|Ok(range.filter_map(|i|tracks.get(i).cloned().map(|t|(i,t))).collect()))};
 let route=self.route.clone();
 self.page.update(cx,|p,c|{p.update_model(m);p.set_library_rows(rows);c.notify()});
 self.shell.update(cx,|sh,c|{sh.model.active_page_id=match route.as_str(){"album"=>"albums".into(),"artist"=>"artists".into(),"playlist"=>"lists".into(),_=>route};sh.model.can_go_back=!self.trail.is_empty();c.notify()});
 }

 fn transport(&mut self,cx:&mut Context<Self>){
 let d=&self.data;let id=strv(&d["current"]);let track=self.track(&id);
 let playing=d["paused"]==false;let position=n(&d["pos"]);let volume=n(&d["volume"])/100.;
 let duration=d["duration"].as_f64().unwrap_or(track.duration_sec);let liked=["favorites","liked"].iter().any(|k|d[*k].as_array().is_some_and(|a|a.contains(&d["current"])));
 self.shell.update(cx,|sh,c|{
 let m=&mut sh.model;let p=&mut m.playback;
 p.is_playing=playing;p.track_id=(!id.is_empty()).then(||id.clone());p.title=track.title.clone();p.artist=track.artist.clone();p.album=track.album.clone();p.cover_url=track.cover_url.clone();
 p.volume=volume as f32;p.muted=volume==0.;p.is_favorite=liked;p.favorite_supported=true;p.position_sec=position;p.duration_sec=duration;
 p.play_mode=match n(&d["mode"])as u8{1=>PlayModeKind::Shuffle,2=>PlayModeKind::RepeatOne,_=>PlayModeKind::Sequential};
 m.logged_in_label=d["account"].as_str().filter(|a|!a.is_empty()).map(String::from);
 m.theme_mode=if self.dark{ThemeMode::Dark}else{ThemeMode::Light};m.scanning_label=if d["busy"]==true{Some("正在加载…".into())}else{None};c.notify()});
 self.page.update(cx,|p,c|{let m=&mut p.model;
 m.active_track_id=(!id.is_empty()).then(||id.clone());m.active_track=(!id.is_empty()).then_some(track);m.playback.is_playing=playing;m.playback.position_sec=position;m.playback.duration_sec=duration;m.playback.is_favorite=liked;m.playback.volume=volume;m.playback.queue_total=d["queue"].as_array().map_or(0,Vec::len);
 if m.route==R::Home{c.notify()}});
 }
 fn on_shell(&mut self,a:S,w:&mut Window,cx:&mut Context<Self>){
 match a{
 S::SelectPage(id)=>self.go(&id,""),S::NavigateBack|S::ExitPlayingPage=>self.back(),
 S::WindowClose=>cx.quit(),S::WindowMinimize=>w.minimize_window(),S::WindowMaximizeOrRestore=>if w.is_maximized(){show(w,9)}else{w.zoom_window()},
 S::OpenPlayingPage|S::TogglePlayingPage=>self.go("playing",""),
 S::TogglePlayPause=>self.pause(),S::NextTrack=>self.engine(json!(["next"])),S::PreviousTrack=>self.engine(json!(["prev"])),
 S::SeekRatio(r)=>self.engine(json!(["seek",f64::from(r)*self.shell.read(cx).model.playback.duration_sec])),
 S::ToggleFavorite|S::ToggleOccurrenceFavorite(_)=>self.heart(&strv(&self.data["current"])),
 S::CyclePlayMode=>self.engine(json!(["mode"])),
 S::OpenPlaybackArtist{name,..}=>self.go("artist",&name),
 S::ToggleQueueDrawer=>self.queue(),
 S::ToggleVolumeDrawer=>self.shell.update(cx,|s,c|{s.model.volume_drawer_open=!s.model.volume_drawer_open;c.notify()}),
 S::DismissPlaybackDrawers=>self.shell.update(cx,|s,c|{s.model.volume_drawer_open=false;c.notify()}),
 S::SetVolume(v)=>self.engine(json!(["volume_set",(v*100.).round()])),
 S::StepVolume(v)=>self.engine(json!(["vol",v])),
 S::SetVolumeUnity=>self.engine(json!(["volume_set",100])),
 S::ToggleMute=>{let v=n(&self.data["volume"]);if v>0.{self.data["last"]=json!(v)}self.engine(json!(["volume_set",if v>0.{0.}else{n(&self.data["last"])}]))},
 S::ToggleMenu=>self.shell.update(cx,|s,c|{s.model.menu_open=!s.model.menu_open;c.notify()}),
 S::OpenLogin=>self.open("login"),S::OpenTool(Tool::Appearance)=>self.open("look"),S::OpenTool(Tool::Zones)=>self.go("room",""),
 S::OpenTool(Tool::Dsp)|S::OpenEqualizer|S::OpenDspSettings=>self.stage(json!(["desk","mastering"])),
 S::OpenMiniPlayer=>{let _=self.tx.send(json!(["mini"]));},S::ToggleHifiPanel|S::OpenPlaybackSettings|S::OpenTool(Tool::Settings)=>self.open("audio"),
 S::OpenImportDialog=>self.open("local"),S::ToggleNotifications=>self.go("room",""),
 _=>self.toast("此项需要 Echo 独立服务，当前使用音趴播放引擎")
 }
 }
 fn on_page(&mut self,a:L,cx:&mut Context<Self>){
 match a{
 L::NavigatePage(s)=>self.go(&s,""),L::HomeShelfRoute(s)=>self.go(s,""),
 L::OpenAlbum(id)=>self.go("album",&id),L::OpenArtist(id)|L::OpenArtistByName(id)=>self.go("artist",&id),L::OpenPlaylist(id)=>self.go("playlist",&id),
 L::NavigateRoute(r)=>self.go(match r{R::Home=>"home",R::Playlists=>"lists",R::SongList=>"allSongs",R::RecentPlayback=>"recent",R::ListeningAnalytics=>"book"},""),
 L::SetDisplayMode(m)=>self.go(match m{Mode::AlbumGrid=>"albums",Mode::ArtistGrid=>"artists",_=>"allSongs"},""),
 L::SetDetailSection(D::Tracks)=>self.back(),
 L::SetSearchQuery(s)|L::SetPlaylistSearch(s)=>{self.query=s;self.dirty=true},
 L::SetCollectionSort(s)=>{self.sort=s;self.dirty=true},L::SetCollectionGenre(s)=>{self.genre=(!s.is_empty()).then_some(s);self.dirty=true},
 L::ToggleOnlineSearch=>self.open("search"),
 L::PlayAllTracks|L::PlayAggregateAll=>if let Some(id)=self.rows.first(){self.play(id)},
 L::ShuffleAllTracks=>self.engine(json!(["shuffle",self.rows])),
 L::PlayTrack(id)=>self.play(&id),
 L::TrackClick{track_id:id,count,..}=>if count>=2{self.play(&id)}else if let Some(i)=self.rows.iter().position(|v|v==&id){self.page.update(cx,|p,c|{p.selection.select_single(i);c.notify()})},
 L::CatalogRow{id,index,gesture}=>match gesture{
 Gesture::Click{count,control,shift} if count<2=>self.page.update(cx,|p,c|{if control{p.selection.toggle_index(index)}else if shift{p.selection.select_range_to(index)}else{p.selection.select_single(index)}c.notify()}),
 Gesture::Toggle=>self.page.update(cx,|p,c|{p.selection.toggle_index(index);c.notify()}),
 Gesture::Artist=>self.go("artist",&self.track(&id).artist),Gesture::Album=>self.go("album",&self.album_key(&self.track(&id))),
 Gesture::Info=>self.stage(json!(["detail","song",id])),_=>self.play(&id)},
 L::SelectWholeCatalog=>self.page.update(cx,|p,c|{p.selection.select_all();c.notify()}),
 L::OpenTrackContext{track_id,..}=>self.stage(json!(["detail","song",track_id])),
 L::ToggleDashboardCurrent(id)|L::TogglePlayPauseHero(id)=>if self.data["current"]==id||id.is_empty(){self.pause()}else{self.play(&id)},
 L::HomeShelfQueue{album,track,..}=>if let Some(t)=track{self.play(&t)}else if let Some(a)=album{self.go("album",&a)},
 L::StepPlayback(n)=>self.engine(json!([if n<0{"prev"}else{"next"}])),
 L::SeekPlaybackRatio(v)=>self.engine(json!(["seek",v*self.shell.read(cx).model.playback.duration_sec])),
 L::SetPlaybackVolume(v)=>self.engine(json!(["volume_set",(v*100.).round()])),
 L::TogglePlaybackMute=>{let v=n(&self.data["volume"]);if v>0.{self.data["last"]=json!(v)}self.engine(json!(["volume_set",if v>0.{0.}else{n(&self.data["last"])}]))},
 L::CyclePlayMode=>self.engine(json!(["mode"])),L::TogglePlaybackFavorite(id)=>self.heart(&id.unwrap_or_else(||strv(&self.data["current"]))),
 L::OpenQueueDrawer=>self.queue(),L::OpenPlayingLyrics=>self.go("playing",""),
 L::OpenAudioPanel=>self.open("audio"),L::RefreshLibrary=>self.engine(json!(["scan"])),
 L::OpenOnlineConnect|L::OpenOnlineLogin(_)=>self.open("login"),L::OpenImportSettings=>self.open("local"),
 L::ReportError(s)=>self.toast(&s),L::DismissContext=>{}, _=>self.toast("当前音趴引擎尚未接入这项操作")
 }
 }
 fn poll(&mut self,batch:Vec<Event>,w:&mut Window,cx:&mut Context<Self>){
 if batch.iter().any(|v|matches!(v,Event::Shell(_)|Event::Page(_))){self.bounds=frame::read(w)}
 let mut update=false;
 for event in batch{
 match event{
 Event::Exit=>{cx.quit();return},
 Event::Shell(a)=>self.on_shell(a,w,cx),Event::Page(a)=>self.on_page(a,cx),
 Event::Data(mut v)=>{
 if let Some(b)=v["stage"].as_bool(){self.hidden=b;if b{show(w,0)}else{frame::apply(w,&v["bounds"]);show(w,5);let r=strv(&v["route"]);if !r.is_empty()&&r!="home"{self.go(if r=="library"{"albums"}else{&r},"")}}continue}
 if let Some(b)=v["dark"].as_bool(){if self.dark!=b{self.dark=b;set_theme(cx,b,self.accent.clone());self.dirty=true}}
 if let Some(ink)=v.get("ink").and_then(accent_from_ink){if self.accent.as_deref()!=Some(ink.as_str()){self.accent=Some(ink);set_theme(cx,self.dark,self.accent.clone());self.dirty=true}}
 if let Some(msg)=v["note"].as_str(){self.toast(msg)}
 if let Some(arr)=v["items"].as_array(){for t in arr{self.items.insert(strv(&t["id"]),t.clone());}v.as_object_mut().unwrap().remove("items");}
 if let Some(tile)=v["tile"].as_array(){let path=strv(&tile[1]);if !path.is_empty(){let id=strv(&tile[0]);if let Some(k)=id.strip_prefix("large:"){self.art.insert(k.into(),path);}else{self.art.entry(id).or_insert(path);}self.dirty=true}continue}
 if ["library","results","history","favorites","liked"].iter().any(|k|v.get(k).is_some()){self.dirty=true}
 if v.get("current").is_some(){let id=strv(&v["current"]);if !id.is_empty()&&self.requested.insert(format!("large:{id}")){self.engine(json!(["sleeves",[id]]))}self.data["duration"]=V::Null;}
 self.data.as_object_mut().unwrap().append(v.as_object_mut().unwrap());update=true;
 }
 }
 }
 if self.dirty{self.rebuild(cx);update=true}
 if update{self.transport(cx)}
 if !self.notice.is_empty()&&self.deadline<std::time::Instant::now(){self.notice.clear();cx.notify()}
 if !self.notice.is_empty(){cx.notify()}
 }
}
impl Render for Music{
 fn render(&mut self,w:&mut Window,cx:&mut Context<Self>)->impl IntoElement{
 let sz=w.viewport_size();
 self.shell.update(cx,|s,_|{s.set_viewport_size(sz.width.into(),sz.height.into());s.model.window.maximized=w.is_maximized()});
 let cw=self.shell.read(cx).resolve_geometry_with_theme(ActiveThemeState::try_global(cx)).content_rect.width;
 self.page.update(cx,|p,_|{p.home_host_width=Some(cw);p.model.viewport_width_px=sz.width.into()});
 let mut root=div().size_full().relative().child(self.shell.clone()).on_key_down(cx.listener(|p,e:&KeyDownEvent,_,_|{
 let k=e.keystroke.key.as_str();if k=="escape"{p.back()}else if e.keystroke.modifiers.control&&k=="f"{p.open("search")}
 }));
 if !self.notice.is_empty(){root=root.child(div().absolute().bottom(px(104.)).left(px(160.)).rounded_lg().p_3().bg(rgba(0x182332eb)).text_color(white()).child(self.notice.clone()))}
 root
 }
}

fn embedded_button(label: &str, action: S, tx: &Sender<Event>, accent: Hsla) -> AnyElement {
 let tx=tx.clone(); let id=format!("mp-embedded-{label}");
 div().id(id).flex().items_center().justify_center().h(px(42.)).px(px(18.)).rounded_full()
   .bg(accent.opacity(0.16)).border_1().border_color(accent.opacity(0.32)).cursor_pointer()
   .hover(|v|v.bg(accent.opacity(0.26)))
   .on_click(move|_,_,_|{let _=tx.send(Event::Shell(action.clone()));})
   .text_color(accent).text_size(px(14.)).font_weight(FontWeight::MEDIUM).child(label.to_string()).into_any_element()
}

fn embedded_playback(model: &ShellViewModel, geom: &ResolvedShellGeometry, tx: &Sender<Event>) -> AnyElement {
 let pb=&model.playback;
 let title=if pb.title.is_empty(){"未播放"}else{pb.title.as_str()};
 let artist=if pb.artist.is_empty(){"音趴"}else{pb.artist.as_str()};
 let duration=pb.duration_sec.max(0.001);
 let ratio=(pb.position_sec/duration).clamp(0.,1.) as f32;
 let accent: Hsla=rgb(0x3d72c7).into();
 let cover:AnyElement=match pb.cover_url.as_deref().filter(|s|!s.is_empty()) {
  Some(s)=>gpui::img(twilight_ui::resolve_image_source(s)).size_full().rounded(px(24.)).object_fit(ObjectFit::Cover).into_any_element(),
  None=>div().size_full().rounded(px(24.)).bg(rgb(0x263c67)).child(div().text_size(px(26.)).text_color(rgb(0xc9e1ff)).child("音趴")).into_any_element(),
 };
 let width=geom.content_rect.width.max(760.);
 let cover_size=(width*0.28).clamp(230.,390.);
 let lyric=pb.attached_lyric_line.clone().unwrap_or_else(||"准备好一起听".into());
 let mut body=div().id("mp-embedded-playback").size_full().flex().flex_col().overflow_y_scroll()
   .px(px(28.)).pt(px(30.)).pb(px(112.)).gap(px(22.))
   .bg(linear_gradient(90.,linear_color_stop(rgba(0xeaf1f8d8),0.),linear_color_stop(rgba(0xc3d9e8b8),1.)) );
 let title_row=div().w_full().flex().items_center().justify_between()
   .child(div().flex().flex_col().gap(px(5.)).child(div().text_size(px(13.)).text_color(rgb(0x64748b)).child("正在播放"))
     .child(div().text_size(px(34.)).font_weight(FontWeight::BOLD).text_color(rgb(0x12233a)).child(title.to_string()))
     .child(div().text_size(px(17.)).text_color(rgb(0x506680)).child(format!("{artist} · {}",pb.album))) )
   .child(embedded_button("沉浸播放",S::OpenPlayingPage,tx,accent));
 let art=div().flex_none().size(px(cover_size)).rounded(px(24.)).shadow_2xl().child(cover);
 let lyrics=div().flex_1().min_w(px(260.)).flex().flex_col().justify_center().gap(px(20.))
   .child(div().text_size(px(19.)).text_color(rgb(0x95a3b7)).child("歌词"))
   .child(div().text_size(px(27.)).font_weight(FontWeight::MEDIUM).text_color(accent).child(lyric))
   .child(div().text_size(px(18.)).text_color(rgb(0x8392a6)).child("向着下一段旋律出发"));
 let center=div().w_full().flex().items_center().gap(px(34.)).child(lyrics).child(art);
 let transport=div().w_full().flex().items_center().gap(px(12.))
   .child(embedded_button("上一首",S::PreviousTrack,tx,accent))
   .child(embedded_button(if pb.is_playing{"暂停"}else{"播放"},S::TogglePlayPause,tx,accent))
   .child(embedded_button("下一首",S::NextTrack,tx,accent))
   .child(embedded_button(if pb.is_favorite{"已红心"}else{"红心"},S::ToggleFavorite,tx,accent))
   .child(embedded_button("待播",S::ToggleQueueDrawer,tx,accent));
 let progress=div().w_full().flex().items_center().gap(px(12.)).child(div().text_size(px(12.)).text_color(rgb(0x6d7f95)).child(format!("{:02}:{:02}",(pb.position_sec as u64)/60,(pb.position_sec as u64)%60)))
   .child(div().flex_1().h(px(6.)).rounded_full().bg(rgb(0xc5d2e0)).child(div().h_full().w(relative(ratio)).rounded_full().bg(accent)))
   .child(div().text_size(px(12.)).text_color(rgb(0x6d7f95)).child(format!("{:02}:{:02}",(pb.duration_sec as u64)/60,(pb.duration_sec as u64)%60)));
 body=body.child(title_row).child(center).child(transport).child(progress);
 body.into_any_element()
}

fn main(){
 let root=std::env::current_exe().unwrap().parent().unwrap().to_path_buf();
 std::env::set_current_dir(&root).unwrap();
 let mut cmd=Command::new(root.join("mp-core.exe"));cmd.arg("--echo-host");
 if std::env::args().any(|s|s=="--quiet-test"){cmd.arg("--quiet-test");}
 let mut child=cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).creation_flags(0x08000000).spawn().expect("mp-core.exe");
 let (send,rx)=channel();let (tx,commands)=channel::<V>();let mut pipe=child.stdin.take().unwrap();let out=child.stdout.take().unwrap();let events=send.clone();
 std::thread::spawn(move||{for a in commands{if writeln!(pipe,"{a}").is_err(){break}}});
 std::thread::spawn(move||{for l in BufReader::new(out).lines().map_while(Result::ok){if let Ok(v)=serde_json::from_str::<V>(&l){if events.send(Event::Data(v)).is_err(){break}}}let _=events.send(Event::Exit);let _=child.wait();});
 gpui_platform::application().run(move|cx|{
 gpui_tokio::init(cx);let _=fonts::register_bundled_fonts(cx);ActiveLocaleState::init_global(cx,UiLocale::ZhCn);set_theme(cx,false,None);
 let bounds=Bounds::centered(None,size(px(1230.),px(770.)),cx);
 cx.open_window(WindowOptions{titlebar:None,window_bounds:Some(WindowBounds::Windowed(bounds)),window_min_size:Some(size(px(980.),px(625.))),..Default::default()},move|w,cx|{
 w.set_window_title("音趴 · Echo 预览");
 let navtx=send.clone();
 let page_tx=send.clone();
 let p=cx.new(|_|LocalPagesView::new(Default::default(),LocalPagesActions::with_handler(move|a|{let _=page_tx.send(Event::Page(a.clone()));})));
 let mut model=ShellViewModel::default();model.locale=twilight_core::AppLocale::ZhCn;model.pages=nav();model.theme_mode=ThemeMode::Light;model.login_button_hint="网易云音乐".into();
 let mut sh=AppShellView::with_model(&twilight_core::CoreRuntimeInfo{app_version:"音趴",audio_engine_version:"mpv"},model,ShellActions::with_handler(move|a|{let _=navtx.send(Event::Shell(a.clone()));}));
 let mounted=p.clone();
 let embedded_tx=send.clone();
 sh.set_content_renderer(Arc::new(move|model,geom|{
  if model.active_page_id=="home" && !model.window.immersive && model.playback.track_id.is_some(){
   embedded_playback(model,geom,&embedded_tx)
  }else{mounted.clone().into_any_element()}
 }));
 let shell=cx.new(|_|sh);
 cx.new(|cx:&mut Context<Music>|{
 cx.spawn_in(w,async move |this,app|{loop{
 app.background_executor().timer(Duration::from_millis(24)).await;
 let batch:Vec<_>=rx.try_iter().collect();
 if app.update(|w,c|this.update(c,|p,cx|{if !batch.is_empty()||p.dirty||!p.notice.is_empty(){p.poll(batch,w,cx)}})).is_err(){return}
 }}).detach();
 Music{bounds:V::Null,shell,page:p,tx,data:json!({}),items:HashMap::new(),art:HashMap::new(),rows:vec![],route:"home".into(),selected:String::new(),trail:vec![],query:String::new(),sort:Sort::NameAsc,genre:None,version:0,requested:HashSet::new(),hidden:false,remote:String::new(),dirty:true,dark:false,accent:None,notice:String::new(),deadline:std::time::Instant::now()}
 })
 }).detach();cx.on_window_closed(|cx,_|{if cx.windows().is_empty(){cx.quit()}}).detach();cx.activate(true)
 });
}



