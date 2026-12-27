"""Native workspace commands. The broker is the sole owner of playback state."""
import time, json, math, copy, os, re, hashlib
from pathlib import Path
import desktop, timing, organize, mastering, subscriptions, transitions, validation, wincontrols, handset, lab
import subprocess, threading
from concurrent.futures import ThreadPoolExecutor
from array import array
analysis_lock=threading.Lock()
def analyze_track(e,song):
    import sound
    path=Path(song['path'])
    key=song['id']+'-'+str(path.stat().st_mtime_ns)
    dest=e.home/'art'/(key+'.levels')
    with analysis_lock:
        if saved:=e.read(dest,{}):return saved
        buf=subprocess.run([str(e.root/'ffmpeg.exe'),'-nostdin','-loglevel','error','-ss',str(song.get('start',0)),'-i',str(path),'-vn','-t',str(min(60,song.get('dur') or 60)),'-ac','1','-ar','8000','-f','f32le','-'],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=20,creationflags=e.flags,check=True)
        data=sound.analyze(array('f',buf.stdout),8000)
        e.save(dest,data);return data
def probe_tools():
    import winreg
    drivers=[]
    for key in (r'SOFTWARE\ASIO',r'SOFTWARE\WOW6432Node\ASIO'):
        try:
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE,key) as h:
                for i in range(winreg.QueryInfoKey(h)[0]):drivers.append(winreg.EnumKey(h,i))
        except OSError:pass
    root=Path(os.environ.get('CommonProgramFiles','C:/Program Files/Common Files'))/'VST3'
    return len(set(drivers)),sum(1 for _ in root.glob('*.vst3'))

