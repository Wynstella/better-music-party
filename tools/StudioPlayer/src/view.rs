use super::*;
use design::*;
use stage::Layout;
impl Player{
 pub fn frame(&mut self,w:&mut Window,cx:&mut Context<Self>)->Div{
  let width:f32=w.viewport_size().width.into();let height:f32=w.viewport_size().height.into();
  let mid=width*0.5;let elapsed=self.born.elapsed().as_secs_f32();
  self.ui.now=elapsed;self.ui.width=width;self.ui.height=height;self.ui.dpi=w.scale_factor();
  if self.ui.preview.enabled{self.reference_tick(w,cx)}
  self.ui.pointer=self.ui.preview.pointer.unwrap_or_else(||if w.is_window_hovered(){(w.mouse_position().x.into(),w.mouse_position().y.into())}else{(-100.,-100.)});
  self.sync_small(cx);self.archive_tick(w,cx);
  self.browser.entered=self.input.read(cx).focus_handle(cx).is_focused(w);
  if self.browser.flip.as_ref().is_some_and(|it|elapsed-it.start>0.41){self.browser.flip=None}
  if self.browser.hero_alt.as_ref().is_some_and(|it|elapsed-it.1>0.34){self.browser.hero_alt=None}
  let scrolling=self.tick_scroll(elapsed);
  let reduced=self.data["prefs"]["reduced"]==true;
  let g=Layout::new(width,height);
  self.fade=self.ui.motion.advance(self.shown,elapsed,reduced);
  let blend=if reduced{1.}else{ease(self.switched.elapsed().as_secs_f32()/0.72)};
  if blend>=1.{self.old=None}
  self.tiles();
  let pos=self.drag.or(self.ui.preview.pos).unwrap_or_else(||self.pos());
  let item=self.map.get(s(&self.data["current"])).unwrap_or(&V::Null);
  let dur=if self.data["duration"].is_number(){num(&self.data["duration"])}else{num(&item["dur"])};
  let playing=self.data["paused"]==false;let dark=self.dark();
  let bg=self.ui.scene.sample(&self.data,elapsed,self.shown,self.ui.dpi,w.is_window_active()&&self.data["onBattery"]!=true,self.ui.preview.clock);
  let mut root=div().size_full().relative().overflow_hidden().bg(rgb(if dark{0x101520}else{0xd3e1da})).font(ui_font(400.)).text_color(rgb(ink(dark))).track_focus(&self.focus)
    .on_drop::<ExternalPaths>(cx.listener(|p,files:&ExternalPaths,_,cx|{p.import_files(files.paths());cx.notify()}))
    .on_mouse_move(cx.listener(move|p,e:&MouseMoveEvent,_,c|{
       if p.browser.drag.is_some(){p.drag_queue(e.position.y.into(),e.pressed_button==Some(MouseButton::Left));c.notify();return}
       if p.shown{c.notify()}
       if p.ui.controls.slider.is_some(){p.slide(e.position.x.into(),e.pressed_button!=Some(MouseButton::Left));c.notify();return}
       if p.drag.is_some(){
        let (left,width)=p.ui.rail;let x:f32=e.position.x.into();
        p.drag=if e.pressed_button.is_some(){Some(dur*((x-left)/width.max(1.)).clamp(0.,0.99999))}else{None};
        c.notify()
       }
       if e.pressed_button==Some(MouseButton::Left) {
        if p.ui.stage.drag(p.ui.now,g.lh,e.position.y.into()){p.ui.scrolled=true;c.notify()}
       }else{p.ui.stage.release()}
    }))
    .on_mouse_up(MouseButton::Left,cx.listener(|p,e:&MouseUpEvent,_,c|{
     if p.browser.drag.is_some(){p.drag_queue(e.position.y.into(),false);c.notify();return}
     if p.ui.controls.slider.is_some(){p.slide(e.position.x.into(),true);c.notify()}
     if let Some(t)=p.drag.take(){p.send(json!(["seek",t]));c.notify()}
     p.ui.stage.release();p.ui.down=None;
    }))
    .on_key_down(cx.listener(|p,e:&KeyDownEvent,win,c|{
      let k=e.keystroke.key.as_str();
      if p.ui.controls.listening.is_some(){p.bind_shortcut(k,e);c.notify();return}
      if k=="escape" && p.browser.row_menu.take().is_some(){c.notify();return}
      if k=="escape" && !p.ui.controls.menu.is_empty(){p.ui.controls.menu.clear();c.notify();return}
      if k=="escape"&&!p.shown&&!win.is_fullscreen(){p.navigate(&json!(["hub","back"]),win,c);return}
      if k=="escape" && win.is_fullscreen() && !p.shown{win.toggle_fullscreen();return}
      if k=="k" && e.keystroke.modifiers.control{p.open("local",win,c);win.focus(&p.input.read(c).focus_handle(c));return}
      if k=="j" && e.keystroke.modifiers.control&&!p.input.read(c).focus_handle(c).is_focused(win){p.send(json!(["quick"]));return}
      if k=="f" && e.keystroke.modifiers.control{p.open("search",win,c);win.focus(&p.input.read(c).focus_handle(c));return}
      if k=="escape"&&p.shown&&p.tab=="party"&&!p.browser.section.is_empty(){p.action(json!(["party_tab","chat"]),win,c);return}
      if k=="escape"&&p.shown&&!p.browser.section.is_empty(){p.browser.section.clear();c.notify();return}
      if k=="escape"&&p.shown{p.back(win,c);return}
      if p.input.read(c).focus_handle(c).is_focused(win){if k=="enter"&&p.input.read(c).marked_range.is_none(){
        if !p.shown&&p.hub.page!="room"{win.focus(&p.focus);return}
        if p.tab=="party"||!p.shown&&p.hub.page=="room"{p.action(json!(["party_send"]),win,c);return}
        let query=p.input.read(c).content.trim().to_string();
        if p.tab=="local"&&query.starts_with('/'){
          let cmd=query.trim_start_matches('/').trim();
          let a=match cmd{
           "暂停"|"播放"=>json!(["pause"]),"下一首"=>json!(["next"]),"上一首"=>json!(["prev"]),
           "歌单"=>json!(["open","lists"]),"歌词"=>json!(["desk","sync"]),"音效"=>json!(["desk","mastering"]),
           "整理"=>json!(["desk","organize"]),"工具"=>json!(["desk","tools"]),"待播"=>json!(["open","queue"]),
           _ if cmd.starts_with("歌单 ")=>{
            let name=cmd.trim_start_matches("歌单 ").trim();
            let mut matches=p.browser.account_lists.iter().filter_map(|v|p.map.get(s(v))).filter(|v|s(&v["name"]).contains(name));
            if let (Some(list),None)=(matches.next(),matches.next()){json!(["group","playlist",s(&list["id"]).trim_start_matches('p'),list["name"]])}
            else{p.toast_msg("请先打开我的歌单，再输入唯一的歌单名称");return}
           }
           _=>{p.toast_msg("/歌单 名称 · /暂停 · /下一首 · /待播 · /歌词 · /音效 · /整理 · /工具");return}
          };
          p.replace_input("",c);win.focus(&p.focus);p.action(a,win,c);
        }else{p.run_search(c)}
        c.notify()
      }return}
      if !e.keystroke.modifiers.control && !e.keystroke.modifiers.alt {p.keyboard(k,win,c)}
    }));
  root=root.child(r(0.,0.,width,height).bg(bg));
  if !self.hub.page.is_empty(){
    root=root.child(self.hub_view(width,height,pos,dur,w,cx));
  }else{
  root=root.child(self.sleeve(g,pos,blend))
     .child(self.heading(g,w,cx)).child(self.words(g,w,cx,pos)).child(self.header(g,w,cx)).child(self.dock(g,elapsed,pos,dur,cx));
  if !self.shown && self.fade<=0.01{root=root.child(self.reminders(g,pos,dur))}
  }
  if self.fade>0.{
    let f=self.fade;let scale=0.14+0.86*f;let dx=self.anchor.0*(1.-f)+mid*(f-scale);let dy=self.anchor.1*(1.-f)+height*0.5*(f-scale);
    let backdrop=r(0.,0.,width,height).occlude().bg(self.frosting(0x182736,0.146,5.,0.,1.)).opacity(f)
     .on_mouse_down(MouseButton::Left,cx.listener(|p,_,w,c|p.action(json!(["close"]),w,c)));
    let [sx,sy,_,_]=self.frame_rect();
    root=root.child(backdrop).child(self.sheet(sx,sy,w,cx).opacity(f).party_transform(scale,dx,dy));
  }
  if let Some(art)=self.animated_art(){root=root.child(art)}
  if self.toast.elapsed().as_secs_f32()<3.2&&self.data["note"].is_string(){
    root=root.child(glass(mid-200.,height-144.,400.,40.).bg(rgba(0x201c3dea)).text_color(white()).flex().justify_center().items_center().text_size(px(14.)).child(s(&self.data["note"]).to_owned()))
  }
  let moving=elapsed-self.hub.changed<0.34||self.data["requestTime"].is_number()&&elapsed-num(&self.data["requestTime"])<4.85||scrolling||self.shown&&elapsed-self.ui.controls.last_tab<0.28||self.fade>0.&&self.fade<1.||blend<1.||self.ui.stage.moving||self.ui.capsule.moving()||self.ui.buttons.moving()||
    self.browser.hover.is_some_and(|a|a.1.elapsed().as_secs_f32()<0.24)||self.browser.prev_hover.is_some_and(|a|elapsed-a.1<0.2)||self.browser.flip.is_some()||self.browser.hero_alt.is_some();
  let vinyl=self.shown&&self.tab=="detail"&&!reduced&&(self.data["detail"]["kind"]=="song"||elapsed-self.ui.controls.last_tab<0.65);
  let full_rate=w.is_window_active();
  if !self.done &&(full_rate&&(playing&&!self.shown&&self.hub.page.is_empty()||vinyl)||moving||self.test){w.request_animation_frame()}
  root
 }
}
