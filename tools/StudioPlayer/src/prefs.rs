use super::*;
use crate::{controls::*,design::*};
const PAGES:[(&str,&str,&str);8]=[
 ("audio","headphones","播放与音频"),("lyrics","lyrics","歌词"),("look","palette","外观与背景"),
 ("book","chart","音乐档案"),("storage","folder","本地音乐库"),("login","user","账号与歌单"),
 ("privacy","privacy","隐私与数据"),("keys","keyboard","键盘快捷键")
];
const QUALITY:[(&str,&str);4]=[("standard","标准"),("higher","较高"),("exhigh","极高"),("lossless","无损")];
impl Player{
 pub fn settings(&self,x:f32,y:f32,c:&mut Context<Self>)->Div{
  let [_,_,w,h]=self.frame_rect();
  let dark=self.dark();
  let tab=self.tab.as_str();let key=if tab=="devices"{"audio"}else{tab};
  let title=PAGES.iter().find(|e|e.0==key).map(|v|v.2).unwrap_or("设置");
  let selected=if tab=="devices"{"音频输出"}else{title};
  let mut pane=self.frame_base(x,y,w,h,26.);
  let rail=self.shared_rail(key,h,c);
  let (pw,ph)=(w-242.,h-14.);let inner=pw-68.;
  let mut content=r(234.,6.,pw,ph).rounded(px(19.)).bg(self.wash()).border_1().border_color(self.faint());
  let mut body=r(24.,0.,inner,1200.);
  body=body.child(line(0.,0.,inner-32.,63.,20.,700.,selected))
    .child(r(0.,62.,inner,1.).bg(self.faint()));
  let (body,end)=match tab{
   "look"=>self.appearance(body,inner,c),"lyrics"=>self.lyric_prefs(body,inner,c),
   "audio"|"devices"=>self.audio_prefs(body,inner,c),"keys"=>self.shortcut_prefs(body,inner,c),
   "privacy"=>self.privacy_prefs(body,inner,c),"storage"=>self.library_prefs(body,inner,c),
   _=>self.login_prefs(body,inner,c),
  };
  let body=r(0.,0.,pw-2.,end).child(self.view_transition(body));
  content=content.child(self.scroll_view(0.,0.,pw-2.,ph-3.,end,body,c));
  pane=pane.child(rail).child(content)
   .child(icon_action("close",w-53.,18.,32.,12.,ink(dark),json!(["close"]),c));
  pane
 }
 fn appearance(&self,mut page:Div,w:f32,c:&mut Context<Self>)->(Div,f32){
   let dark=self.dark();let f=&self.data["prefs"];let color=match num(&f["tint"])as u32{0=>GREEN,x=>x};
   page=page.child(line(0.,79.,w,25.,16.,650.,"外观模式"))
    .child(self.chip(0.,111.,52.,32.,"浅色",!dark,json!(["prefs","dark",false]),c))
    .child(self.chip(60.,111.,54.,32.,"深色",dark,json!(["prefs","dark",true]),c))
    .child(line(0.,163.,w,24.,16.,650.,"主题色"))
    .child(self.small_action(w-103.,163.,103.,24.,"恢复默认主题色",json!(["prefs","tint",0]),c))
    .child(line(0.,195.,w,22.,14.,400.,"为你的音乐客厅选择一种颜色，仅影响当前播放器。").text_color(rgb(self.subtext())));
   for(i,rgb0)in [GREEN,0x2788d8,0x7e5ad8,0xdf6a26,0xdd4479,0x566e87].into_iter().enumerate(){
    let x=i as f32*48.;
    let mut circle=press(x,232.,36.,36.,json!(["prefs","tint",rgb0]),c).bg(rgb(rgb0)).rounded_full()
     .hover(|a|a.shadow(vec![shadow(0x111e33,0.24,3.,12.,0.)]));
    if color==rgb0{
      page=page.child(r(x-5.,227.,46.,46.).rounded_full().border_2().border_color(rgb(rgb0)).bg(white()));
      circle=circle.child(icon("tick",8.,8.,20.,0xffffff));
    }
    page=page.child(circle);
   }
   page=page.child(press(0.,284.,w,66.,json!(["menu","color"]),c).rounded(px(12.))
    .bg(rgb(if dark{0x1c4646}else{0xeef5f9})).child(r(12.,12.,42.,42.).rounded(px(10.)).bg(rgb(color)))
    .child(line(66.,10.,300.,25.,14.,600.,"自定义颜色"))
    .child(line(66.,35.,300.,20.,12.,400.,format!("#{color:06X}")).text_color(rgb(self.subtext()))));
   let extra=if self.ui.controls.menu=="color"{
    for(i,(k,name,shift))in [("red","红",16),("green","绿",8),("blue","蓝",0)].into_iter().enumerate(){
     let y=360.+35.*i as f32;let n=(color>>shift)&255;
     page=page.child(line(0.,y,36.,30.,13.,500.,name))
      .child(self.slider(32.,y+15.,w-86.,k,[0.,255.,1.],n as f32,c))
      .child(line(w-48.,y,48.,30.,13.,500.,n.to_string()).text_right());
    }
    114.
   }else{0.};
   let y=366.+extra;
   page=page.child(line(0.,y,w,24.,14.,650.,"背景与毛玻璃"))
    .child(self.small_action(w-76.,y,76.,24.,"恢复默认",json!(["reset_display","look"]),c))
    .child(self.setting(y+32.,w,"animated","动态封面",c))
    .child(self.setting(y+62.,w,"pulse","音乐律动",c))
    .child(line(0.,y+92.,w,23.,12.,400.,"开启后，封面周围的光晕会随歌曲的低频起伏。").text_color(rgb(self.subtext())));
   for(i,(key,name,range))in [("intensity","背景强度",[0.,150.,5.]),("speed","背景流动速度",[0.,200.,10.]),("blur","毛玻璃模糊",[0.,200.,5.])].into_iter().enumerate(){
     let v=num(&f[key]);let yy=y+123.+60.*i as f32;
     page=page.child(line(0.,yy,w-140.,24.,13.,440.,name))
        .child(line(w-74.,yy,74.,24.,13.,400.,if i==1{format!("{:0.1}×",v/100.)}else{format!("{}%",v as i32)}).text_right())
        .child(self.slider(0.,yy+37.,w,key,range,v,c));
     if i==1{page=page.child(self.chip(w-98.,yy,44.,24.,if v==0.{"继续"}else{"冻结"},false,json!(["freeze"]),c).border_color(rgb(self.tone())).text_color(rgb(self.tone())))}
   }
   page=page.child(self.setting(y+305.,w,"reduced","减少动态效果",c));
   (page,y+362.)
 }
 fn lyric_prefs(&self,mut page:Div,w:f32,c:&mut Context<Self>)->(Div,f32){
   let size=num(&self.data["prefs"]["size"]);let v=num(&self.data["offset"]);
   page=page.child(line(0.,79.,w,24.,14.,650.,"歌词显示"))
    .child(self.small_action(w-76.,79.,76.,24.,"恢复默认",json!(["reset_display","lyrics"]),c))
    .child(line(0.,112.,w,21.,13.,440.,"歌词字号"))
    .child(line(w-76.,112.,76.,21.,13.,400.,format!("{}%",size as i32)).text_right())
    .child(self.slider(0.,150.,w,"size",[75.,150.,5.],size,c));
   for(i,(k,title))in [("original","显示原文"),("translation","显示翻译"),("roman","显示罗马音"),("words","逐字高亮")].into_iter().enumerate(){
     page=page.child(self.setting(169.+i as f32*26.,w,k,title,c))
   }
   page=page.child(line(0.,277.,w,24.,13.,450.,"歌词时间偏移"))
      .child(line(w-115.,277.,115.,24.,13.,400.,format!("{v:0.1} 秒")).text_right())
      .child(self.slider(0.,316.,w,"offset",[-5.,5.,0.1],v,c));
   for(i,n)in [-0.5,-0.1,0.,0.1,0.5].into_iter().enumerate(){
    let x=(w-46.)*0.25*i as f32;
    page=page.child(self.chip(x,333.,46.,24.,if i==2{"归零".into()}else{format!("{n:+0.1}s")},false,json!(["offset_set",if i==2{0.}else{v+n}]),c));
   }
   page=page.child(line(0.,372.,w,23.,13.,430.,"正值提前，负值延后。仅带字级时间的歌词启用逐字高亮。").text_color(rgb(self.subtext())));
   (page,422.)
 }