def btn(label,*args):return [label,list(args)]
def op(label,cmd,*args):return btn(label,'desk',None,cmd,*args)
def goto(label,key):return btn(label,'desk',key)
def page(label,key):return btn(label,'open',key)
def clip(label,cmd):return btn(label,'desk_clip',None,cmd)
def row(a,b,*buttons):return [a,b,list(buttons)]
class Studio:
 def __init__(self,e):
    self.e=e;self.file=e.home/'workspace.json';self.db=e.read(self.file,{})
    self.key='home';self.lines=[];self.speed=1.;self.sleep=0;self.after=False;self.loop=[];self.pause_since=0
    self.released=False;self.undo=[];self.selected=0;self.analysis={};self.from_id='';self.preview=None;self.prepared=None
    self.extension_modules={'organize':organize,'mastering':mastering,'subscriptions':subscriptions,'transitions':transitions,'validation':validation,'wincontrols':wincontrols,'lab':lab,'handset':handset};self.tray=None;self.deadline=0;self.group='artist';self.pageno=0;self.draft=None;self.backup=None;self.version=1;self.touched=0
 def save(self):self.e.save(self.file,self.db)
 def offset(self):
    if getattr(self,'trial',None) and self.trial[0]==self.e.current():return self.trial[1]
    return self.db.get('offsets',{}).get(self.e.current(),0.)
 def begin(self):
    self.trial=None;self.analysis={};self.undo=[];self.lines=[];self.selected=0;self.loop=[];self.pause_since=0;self.released=False;self.prepared=None
    self.e.emit(trackOffset=self.offset(),stopAfter=self.after,playSpeed=self.speed)
 def apply(self):
    e=self.e
    if not e.mp or e.mp.poll()!=None:return
    import sound
    filters=mastering.filters(self.fx(),int((e.get('audio-params') or {}).get('samplerate',44100)))
    if e.listener.saved is not None:filters=[];self.speed=1.;self.loop=[]
    if filters and not self.fx().get('headroom') and self.fx().get('ab_mode')!='B' and max(self.fx()['bands'])>0:filters.insert(0,'lavfi=[volume=-%.2fdB]'%max(self.fx()['bands']))
    e.ipc('set_property','af',','.join(filters))
    if e.loaded and filters and not e.get('af'):
        self.fx()['enabled']=False;e.ipc('set_property','af','');e.note('当前格式无法加载音效，已切回旁路')
    e.ipc('set_property','speed',self.speed)
    e.emit(playSpeed=self.speed)
 def fx(self):
    return self.db.setdefault('devices',{}).setdefault(self.e.device,dict(bands=[0]*10))
 def notice(self,ids):
    e=self.e
    if not ids:return
    x=e.songs[ids[-1]]
    e.emit(requestCard=dict(id=x['id'],name=x['name'],artist=x['artist'],by='' if len(ids)==1 else f'共 {len(ids)} 首 · 最后'))
    for k in set(ids[-1:]+e.playq[e.cursor+1:e.cursor+2]):e.thumbpool.submit(e.tile,e.songs[k])
 def cancel_preload(self):
    if self.prepared:
        self.prepared=None
        if self.e.mp and self.e.mp.poll()==None:self.e.ipc("playlist-clear")
 def boundary(self):
    e=self.e
    if not self.prepared:return
    idx,k=self.prepared
    if e.get("playlist-pos")!=1:return
    self.prepared=None
    if idx>=len(e.playq) or e.playq[idx]!=k:return
    e.ipc("playlist-clear")
    e.serial+=1;e.cursor=idx;e.start_at=0;e.loaded=False;e.waiting=time.monotonic();e.info=e.songs[k]['fmt']
    e.diary.start();self.begin();e.sendqueue()
    e.emit(current=k,pos=0,paused=False,clip='',wave=[],beat=[],lines=[],loading=True)
    e.emit(trackOffset=self.offset())
    e.job(('art',e.serial),e.decorate,e.songs[k]);e.job(('wave',e.serial),e.ft.waveform,e.songs[k],e.home/'art')
 def tick(self):
    e=self.e;now=time.monotonic()
    if e.listener.saved is None and e.loaded:
        item=e.songs.get(e.current(),{})
        if item.get('radio') or item.get('episode'):subscriptions.progress(self,item,e.pos)
    if self.tray is None and not e.test and any(self.db.get('wincontrols',{}).values()):self.inittray()
    if getattr(self,'remote',None):
        try: handset.tick(self)
        except (NameError,OSError,ValueError): pass
    if self.sleep and now>=self.sleep:
        self.sleep=0
        if e.listener.saved is not None:
            if e.listener.g and not e.listener.g.muted:e.listener.command('pause',[])
        elif e.loaded:e.ipc('set_property','pause',True)
        e.note('睡眠定时已结束')
    if self.db.get("watch") and now>self.deadline and not e.test and e.listener.saved is None:
        self.deadline=now+120;e.job("rescan",e.scan)
    if not e.loaded or e.listener.saved is not None:return
    if self.prepared and (self.after or self.loop or not self.db.get('gapless')):self.cancel_preload()
    if self.db.get('gapless') and not self.prepared and not self.after and not self.loop and not e.mode and e.cursor+1<len(e.playq):
        current=e.songs[e.current()];idx=e.cursor+1;n=e.songs[e.playq[idx]]
        if 0.8<current['dur']-e.pos<9 and all(x.get('path') and not x.get('cue') and not x.get('offline') for x in (current,n)) and current.get("rate")==n.get("rate") and current.get('rate'):
            e.ipc("set_property","gapless-audio","weak")
            e.ipc("loadfile",n['path'],"append")
            self.prepared=(idx,n["id"])
    if e.paused and e.exclusive and self.db.get('release'):
        self.pause_since=self.pause_since or now
        if now-self.pause_since>=5:
            e.ipc('stop');e.loaded=False;e.active=False;self.released=True;e.emit(paused=True,info='已释放独占设备')
        return
    self.pause_since=0
    if len(self.loop)==2 and e.pos>=self.loop[1] and not e.paused:e.ipc('seek',self.loop[0]+e.songs[e.current()].get('start',0),'absolute+exact')
 def group_rows(self):
    e=self.e;groups={}
    for key in e.library:
        s=e.songs[key];name=str(Path(s['path']).parent.name if self.group=='folder' else s.get(self.group) or '')
        if name:groups[name]=groups.get(name,0)+1
    items=sorted(groups.items(),key=lambda a:(-a[1],a[0].casefold()))
    n=max(1,math.ceil(len(items)/3));self.pageno%=n
    return [row('按资料浏览',f'{len(items)} 组',*[op(label,'group',key) for label,key in [('歌手','artist'),('专辑','album'),('流派','genre'),('目录','folder')]])]+[row(title,f'{count} 首',btn('查看','local_query',title)) for title,count in items[self.pageno*3:self.pageno*3+3]]+[row(f'{self.pageno+1} / {n}','按收录数量降序',op('上一页','turn',-1),op('下一页','turn',1),goto('返回','library'))]
 def config(self):
    e=self.e
    return dict(version=1,queue=[k for k in e.playq if k.startswith(('w','l'))],mode=e.mode,cursor=e.cursor,pos=e.pos,offsets=self.db.get('offsets',{}),favorites=e.favorites,theme=self.theme(),ratings=self.db.get('ratings',{}))
 def archive(self):
    e=self.e
    attrs=('name','artist','album','date','genre')
    tags={k:{f:v[f] for f in attrs if f in v} for k,v in self.db.get('tags',{}).items()}
    return dict(**self.config(),days=e.diary.days,playCounts=e.play_counts,tags=tags,bindings=self.db.get('bindings',{}))
 def theme(self):
    return {k:self.e.prefs[k] for k in ('dark','blur','speed','tint','intensity','size','reduced')}
 def line_index(self):
    e=self.e
    return max(0,sum(x[0]<=e.pos+e.offset+self.offset() for x in self.lines)-1)
 def inittray(self):
    cfg=self.db.get('wincontrols',{})
    self.tray=wincontrols.start(self.e,bool(cfg.get('tray')),bool(cfg.get('keys')))
 def command(self,key=None,cmd='',value=None):
    e=self.e;db=self.db;k=e.current();item=e.songs.get(k,{})
    cmd=cmd or ''
    if key:self.key=key
    if cmd=='handset_stop':handset.handle(self,cmd,value);self.render();return
    if cmd=='boundary' and self.lines and e.listener.saved is None:
        updated=timing.drag_word_boundary(self.lines,*value)
        self.undo=(self.undo+[self.lines])[-15:];self.lines=updated;e.emit(lines=updated);return
    if e.listener.saved is not None and cmd not in ('','sleep','diagnostic','snapshot','backup','theme','undoTheme','resetTheme'):
        e.note('退出同听后可操作独听设置');return
    for prefix,module in self.extension_modules.items():
        if cmd.startswith(prefix+'_'):
            try:
                if prefix=='wincontrols' and not self.tray and not e.test:self.inittray()
                module.handle(self,cmd,value)
            except (OSError,ValueError,TypeError,KeyError,IndexError,AttributeError) as exc:
                self.e.note('操作未完成，请检查输入')
            self.save();self.render();return
    if cmd in ('tonearm','follow'):
        e.prefs[cmd]=not e.prefs.get(cmd,cmd=='follow');e.emit(prefs=e.prefs);e.persist()
    elif cmd=='pick_recording':
        track,login,choices=self.choices
        if track!=k or login!=e.login_id or e.permissions.get('offline'):return e.note('歌曲或账号已变更，请重新匹配')
        self.key='sync'
        e.route(('binding',track,login),dict(status='matched',candidate=choices[value]));return
    elif cmd=='unbind':
        db.get('bindings',{}).pop(k,None);db.get('suggestions',{}).pop(k,None)
        self.lines=[];self.undo=[];e.job(('art',e.serial),e.decorate,item)
    elif cmd=='offset' and k:
        v=round(max(-5,min(5,self.offset()+value)),3) if value else 0.
        self.trial=(k,v);e.emit(trackOffset=v)
    elif cmd in ('keepOffset','cancelOffset') and getattr(self,'trial',None):
        if cmd=='keepOffset' and k==self.trial[0]:db.setdefault('offsets',{})[k]=self.trial[1]
        self.trial=None;e.emit(trackOffset=self.offset())
    elif cmd=='analyze':
        if not item.get('path'):return e.note('请先播放本地文件')
        e.job(('analysis',k),analyze_track,e,item.copy());e.note('正在分析前 60 秒…')
    elif cmd=='resample':
        src=e.get('audio-params') or {};dest=e.get('audio-out-params') or {}
        if value and (not src or not dest or src.get('samplerate')==dest.get('samplerate')):return e.note('当前没有检测到采样率不匹配')
        self.fx()['resample']=value;self.apply()
    elif cmd=='group':
        self.group=value;self.pageno=0
    elif cmd=='turn':self.pageno+=value
    elif cmd=='tag' and k.startswith('l'):
        if value=='clear':db.setdefault('tags',{}).pop(k,None);db.setdefault('bindings',{}).pop(k,None)
        elif k in db.get('suggestions',{}):
            suggestion=db['suggestions'][k]
            db.setdefault('tags',{})[k]={v:suggestion[v] for v in ('album','artist','name','cover','date') if suggestion.get(v)}
        else:return e.note('先匹配这首歌的网易云版本')
        self.save();e.job('rescan',e.scan);e.note('已更新本机索引，原始文件未更改')
    elif cmd=='bind' and k.startswith('l'):
        if e.test or e.permissions.get('offline'):return e.note('当前为离线模式')
        def lookup():
            found=e.api('cloudsearch',keywords=item['name']+' '+item['artist'],limit=12)['result']['songs']
            return timing.match_recording(item,[e.cloud_item(x) for x in found])
        e.job(('binding',k,e.login_id),lookup);e.note('核对网易云录音版本…')
    elif cmd=='vocal':
        e.prefs['bg']=not e.prefs.get('bg',True);e.emit(prefs=e.prefs);e.persist()
    elif cmd=='desktop':
        on=not (e.prefs.get('caption') and e.prefs.get('floating'))
        e.prefs.update(caption=on,floating=on);e.emit(prefs=e.prefs);e.persist()
    elif cmd=='mark' and k:db.setdefault('marks',{})[k]=e.pos
    elif cmd=='jump' and k in db.get('marks',{}):e.route('cmd',['seek',db['marks'][k]])
    elif cmd=='speed':
        self.speed=value;self.apply()
    elif cmd=='sleep':self.sleep=time.monotonic()+value*60 if value else 0
    elif cmd=='after':self.after=not self.after;e.emit(stopAfter=self.after)
    elif cmd=='ab':
        if len(self.loop)==2:self.loop=[]
        elif not self.loop or e.pos>self.loop[0]+.25:self.loop.append(e.pos)
        else:e.note('B 点应晚于 A 点')
    elif cmd=='phrase' and self.lines:
        i=self.line_index();a=self.lines[i][0];b=self.lines[i+1][0] if i+1<len(self.lines) else item.get('dur',a+4)
        self.loop=[] if self.loop else [max(0,v-self.offset()-e.offset) for v in (a,b)]
        if self.loop:e.route('cmd',['seek',self.loop[0]])
    elif cmd in ('stamp','undo','editword','export','select') and self.lines:
        i=self.line_index();r=self.lines[i];words=r[4] if len(r)>4 else []
        if cmd=='undo' and self.undo:self.lines=self.undo.pop()
        elif cmd=='export':
            data=timing.export_lrc(self.lines);p=e.home/'exports';p.mkdir(exist_ok=True)
            (p/(k+'.lrc')).write_text(data,encoding='utf-8-sig');e.note('已另存到 profile / exports')
        elif cmd=='select':self.selected=(self.selected+1)%max(1,len(words))
        elif cmd in ('stamp','editword'):
            self.undo=(self.undo+[copy.deepcopy(self.lines)])[-15:]
            if cmd=='stamp':
                i=min(i+1,len(self.lines)-1);r=self.lines[i]
                t=round(e.pos+self.offset()+e.offset,3);delta=t-r[0];r[0]=t
                for word in r[4] if len(r)>4 else []:word[0]=round(word[0]+delta,3)
            elif words:
                j=self.selected%len(words);t=words[j][0]+value
                if j>0 and words[j-1][0]<t<sum(words[j][:2]):
                    words[j-1][1]=t-words[j-1][0];words[j][1]-=value;words[j][0]=t
        e.emit(lines=self.lines)
    elif cmd in ('release','gapless','watch'):db[cmd]=not db.get(cmd)
    elif cmd=='rate' and k:db.setdefault('ratings',{})[k]=value
    elif cmd=='snapshot':
        title=(str(value or '').strip()[:40] or time.strftime('%m-%d %H:%M:%S'))
        db['snapshots']=([dict(name=title,**self.config())]+db.get('snapshots',[]))[:15]
    elif cmd=='rotate' and db.get('snapshots'):db['snapshots'].append(db['snapshots'].pop(0))
    elif cmd=='delete' and db.get('snapshots'):db['undo']=db['snapshots'].pop(0)
    elif cmd=='undelete' and db.get('undo'):db.setdefault('snapshots',[]).insert(0,db.pop('undo'))
    elif cmd in ('restore','import'):
        data=self.backup if cmd=='import' else db.get('snapshots',[None])[0]
        if not data:return e.note('尚无快照')
        if not data['queue'] or not all(x in e.songs for x in data['queue']):return e.note('曲目未加载，已保留原队列')
        if cmd=='import':
            e.save(e.home/'before-restore.json',self.archive())
            for name in ('offsets','ratings','tags','bindings'):
                if name in data:db[name]=data[name]
            if 'days' in data:
                e.diary.days=data['days'];e.diary.dirty=True
                e.play_counts.clear();e.play_counts.update(data.get('playCounts',{}))
            e.favorites[:]=data['favorites'];self.backup=None;e.job('rescan',e.scan)
        e.playq[:]=data['queue'];e.mode=data['mode'];e.play(data['cursor'],data['pos'],True)
    elif cmd=='backup':
        e.save(e.home/'backup.json',self.archive());e.note('已导出 profile / backup.json')
    elif cmd=='preview':
        d=e.read(e.home/'backup.json',{})
        if not valid(d):return e.note('备份无效或版本不兼容')
        self.backup=d
    elif cmd=='diagnostic':
        e.save(e.home/'diagnostic.json',dict(version=1,tracks=len(e.library),queued=len(e.playq),loaded=e.loaded,exclusive=e.exclusive,engine=bool(e.mp and e.mp.poll()==None)))
        e.note('匿名诊断已保存至 profile')
    elif cmd in ('theme','resetTheme','undoTheme'):
        if cmd=='theme':e.save(e.home/'theme.json',self.theme());e.note('已保存 theme.json')
        else:
            old=self.theme();new=self.preview if cmd=='undoTheme' else e.read(e.home/'theme.json',{})
            for key0,v in (new or {}).items():
                if key0 in old and type(v)==type(old[key0]) and (isinstance(v,bool) or 0<=v<=max(0xffffff if key0=='tint' else 200,old[key0])):e.route('cmd',['prefs',key0,v])
            self.preview=old
    elif cmd=='folder':
        p=Path(str(value).strip('"'))
        if not p.is_absolute() or not p.is_dir() or not p.name or str(p).startswith('\\\\'):return e.note('请复制本地音乐文件夹的完整路径')
        roots=db.setdefault('roots',['E:/Music'])
        if str(p) not in roots:roots.append(str(p))
        e.route('cmd',['scan'])
    elif cmd=='rescan':e.route('cmd',['scan'])
    elif cmd=='choose':self.selected=int(value)%10
    elif cmd=='band':self.selected=(self.selected+1)%10
    elif cmd in ('enable','gain','crossfeed','limiter','balance','preset','adopt','reset'):
        import sound
        f=self.fx();j=self.selected%10
        if cmd=='preset':self.draft=sound.parse_preset(value[:65536])
        elif cmd=='adopt' and self.draft:f['bands']=self.draft;self.draft=None
        elif cmd=='gain':f['bands'][j]=min(12,max(-12,f['bands'][j]+value))
        elif cmd=='balance':f['balance']=value
        elif cmd=='reset':f.clear();f['bands']=[0]*10
        else:
            key0='enabled' if cmd=='enable' else cmd;f[key0]=not f.get(key0)
        self.apply()
    elif cmd=='filter':db['filter']=str(value)[:100]
    elif cmd=='extension':
        import feeds
        self.extension=feeds.manifest(value)
    elif cmd=='allow':
        spec=getattr(self,'extension',None)
        if not spec:return
        db['extension']=spec;self.extension=None
    elif cmd=='disable':
        db.pop('extension',None);self.extension=None
    elif cmd=='load':
        import feeds
        if e.test or e.permissions.get('offline') or not db.get('extension'):return e.note('没有可用来源或处于离线模式')
        e.job(('feed',e.login_id),feeds.discover,db['extension']['url'])
    elif cmd=='sources':
        if e.test or e.permissions.get('offline'):return e.note('离线模式未联网')
        from feeds import discover
        e.job(('feed',e.login_id),discover,value);e.note('正在读取音频来源…')
    if cmd:self.save()
    self.render()
 def render(self):
    e=self.e;d=self.db;key=self.key;k=e.current();entry=e.songs.get(k,{})
    subtitle=entry.get('album','');q=len(e.playq);on=lambda a:'开启' if a else '关闭'
    title='首页' if key=='home' else '正在播放';snap=d.get('snapshots') or [];f=self.fx()
    for prefix,module in self.extension_modules.items():
        if key==prefix or key.startswith(prefix+'_'):
            title,subtitle,extrows=module.screen(self,key)
            e.emit(desk=dict(bands=self.draft or f['bands'],selected=self.selected%10,key=key,title=title,subtitle=subtitle,rows=extrows))
            return
    if key=='home':
        subtitle='今天想听点什么？'
        rows=[
          row('继续播放',f"{entry.get('name','暂无歌曲')}  ·  {entry.get('artist','打开曲库')}",btn('打开播放页','close'),page('播放列表','queue')),
          row('最近播放',f'{len(e.diary.days.get(time.strftime("%Y-%m-%d"),[]))} 首记录',page('查看历史','recent'),page('听歌报告','report')),
          row('今日推荐','网易云今日日推与红心歌曲',page('今日日推','daily'),page('我的红心','fav')),
          row('本地音乐',f'{len(e.library):,} 首已索引',page('打开曲库','local'),goto('整理资料','organize')),
          row('一起听','一键加入或创建房间',goto('打开一起听','room'),page('进入房间','party')),
        ]
    else:
        rows=[row('播放队列',f'{q} 首  ·  独听设置不会影响房间',page('待播','queue'),page('历史','recent'),page('点歌','lists')),
      row('播放速度',f'{self.speed:g} ×',*[op(str(v)+'×','speed',v) for v in (.8,1,1.25,1.5)]),
      row('书签与循环',('A / B  '+' – '.join(f'{x:.1f}s' for x in self.loop)) if self.loop else '仅作用于这首歌',op('书签','mark'),op('跳回','jump'),op(['标 A','标 B','结束'][len(self.loop)],'ab')),
      row('睡眠定时',f'约 {math.ceil((self.sleep-time.monotonic())/60)} 分钟后暂停' if self.sleep else '未设置',op('15 分','sleep',15),op('30 分','sleep',30),op('取消','sleep',0),op('播完停' if not self.after else '取消停','after')),
      row('本机评分',str(d.get('ratings',{}).get(k,'未评分')), *[op(str(v)+'★','rate',v) for v in (1,3,5)])]
    if key=='tools':
        title='扩展工具';subtitle='本机独听'
        rows=[row('整理音乐','分类、智能筛选与资料校对',goto('整理','organize'),goto('订阅','subscriptions')),
          row('声音设计','响度分析、预设与离线转场',goto('音效','mastering'),goto('转场','transitions')),
          row('播放控制','系统托盘、快捷键与局域网配对',goto('系统','wincontrols'),goto('手机','handset')),
          row('音频实验室','离线片段与驱动检查',goto('实验室','lab')),
          row('数据管理','恢复预演与匿名诊断',goto('检查','validation'),goto('播放偏好','options'))]
    if key=='options':
        title='播放偏好';subtitle='仅保存到本机'
        rows=[row('黑胶唱臂','专辑封面上的装饰',op(on(e.prefs.get('tonearm')),'tonearm')),
          row('歌词跟随','长句播放时跟随当前字',op(on(e.prefs.get('follow',True)),'follow')),
          row('私人雷达','从已授权歌单中查找同名歌单',btn('查找','provider','radar')),
          row('桌面歌词','悬浮窗中可切换横排或竖排',op('显示切换','desktop'))]
    if key=='library':
        title='音乐库';subtitle=f'{len(e.library):,} 首本机曲目'
        rows=[row('我的音乐','Ctrl + K 搜索本地曲库',page('曲库','local'),page('收藏','fav'),page('歌单','lists')),
          row('分类与校对','歌手、流派、专辑和文件夹',goto('分类','organize'),goto('资料','tags'),goto('筛选','filters')),
          row('整理曲库','仅作筛选，原件不变',*[btn(v,'local_query',v) for v in ('重复','缺歌词','离线','最近新增')]),
          row('目录',f"{len(d.get('roots',[0]))} 个根目录",clip('粘贴路径','folder'),op('重扫','rescan'),op('监视 '+on(d.get('watch')),'watch')),
          row('队列快照',snap[0]['name'] if snap else '粘贴名称或自动命名',clip('新建','snapshot'),op('切换','rotate'),op('恢复','restore'),goto('管理','backup'))]
    if key=='filters':
        title='智能筛选'
        rows=[row('组合条件','复制空格分隔的关键词后保存',clip('存筛选','filter')),row('已保存',d.get('filter') or '未设置',btn('应用','local_query',d.get('filter',''))),
          row('快速定位','按当前本地数据筛选',btn('无损','local_query','无损'),btn('未听','local_query','未听'),btn('已收藏','local_query','已收藏'))]
    if key=='groups':title='分类浏览';rows=self.group_rows()
    if key=='tags':
        title='资料校对';suggestion=d.get('suggestions',{}).get(k,{})
        rows=[row('当前版本',entry.get('album','') or '专辑缺失',op('匹配版本','bind')),
            row('候选歌名',suggestion.get('name','暂无')),row('候选歌手',suggestion.get('artist','暂无')),
            row('候选专辑',suggestion.get('album','暂无')),
            row('仅覆盖曲库索引','保留音频文件原标签',op('恢复原件','tag','clear'),op('应用','tag','apply'))]
    if key=='candidates':
        title='选择同一录音';subtitle='仅绑定此文件 · 不改写原始标签'
        track,login,choices=self.choices
        rows=[row(x['name'],f"{x['artist']}  ·  {x['album']}  ·  {x['dur']:.1f} 秒",op('确认绑定','pick_recording',i)) for i,x in enumerate(choices) if k==track and login==e.login_id]
        rows.append(row('不确定时保留原歌词','仅显示时长相差 1.5 秒以内的候选',goto('返回','sync')))
    if key=='sync':
        title='歌词与校时';v=self.offset();r=self.lines[self.line_index()] if self.lines else [];words=r[4] if len(r)>4 else []
        trial=getattr(self,'trial',None)
        rows=[row('试听校时' if trial else '仅校正这首歌',f'{v*1000:+.0f} ms  ·  正值提前',op('−50 ms','offset',-.05),op('归零','offset',0),op('+50 ms','offset',.05)),
          row('应用本次调整','切歌前需确认',op('保存','keepOffset'),op('取消','cancelOffset')) if trial else row('逐句校对','当前播放位置设为下一句起点',op('取消循环' if self.loop else '循环此句','phrase'),op('打点','stamp'),op('撤销','undo')),
          row('逐字边界',words[self.selected%len(words)][2] if words else '没有逐字时间轴',op('选下个字','select'),op('−20 ms','editword',-.02),op('+20 ms','editword',.02)) if words else row('按行同步','保留原歌词，不推算字轴',page('显示设置','lyrics')),
          row('匹配网易云','按录音版本核验，存在歧义则跳过',op('匹配逐字','bind'),*([op('解绑','unbind')] if k in d.get('bindings',{}) else []),op('隐藏和声' if e.prefs.get('bg',True) else '显示和声','vocal')),
          row('保存副本','编辑仅本次有效，导出不覆盖原件',op('导出 LRC','export'),page('通用设置','lyrics'),op('桌面词','desktop'))]
    if key=='sound':
        title='音频链路';src=e.get('audio-params') or {};dest=e.get('audio-out-params') or {}
        fmt=lambda p:f"{p.get('format','—')}   /   {p.get('samplerate','—')} Hz"
        rows=[row('解码 → 输出',fmt(src)+'  →  '+fmt(dest),page('设备设置','audio')),
         row('专业处理','响度、削波、阶段与 A/B',goto('处理','mastering'),goto('检测','probe')),
         row('软件处理',f"音量 {e.volume}%   ·   {self.speed}×   ·   滤镜{on(e.get('af'))}",goto('均衡器','mix')),
         row('WASAPI 独占请求' if e.exclusive else 'WASAPI 共享','硬件位精度未验证',op('暂停释放 '+on(d.get('release')),'release')),
         row('同格式连续播放','独听本地曲目，切换前预排队',op(on(d.get('gapless')),'gapless'))]

    if key=='probe':
        title='分析与兼容性';drivers,plugins=probe_tools();a=self.analysis
        rows=[row('前 60 秒  ·  单声道抽样',f"{a['bpm']} BPM   /   峰值 {a['peak']:.2f}   /   RMS {a['rms']:.2f}" if a else '不改变音量，非硬件测量',op('离线分析','analyze')),
              row('重采样','仅当实际输出不匹配且启用处理时可指定',op('默认','resample',0),op('44.1 k','resample',44100),op('48 k','resample',48000)),
              row('ASIO',f'检测到 {drivers} 个注册驱动，当前采用 WASAPI'),
              row('VST3',f'公共目录发现 {plugins} 个插件包，未加载'),
              row('DSD','DSF / DFF 仅尝试解码，不代表原生直通',goto('返回','sound'))]
    if key=='mix':
        title='均衡器';j=self.selected%10
        subtitle='按设备保存  /  '+('处理中' if f.get('enabled') else '旁路')
        rows=[row('参数均衡器','默认关闭，保留原始输出',op(on(f.get('enabled')),'enable'),op('重置','reset')),
          row('频段  ·  '+str([31,62,125,250,500,1000,2000,4000,8000,16000][j])+' Hz',f"{f['bands'][j]:+.1f} dB",op('下一频段','band'),op('−1 dB','gain',-1),op('+1 dB','gain',1)),
          row('左右平衡',str(f.get('balance',0)),op('偏左','balance',-.3),op('居中','balance',0),op('偏右','balance',.3)),
          row('输出保护','同步房间自动旁路',op('交馈 '+on(f.get('crossfeed')),'crossfeed'),op('限幅 '+on(f.get('limiter')),'limiter')),
          row('AutoEQ 预设',' '.join(f'{x:.0f}' for x in self.draft) if self.draft else '从剪贴板解析 GraphicEQ',clip('预览','preset'),*([op('应用','adopt')] if self.draft else []))]
    if key=='room':
        title='一起听';rows=[row('跟随房间','保留独听位置，退出后恢复',btn('退出同听' if e.listener.g else '一键同听','quick'),btn('粘贴邀请','join_clip')),row('账号与本机服务','按当前网易云身份验证',page('账号设置','login'),goto('手机遥控','handset'))]
        if e.listener.saved is not None:rows.append(row('房间动态','聊天、待播、已播与成员',page('进入房间','party')))
        if not e.test and desktop.matches(e.uid):
            rows.append(row('房主工具',desktop.status(e.uid),*[btn(label,'companion',k) for k,label in [('server','房间'),('audio','助手'),('flow','MusicFlow')] if desktop.tools(e.uid).get(k)]))
    if key=='sources':
        title='网络来源';rows=[row('网易云音乐','使用已登录账号的权限',page('搜索','search'),page('日推','daily'),page('歌单','lists')),row('私人推荐','仅按点击请求，云盘需要收藏授权',btn('私人漫游','provider','fm'),btn('云盘','provider','cloudfiles'),btn('心动','provider','intelligent')),row('网络音乐目录','使用已映射到盘符的目录',clip('粘贴路径','folder')),row('网络电台与播客','粘贴公开 HTTPS 音频或 RSS 地址',clip('添加来源','sources'),goto('订阅','subscriptions'))]
        spec=getattr(self,'extension',None) or d.get('extension')
        rows.append(row('只读订阅扩展',spec['name']+' · '+spec['host'] if spec else '粘贴 JSON，仅允许读取一个公开源',
            clip('预览','extension'),op('授权','allow') if getattr(self,'extension',None) else op('读取','load'),op('移除','disable')))
    if key=='backup':
        title='备份与诊断';rows=[row('校验与迁移','恢复预演、匿名诊断和依赖检查',goto('校验','validation'),op('导出诊断','diagnostic')),
        row('队列、校时与收听统计','不含登录授权和歌曲文件',op('导出','backup'),op('预览导入','preview')),
        row('恢复预览',f"备份 {len(self.backup['queue'])} 首，当前 {q} 首 · 覆盖统计" if self.backup else '请先预览备份',*([op('确认恢复','import')] if self.backup else [])),
        row('队列快照',snap[0]['name'] if snap else '没有快照',op('删除','delete'),op('撤销','undelete')),
        row('主题','仅保存视觉参数',op('导出','theme'),op('导入','resetTheme'),op('撤销','undoTheme'))]
    e.emit(desk=dict(bands=self.draft or f['bands'],selected=self.selected%10,key=key,title=title,subtitle=subtitle,rows=rows))
def valid(d):
    def ids(v):return isinstance(v,list) and all(isinstance(k,str) and re.fullmatch(r'[wl][0-9a-f]{1,40}',k) for k in v)
    if not isinstance(d,dict):return False
    def count(n):return type(n) in (int,float) and 0<=n<1e12
    for field in ('days','tags','bindings','playCounts'):
        if not isinstance(d.get(field,{}),dict):return False
    if not all(count(n) for n in d.get('playCounts',{}).values()):return False
    for date,entries in d.get('days',{}).items():
        try:time.strptime(date,'%Y-%m-%d')
        except ValueError:return False
        if not isinstance(entries,dict):return False
        for item in entries.values():
            if not isinstance(item,list) or len(item) not in (3,4) or not all(isinstance(x,str) for x in item[:2]) or not count(item[2]):return False
            if len(item)==4:
                meta=item[3]
                if not isinstance(meta,dict) or not isinstance(meta.get('hours',{}),dict):return False
                if any(not count(n) for n in meta.get('hours',{}).values()):return False
                if any(not count(meta[k]) for k in ('count','skip','complete','last','bpm') if k in meta):return False
                if any(not isinstance(meta[k],str) for k in ('album','genre','lang') if k in meta):return False
    if any(not isinstance(v,str) or not re.fullmatch(r'w[0-9]{1,20}',v) for v in d.get('bindings',{}).values()):return False
    if any(not isinstance(meta,dict) or any(k not in ('name','artist','album','date','genre') or not isinstance(v,str) for k,v in meta.items()) for meta in d.get('tags',{}).values()):return False
    return isinstance(d,dict) and d.get('version')==1 and ids(d.get('queue')) and ids(d.get('favorites')) and all(isinstance(d.get(k),dict) and all(isinstance(v,(float,int)) and abs(v)<=5 for v in d[k].values()) for k in ('ratings','offsets')) and d.get('mode') in (0,1,2) and type(d.get('cursor'))==int and isinstance(d.get('pos'),(int,float)) and 0<=d['pos']<=86400