 fn audio_prefs(&self,mut page:Div,w:f32,c:&mut Context<Self>)->(Div,f32){
  let d=&self.data;let exclusive=d["exclusive"]==true;let tone=self.tone();
  let muted=self.subtext();let v=num(&d["volume"]);let paused=d["paused"]!=false;
  let devices=arr(&d["devices"]);let info=&d["outputInfo"];
  let selected=devices.iter().find(|item|item["name"]==d["device"]&&item["name"]!="auto").map(|item|s(&item["description"])).unwrap_or("系统默认");
  if self.tab=="devices"{
    page=page.child(self.small_action(0.,78.,68.,30.,"返回",json!(["open","audio"]),c))
     .child(self.small_action(w-92.,78.,92.,30.,"刷新设备",json!(["devices"]),c))
     .child(line(0.,120.,w,27.,16.,650.,"WASAPI 输出设备"));
    for(i,dev)in devices.iter().enumerate(){
     let y=158.+45.*i as f32;
     let name=if dev["name"]=="auto"{"系统默认"}else{s(&dev["description"])};
     let chosen=d["device"]==dev["name"];
     let mut boxx=press(0.,y,w,40.,json!(["output",dev["name"],exclusive]),c).rounded(px(11.))
       .hover(move|e|e.bg(alpha(tone,0.13))).child(line(40.,0.,w-56.,40.,14.,500.,name.to_string()));
     if chosen{boxx=boxx.bg(self.wash()).child(icon("tick",12.,11.,18.,tone))}
     page=page.child(boxx)
    }
    let y=168.+45.*devices.len()as f32;
    page=page.child(line(0.,y,w,32.,15.,600.,"独占输出"))
      .child(self.toggle(w-26.,y+8.,exclusive,json!(["output",d["device"],!exclusive]),c))
      .child(line(0.,y+36.,w,23.,13.,400.,"切换会重新打开 mpv。独占期间其他程序可能无声。").text_color(rgb(muted)))
      .child(r(0.,y+78.,w,1.).bg(self.faint()))
      .child(line(0.,y+94.,w,28.,16.,650.,"当前音频信息"));
    for(i,(key,value))in [
      ("设备",selected.to_owned()),("编码",s(&info["codec"]).to_owned()),
      ("源采样率",if num(&info["sourceHz"])>0.{format!("{} Hz · {}",num(&info["sourceHz"]),s(&info["sourceFmt"]))}else{String::new()}),
      ("处理",format!("{} · 音量 {}%",s(&info["processing"]),v as i32)),
      ("输出格式",s(&info["format"]).to_owned()),
      ("输出采样率",if num(&info["hz"])>0.{format!("{} Hz",num(&info["hz"]))}else{String::new()}),
      ("声道",s(&info["channels"]).to_owned()),
      ("码率",if num(&info["kbps"])>0.{format!("{} kbps",num(&info["kbps"]))}else{String::new()}),
      ("独占请求",if exclusive{"已请求，设备实际状态未知"}else{"关闭"}.to_string())].into_iter().enumerate(){
      let yy=y+135.+i as f32*32.;
      page=page.child(line(0.,yy,94.,26.,14.,400.,key).text_color(rgb(muted)))
        .child(line(100.,yy,w-100.,26.,14.,500.,if value.is_empty(){"—".into()}else{value}).text_right())
    }
    return(page,y+470.)
  }
  let title=if exclusive{"mpv · 独占"}else{"mpv · 共享"};
  page=page.child(line(0.,80.,w,44.,14.,550.,"本机播放"))
    .child(press(w-118.,86.,118.,32.,json!(["pause"]),c).rounded_full().bg(self.wash())
       .child(icon(if paused{"play"}else{"pause"},14.,7.,18.,ink(self.dark())))
       .child(line(37.,0.,78.,32.,14.,620.,if paused{"继续播放"}else{"暂停播放"})))
    .child(r(0.,125.,w,1.).bg(self.faint()))
    .child(line(0.,126.,w-152.,46.,14.,550.,"音频输出"))
    .child(press(w-143.,126.,143.,46.,json!(["open","devices"]),c).rounded(px(12.)).hover(|e|e.bg(rgba(0xffffff31)))
       .child(icon("gear",21.,16.,14.,ink(self.dark())))
       .child(line(43.,0.,92.,46.,14.,630.,title)))
    .child(r(0.,173.,w,1.).bg(self.faint()))
    .child(line(0.,187.,w,23.,14.,540.,"播放器音量"))
    .child(line(w-82.,187.,82.,23.,13.,450.,format!("{}%",v as i32)).text_right())
    .child(self.slider(0.,222.,w,"volume",[0.,100.,1.],v,c))
    .child(line(0.,238.,w,23.,13.,400.,selected.to_owned()).text_color(rgb(muted)))
    .child(r(0.,276.,w,1.).bg(self.faint()))
    .child(self.setting(291.,w,"media","系统媒体控制",c))
    .child(self.setting(324.,w,"floating","迷你播放器",c))
    .child(self.small_action(135.,359.,126.,32.,if d["roomActive"]==true{"退出同听"}else{"连接本机房间"},if d["roomActive"]==true{json!(["leave"])}else{json!(["join","http://127.0.0.1:5000"])},c))
    .child(line(0.,390.,w,22.,12.,430.,(if d["roomActive"]==true{s(&d["roomStatus"])}else{"首次复制房间地址加入，之后可用 Ctrl+J 同听或退出。"}).to_owned()).text_color(rgb(muted)))
    .child(self.small_action(0.,359.,113.,32.,"键盘快捷键",json!(["open","keys"]),c))
    .child(line(0.,413.,w,26.,16.,620.,"播放音质"))
    .child(line(0.,445.,w,22.,14.,400.,"仅影响本机网易云播放。实际音质取决于音源与账号权限。").text_color(rgb(muted)));
  if d["roomActive"]!=true{
    page=page.child(self.small_action(270.,359.,w-270.,32.,"从剪贴板加入",json!(["join_clip"]),c))
  }
  let label=QUALITY.iter().find(|e|d["prefs"]["quality"]==e.0).map(|v|v.1).unwrap_or("无损");
  page=page.child(press(0.,477.,w,40.,json!(["menu","quality"]),c).rounded(px(12.))
     .bg(alpha(if self.dark(){0x1b2938}else{0xffffff},0.42)).border_1().border_color(self.faint())
     .child(line(16.,0.,w-56.,38.,16.,450.,label)).child(icon("down",w-31.,10.,18.,ink(self.dark()))));
  let mut end=542.;
  if self.ui.controls.menu=="quality"{
   for(k,label)in QUALITY{
    let here=d["prefs"]["quality"]==k;
    let mut row=press(0.,end,w,37.,json!(["prefs","quality",k]),c)
       .rounded(px(8.)).hover(move|e|e.bg(alpha(tone,0.16))).child(line(14.,0.,w-60.,37.,14.,530.,label));
    if here{row=row.child(icon("tick",w-30.,10.,17.,tone)).bg(self.wash())}
    page=page.child(row);end+=38.;
   }
  }
  page=page.child(r(0.,end,w,1.).bg(self.faint()))
      .child(self.setting(end+12.,w,"wave","波形进度条",c));
  if d["roomActive"]!=true && !s(&d["quickRoom"]).is_empty() && d["quickRoom"]!="http://127.0.0.1:5000" {
    page=page.child(line(0.,end+70.,w-110.,30.,13.,460.,format!("一键同听 · {}",s(&d["quickRoom"]))))
      .child(self.small_action(w-108.,end+70.,108.,30.,"忘记地址",json!(["forget_room"]),c));
    return(page,end+120.)
  }
  (page,end+74.)
 }
 fn login_prefs(&self,mut page:Div,w:f32,c:&mut Context<Self>)->(Div,f32){
  let name=s(&self.data["account"]);let sub=self.subtext();
  page=page.child(line(0.,84.,w,27.,16.,650.,"网易云音乐"));
  if !name.is_empty(){
   let mut profile=r(0.,131.,w,86.).rounded(px(15.)).bg(self.wash());
   if let Some(pic)=&self.browser.avatar{profile=profile.child(img(pic.clone()).absolute().left(px(16.)).top(px(15.)).size(px(56.)).rounded_full())}
   else{profile=profile.child(line(16.,15.,56.,56.,23.,630.,name.chars().take(1).collect::<String>()).rounded_full().bg(alpha(self.tone(),0.2)).text_center())}
   page=page.child(profile.child(line(88.,13.,w-214.,32.,18.,660.,name.to_owned())).child(line(88.,45.,w-214.,22.,13.,440.,"已登录").text_color(rgb(sub)))
    .child(self.chip(w-108.,26.,92.,34.,"退出登录",false,json!(["menu","logout"]),c)));
   if self.ui.controls.menu=="logout"{
     return (page.child(line(0.,239.,w,28.,14.,500.,"退出后会清空本机登录信息和临时画像。"))
       .child(self.chip(0.,285.,95.,34.,"确认退出",true,json!(["logout"]),c))
       .child(self.chip(108.,285.,74.,34.,"取消",false,json!(["menu",""]),c)),360.)
   }
   page=page.child(self.chip(0.,244.,96.,34.,"我的歌单",true,json!(["open","lists"]),c))
     .child(self.chip(108.,244.,96.,34.,"音乐档案",false,json!(["open","book"]),c))
     .child(self.chip(217.,244.,116.,34.,"隐私与数据",false,json!(["open","privacy"]),c));
   let tools=&self.data["hostTools"];
   if tools.is_object() && tools.as_object().is_some_and(|v|v.values().any(|x|x==true)){
     page=page.child(line(0.,306.,w,29.,16.,650.,"本机房主工具"))
       .child(line(0.,339.,w,22.,13.,410.,"使用已有安装。服务未运行时，打开启动器将启动房间。").text_color(rgb(sub)));
     let mut x=0.;
     for (k,title) in [("server","房间启动器"),("audio","音频助手"),("flow","MusicFlow")]{
       if tools[k]==true{
         page=page.child(self.chip(x,378.,119.,35.,title,false,json!(["companion",k]),c));x+=128.;
       }
     }
     page=page.child(line(0.,432.,w-90.,27.,13.,450.,s(&self.data["hostStatus"]).to_owned()).text_color(rgb(sub)))
       .child(self.small_action(w-88.,430.,88.,30.,"刷新状态",json!(["host_status"]),c));
     return(page,480.)
   }
   return(page,320.)
  }
  page=page.child(line(0.,124.,w,24.,14.,400.,"独立播放器单独登录，登录状态只在当前 Windows 用户下加密保存。").text_color(rgb(sub)))
    .child(line(0.,175.,w,32.,17.,600.,"使用网易云音乐 App 扫码登录").text_center());
  let x=w*0.5-105.;
  if let Some(pic)=&self.qr{
   page=page.child(r(x,221.,210.,210.).rounded(px(14.)).bg(white())
     .child(img(pic.clone()).absolute().left(px(8.)).top(px(8.)).size(px(194.))));
  }else{
   page=page.child(r(x,221.,210.,210.).rounded(px(17.)).bg(self.wash())
    .child(icon("headphones",78.,66.,54.,self.tone()))
    .child(line(0.,137.,210.,24.,14.,430.,"点击下方按钮获取二维码").text_center().text_color(rgb(sub))));
  }
  page=page.child(self.chip(w*0.5-63.,452.,126.,36.,if self.qr.is_none(){"获取二维码"}else{"刷新二维码"},true,json!(["login"]),c));
  (page,522.)
 }
 fn privacy_prefs(&self,mut page:Div,w:f32,c:&mut Context<Self>)->(Div,f32){
  let d=&self.data;let sub=self.subtext();let logged=!s(&d["account"]).is_empty();
  page=page.child(line(0.,79.,w,23.,13.,400.,"只读取本人授权的栏目。授权按账号独立保存，返回内容仅在内存中缓存 10 分钟。").text_color(rgb(sub)))
   .child(line(0.,102.,w,23.,13.,400.,"关闭授权会清空缓存，不影响本地听歌记录。").text_color(rgb(sub)));
  for(i,(k,name))in [("basic","网易云基本资料"),("charts","周榜与历史排行"),("recent","最近听过的歌曲和专辑"),("collection","红心与歌单"),("portrait","在本机生成音乐画像"),("offline","仅使用本机收听和导入的清单")].into_iter().enumerate(){
    let y=151.+i as f32*38.;let on=d["permissions"][k]==true;
    page=page.child(line(0.,y,w-70.,33.,15.,450.,name))
      .child(self.toggle(w-26.,y+9.,on,if logged||k=="portrait"||k=="offline"{json!(["permit",k,!on])}else{json!(["open","login"])},c).opacity(if logged||k=="portrait"||k=="offline"{1.}else{0.56}));
  }
  if logged{
   page=page.child(self.chip(0.,399.,204.,36.,"撤销全部授权并清除临时数据",false,json!(["revoke"]),c));
  }else{
   page=page.child(self.chip(0.,399.,154.,36.,"登录网易云后授权",true,json!(["open","login"]),c))
  }
  (page,450.)
 }
 fn shortcut_prefs(&self,mut page:Div,w:f32,c:&mut Context<Self>)->(Div,f32){
  let keys=self.shortcuts();
  page=page.child(line(0.,78.,w-114.,28.,13.,400.,"点击右侧按键修改，重复按键将互换。").text_color(rgb(self.subtext())))
    .child(self.small_action(w-100.,78.,100.,28.,"恢复默认",json!(["prefs","keys",[]]),c));
  for(i,(label,_))in SHORTCUTS.into_iter().enumerate(){
   let y=117.+i as f32*42.;let active=self.ui.controls.listening==Some(i);
   page=page.child(line(0.,y,w-110.,34.,14.,500.,label))
    .child(self.chip(w-102.,y,102.,32.,if active{"请按键".into()}else{key_label(&keys[i])},active,json!(["key",i]),c))
  }
  (page,648.)
 }
 fn library_prefs(&self,mut page:Div,w:f32,c:&mut Context<Self>)->(Div,f32){
   let counts=arr(&self.data["library"]).len();
   page=page.child(line(0.,82.,w,27.,16.,600.,"音乐文件夹"))
     .child(r(0.,127.,w,76.).rounded(px(14.)).bg(self.wash()).child(icon("folder",18.,24.,28.,self.tone()))
      .child(line(63.,10.,w-185.,28.,16.,650.,r"E:\Music")).child(line(63.,38.,w-185.,22.,13.,400.,format!("已索引 {counts} 首歌曲")).text_color(rgb(self.subtext())))
      .child(self.chip(w-112.,19.,96.,36.,"重新扫描",false,json!(["scan"]),c)))
     .child(line(0.,217.,w,24.,13.,400.,"只读取原始音频、封面及歌词文件。").text_color(rgb(self.subtext())))
     .child(self.chip(0.,267.,134.,36.,"打开本地音乐库",true,json!(["open","local"]),c))
     .child(self.chip(147.,267.,103.,36.,"本地红心",false,json!(["open","fav"]),c))
     .child(self.chip(262.,267.,103.,36.,"最近播放",false,json!(["open","recent"]),c));
   (page,350.)
 }
}

