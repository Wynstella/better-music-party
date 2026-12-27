"""Room transport adapter. All state transitions run on the broker loop."""
from collections import OrderedDict
from datetime import datetime
def local_clock(stamp):
    try:return datetime.fromisoformat(stamp).astimezone().strftime('%H:%M')
    except (ValueError,TypeError):return '' 
import hashlib,math,re,time
from room import Guest,cover_url,media

_UNSET=object()

def _format_artists(raw):
    if isinstance(raw,str):return raw[:240]
    if not isinstance(raw,list):return ''
    names=[]
    for item in raw:
        if isinstance(item,dict):name=str(item.get('name') or '')
        else:name=str(item or '')
        if name:names.append(name)
    return ' / '.join(names)[:240]

def apply_queue_delta(current_rev,entries,delta):
    """Apply an incremental QueueDelta onto the current queue snapshot."""
    rev=delta.get('revision')
    if not isinstance(rev,int) or rev!=current_rev+1:return None
    kind=delta.get('kind')
    aid=delta.get('actionId')
    if not aid:return None
    idx=next((i for i,x in enumerate(entries) if x.get('actionId')==aid),-1)
    if kind=='append':
        entry=delta.get('entry')
        if idx>=0 or not isinstance(entry,dict) or entry.get('actionId')!=aid:return None
        return rev,entries+[entry]
    if idx<0:return None
    nxt=list(entries)
    item=nxt.pop(idx)
    if kind=='moveToFront':
        nxt.insert(0,item)
    elif kind=='move':
        tid=delta.get('targetActionId')
        after=delta.get('after')
        tidx=next((i for i,x in enumerate(nxt) if x.get('actionId')==tid),-1)
        if tidx<0 or not isinstance(after,bool):return None
        nxt.insert(tidx+(1 if after else 0),item)
    elif kind!='remove':
        return None
    return rev,nxt

class Listener:
    def __init__(self,engine):
        self.e=engine
        self.g=None
        self.saved=None
        self.key=''
        self.last_fix=0.0
        self.speed=1.0
        self.delay_cache=0.0
        self.first_sync=False
        self.reconnecting=False
        self.last_stats=0.0
        self.queue=[]
        self.queue_revision=-1
        self.latest_queue_revision=-1
        self.prepared=None
        self.seen_orders=OrderedDict()
        self.timeline=OrderedDict();self.cloud_id=''
        self.last_report=0
        self.next_card=_UNSET

    def _reset_room_state(self):
        self.speed=1.0
        self.delay_cache=0.0
        self.first_sync=False
        self.reconnecting=False
        self.last_fix=0.0
        self.last_stats=0.0
        self.queue=[]
        self.queue_revision=-1
        self.latest_queue_revision=-1
        self.prepared=None
        self.seen_orders.clear()
        self.timeline.clear()
        self.e.emit(roomRules={},roomQR='',roomShared=[],roomLog=[],roomQueue=[],roomHistory=[],roomPeople=[],roomOwner=False,roomLiked=False,roomLikes=0)
        self.next_card=_UNSET

    def _reset_speed(self):
        if self.speed!=1.0:
            if self.e.mp and self.e.mp.poll() is None:
                try:self.e.ipc('set_property','speed',1.0)
                except OSError:pass
            self.speed=1.0

    def measure_delay(self):
        """Read measurable local audio/DSP and buffer delays in seconds."""
        e=self.e
        total=0.0
        dsp=getattr(e,'dsp_delay',None)
        if isinstance(dsp,(int,float)) and math.isfinite(dsp):
            total+=max(-1.0,min(2.0,float(dsp)))
        elif hasattr(e,'get') and e.mp and e.mp.poll() is None:
            try:
                val=e.get('audio-delay')
                if isinstance(val,(int,float)) and math.isfinite(val):
                    total+=max(-1.0,min(2.0,float(val)))
            except Exception:pass
        buf=getattr(e,'buffer_delay',None)
        if isinstance(buf,(int,float)) and math.isfinite(buf):
            total+=max(0.0,min(2.0,float(buf)))
        return max(-1.0,min(2.0,total))

    def stats(self):
        """Return recent RTT and drift distribution statistics for the active guest."""
        if not self.g:return None
        return dict(rtt=self.g.rtt_stats(),drift=self.g.drift_stats(),delayMs=round(self.delay_cache*1000,1))

    def emit_stats(self,force=False):
        if not self.g:return
        now=time.monotonic()
        if force or now-self.last_stats>=1.0:
            self.last_stats=now
            self.e.emit(roomStats=self.stats())

    def _next_card_value(self):
        if not self.g or not self.queue:return None
        entry=self.queue[0]
        m=entry.get('music') or {}
        name=str(m.get('name') or '')[:200]
        if not name:return None
        return dict(
            name=name,
            artist=_format_artists(m.get('artists')),
            by=str(entry.get('enqueuerName') or '')[:120],
            cover=cover_url(self.g.base,m.get('coverUrl') or ''),
        )

    def entries(self,entries):
        result=[]
        added=[]
        for entry in entries[:200]:
            if not isinstance(entry,dict) or not isinstance(entry.get('music'),dict):continue
            m=entry['music']
            sid=str(m.get('id',''))[:32]
            cloud=bool(re.fullmatch('[0-9]{1,20}',sid)) and entry.get('serviceName','NeteaseCloudMusic')=='NeteaseCloudMusic'
            key='w'+sid if cloud else ''
            refs=m.get('artistRefs') or []
            aid=refs[0].get('id') if isinstance(refs,list) and refs and isinstance(refs[0],dict) else None
            seconds=m.get('durationMs')
            meta=dict(name=str(m.get('name',''))[:180],artist=_format_artists(m.get('artists')),album=str(m.get('album') or '')[:160],
                      dur=seconds/1000 if isinstance(seconds,(float,int)) and 0<seconds<86400000 else 0,
                      aid=int(aid) if re.fullmatch('[0-9]{1,20}',str(aid)) else None,alid=int(m['albumId']) if re.fullmatch('[0-9]{1,20}',str(m.get('albumId'))) else None)
            if key and key not in self.e.songs:
                self.e.songs[key]=dict(meta,id=key,cover=cover_url(self.g.base,m.get('coverUrl') or '') if str(m.get('coverUrl')).startswith('https://') else '')
                added.append(self.e.songs[key])
            result.append(dict(meta,id=str(entry.get('actionId',''))[:100],song=sid,cloud=key,mine=bool(entry.get('enqueuerId')) and entry.get('enqueuerId')==getattr(self.g,'user_id',None),by=str(entry.get('enqueuerName',''))[:80],service=str(entry.get('serviceName',''))[:48]))
        if added:self.e.emit(items=added)
        return result
    def _emit_next_card(self):
        self.e.emit(roomQueue=self.entries(self.queue))
        card=self._next_card_value()
        if card!=self.next_card:
            self.next_card=card
            self.e.emit(nextCard=card)

    def _handle_room_events(self,events,live):
        if not isinstance(events,list):return
        for ev in events:
            if not isinstance(ev,dict) or not ev.get('id'):continue
            ident=str(ev['id'])[:100]
            self.timeline[ident]=dict(id=ident,kind=str(ev.get('kind',''))[:30],name=str(ev.get('name',''))[:80],text=str(ev.get('content') or '')[:500],sid=str(ev.get('songId') or '')[:20],song=str(ev.get('songName') or '')[:120],time=local_clock(ev.get('sentAt')),likes=ev.get('reactions',0))
            while len(self.timeline)>100:self.timeline.popitem(last=False)
            if ev.get('kind')!='order':continue
            ev_id=str(ev.get('id') or '')
            if not ev_id or ev_id in self.seen_orders:continue
            self.seen_orders[ev_id]=True
            while len(self.seen_orders)>512:self.seen_orders.popitem(last=False)
            if live:
                card=dict(
                    id=ev_id,
                    name=str(ev.get('songName') or '歌曲')[:200],
                    artist=_format_artists(ev.get('songArtists')),
                    by=str(ev.get('name') or '')[:120],
                    cover=cover_url(self.g.base,ev.get('songCoverUrl') or ''),
                )
                self.e.emit(requestCard=card)

        self.e.emit(roomLog=list(reversed(self.timeline.values())))
    def _apply_queue_state(self,state):
        if not isinstance(state,dict):return
        rev=state.get('revision')
        entries=state.get('entries')
        if not isinstance(rev,int) or not isinstance(entries,list) or rev<=self.queue_revision:return
        self.queue_revision=rev
        self.latest_queue_revision=max(self.latest_queue_revision,rev)
        self.queue=[x for x in entries if isinstance(x,dict)]
        self._emit_next_card()

    def _apply_queue_delta(self,delta):
        if not isinstance(delta,dict):return
        rev=delta.get('revision')
        if not isinstance(rev,int) or rev<=self.queue_revision:return
        self.latest_queue_revision=max(self.latest_queue_revision,rev)
        nxt=apply_queue_delta(self.queue_revision,self.queue,delta) if self.queue_revision>=0 else None
        if nxt is not None:
            self.queue_revision,self.queue=nxt
            self._emit_next_card()
        else:
            self.g.request_queue()

    def detach(self,message):
        e=self.e
        had_session=self.saved is not None
        had_next=self.next_card not in (_UNSET,None)
        if self.g:self.g.close()
        self.g=None
        payload=dict(roomActive=False,roomJoined=False,roomStatus='',note=message)
        if had_session or had_next:payload['nextCard']=None
        if had_session:payload['roomStats']=None
        e.emit(**payload)
        if self.saved is None:
            self._reset_room_state()
            return
        self.stop_track()
        position,paused=self.saved
        self.saved=None
        self._reset_room_state()
        if e.playq:e.play(e.cursor,position,paused)
        else:e.emit(current='',paused=True,loading=False,pos=0,lines=[],clip='')

    def stop_track(self):
        e=self.e
        e.serial+=1
        e.waiting=0;e.loaded=e.active=False
        self._reset_speed()
        if e.mp and e.mp.poll() is None:e.ipc('stop')
        if self.key:e.songs.pop(self.key,None)
        self.key=''
        e.pos=0;e.paused=True

    def command(self,op,args):
        e=self.e
        if op=='quick':
            if self.g:return self.command('leave',[])
            return self.command('join',[e.cfg.get('quickRoom','http://127.0.0.1:5000')])
        if op=='forget_room':
            e.cfg.pop('quickRoom',None);e.persist();e.emit(quickRoom='http://127.0.0.1:5000',note='已恢复本机地址');return True
        if op=='join':
            if self.g:return True
            if not e.library and not e.songs and not getattr(e,'scan_ready',False):
                e.note('请等待初始化完成');return True
            self._reset_room_state()
            try:self.g=Guest(args[0],e.events)
            except ValueError:
                e.note('请复制 HTTPS 房间首页地址，本机可用 http://127.0.0.1:5000');return True
            e.emit(roomActive=True,roomStatus='正在连接 · 可随时取消')
            self.g.start();return True
        if op=='leave':
            self.detach('已返回独听');return True
        if op=='room' and self.saved is None:return True
        if self.saved is None:return False
        g=self.g
        if op=='heart' and args and args[0]==self.key:
            ident=getattr(self,'cloud_id','')
            if not ident:return e.note('这首房间歌曲没有网易云编号') or True
            args[0]=ident
            return False
        if op in ('room','add','batch','batch_shuffle','list','seek','next'):
            if self.reconnecting or not g.endpoint:return True
            def submit(name,*values):g.submit([(name,list(values))])
            if op=='next':submit('NextSong')
            elif op=='seek' and g.track:submit('SeekTo',g.track,float(args[0]))
            elif op=='room':
                action=args[0]
                if action=='shared':e.emit(roomLibraryState='loading')
                if action in ('shared','shared_play','login','cancel'):g.room_api(action,args[1] if len(args)>1 else '')
                if action=='like' and g.track:submit('LikeCurrentSong',g.track)
                if action=='toggle':submit('ToggleRoomPlayback')
                if action in ('chat','rename') and args[1].strip():submit('ChatSay' if action=='chat' else 'Rename',args[1].strip()[:500 if action=='chat' else 24])
                if action=='react' and args[1] in self.timeline:submit('ReactChat',args[1])
                if action=='refresh':g.room_api('rules');g.submit([(x,[]) for x in ('GetOnlineUsers','GetQueueState','GetRoomEvents','GetPlaybackHistory','GetRoomPermissions')])
                if action in ('top','delete','up','down'):
                    ids=[x.get('actionId') for x in self.queue]
                    if args[1] not in ids:return True
                    i=ids.index(args[1])
                    if action=='top':submit('TopSong',ids[i])
                    elif action=='delete':submit('RemoveQueuedSong',ids[i])
                    else:
                        j=i+(1 if action=='down' else -1)
                        if 0<=j<len(ids):submit('MoveQueuedSong',ids[i],ids[j],j>i)
            else:
                ids=[args[0]] if op=='add' else [args[0][args[1]]] if op=='list' else args[0]
                keys=[x for x in ids if re.fullmatch('w[0-9]{1,20}',x)]
                if len(keys)!=len(ids):e.note('仅点播网易云曲目，本地文件不会自动上传')
                if len(keys)>50:e.note('单次最多点播 50 首，请减少选择')
                elif keys:g.submit([('EnqueueMusic',[x[1:],'NeteaseCloudMusic']) for x in keys])
            return True
        if op=='pause':
            self.g.muted=not self.g.muted
            self.sync(True);self.status();return True
        if op=='output':
            if args[0]=='auto' or args[0].startswith('wasapi/'):
                e.device,e.exclusive=args
                e.spawn();e.persist()
                if self.key:self.load()
            return True
        if op in ('seek','next','prev','list','add','clear','batch','batch_shuffle','insert_next','clear_next','undo','remove','reorder','index','shuffle','mode','import','scan','uncache'):
            e.note('正在跟随房间，退出同听后可操作独听队列');return True
        return False

    def artwork(self,g,m,item):
        cover=m.get('coverUrl') or ''
        image=None
        if re.fullmatch(r'/api/local-tracks/[0-9a-fA-F]{32}/cover',cover):
            try:image=g.req(cover,timeout=3)
            except Exception:pass
        return self.e.decorate(dict(item,room=m,room_image=image))

    def status(self):
        g=self.g
        s='等待房间点歌' if not g.track else '本机已暂停' if g.muted else '房间暂停' if g.paused else '正在跟随房间'
        self.e.emit(roomJoined=True,roomStatus=s)

    def load(self):
        e=self.e;g=self.g
        if not e.mp or e.mp.poll()!=None:e.spawn()
        e.loaded=e.active=False
        e.waiting=time.monotonic()
        self.speed=1.0
        self.first_sync=True
        self.delay_cache=self.measure_delay()
        e.pos=max(0.0,g.target()+self.delay_cache);e.info='同步播放'
        e.ipc('set_property','pause',True)
        e.ipc('loadfile',g.url,'replace',-1,{'start':str(e.pos)})
        self.last_fix=0.0

    def sync(self,force=False):
        g=self.g;e=self.e
        if not self.key or not e.loaded:return
        now=time.monotonic()
        if self.first_sync:
            self.first_sync=False
            self.delay_cache=self.measure_delay()
            force=True
            initial=True
        else:
            initial=False
        target=max(0.0,g.target()+self.delay_cache)
        drift=e.pos-target
        pause=g.paused or g.muted or now<g.stamp
        if pause:
            self._reset_speed()
            if force and not g.muted and abs(drift)>0.08:
                e.ipc('seek',target,'absolute+exact')
                self.last_fix=now
            if e.paused!=pause:e.ipc('set_property','pause',pause)
            return
        if not self.reconnecting and g.endpoint and now-self.last_report>=5 and not e.paused:
            self.last_report=now
            e.job(('memberRefresh',g.conn_id),g.invoke,g.endpoint,'ReportListening',[g.track,e.pos],g.conn_id)
        if not initial and not force:
            g.record_drift(drift)
        elif initial and abs(drift)<=0.08:
            g.record_drift(drift)
        if force:
            self._reset_speed()
            if abs(drift)>0.08:
                e.ipc('seek',target,'absolute+exact')
                self.last_fix=now
        elif abs(drift)>0.35 and now-self.last_fix>1.5:
            self._reset_speed()
            e.ipc('seek',target,'absolute+exact')
            self.last_fix=now
        elif abs(drift)>0.035:
            desired=round(max(0.96,min(1.04,1.0-drift*0.18)),3)
            if abs(desired-self.speed)>=0.004:
                e.ipc('set_property','speed',desired)
                self.speed=desired
        elif abs(drift)<=0.030 and self.speed!=1.0:
            self._reset_speed()
        if e.paused!=pause:e.ipc('set_property','pause',pause)
        self.emit_stats(force=False)

    def event(self,source,packet):
        if source is not self.g:return
        g=self.g;e=self.e
        event,args,stamp=packet[:3]
        conn_id=packet[3] if len(packet)>3 else None
        if conn_id is not None and conn_id!=g.conn_id:return
        if event=='StudioChanged':return
        if event=='Rules':e.emit(roomRules=args[0]);return
        if event=='RoomOwnerChanged':e.emit(roomOwner=args[0] is True);return
        if event=='Shared':e.emit(roomShared=args[0],roomLibraryState='ready');return
        if event=='LoginImage':e.emit(roomQR=args[0]);return
        if event=='RoomLoginOK':e.emit(note='已在本机房间登录网易云');return
        if event=='ActionError':
            if args[0]=='login':e.emit(roomQR='',note='房间登录超时或服务不可用');return
            if args[0]=='shared':e.emit(roomShared=[],roomLibraryState='unavailable');return
            e.note({'busy':'上一项操作仍在提交','network':'网络中断，未自动重发','EnqueueMusic':'点歌失败，请检查歌曲权限、重复或队列限制'}.get(args[0],'房间拒绝了操作，请检查权限或当前状态'));return
        if event in ('OnlineUserLogin','OnlineUserLogout','OnlineUserRename'):
            if g.endpoint:e.job(('memberRefresh',g.conn_id),g.invoke,g.endpoint,'GetOnlineUsers',[],g.conn_id)
            return
        if event=='PlaybackHistoryChanged':
            if args and isinstance(args[0],dict):e.emit(roomHistory=self.entries(args[0].get('entries',[])))
            return
        if event=='CurrentSongLiked':
            if len(args)>=3 and args[2]==g.track:
                e.emit(roomLikes=args[1])
                if len(args)>3 and args[3]==getattr(g,'user_id',None):e.emit(roomLiked=True)
            return
        if event=='Result':
            method,res=args
            if method=='GetRoomPermissions':e.emit(roomOwner=res is True)
            elif method=='GetOnlineUsers' and isinstance(res,list):e.emit(roomPeople=[dict(name=str(x.get('name',''))[:80],seconds=x.get('listeningSeconds',0)) for x in res[:100] if isinstance(x,dict)])
            elif method=='GetPlaybackHistory' and isinstance(res,dict):e.emit(roomHistory=self.entries(res.get('entries',[])))
            elif method=='LikeCurrentSong':e.emit(roomLiked=True,roomLikes=res)
            elif method in ('RemoveQueuedSong','MoveQueuedSong') and not res:e.note('操作未生效，请确认权限或刷新队列')
            elif method=='EnqueueMusic':e.note('已加入房间待播')
            return
        if event=='failed':self.detach('房间连接失败，已返回独听');return
        if event=='retry':
            self.reconnecting=True;e.emit(roomQR='',roomOwner=False,roomQueue=[],roomShared=[])
            self.queue=[]
            self.queue_revision=-1
            self.latest_queue_revision=-1
            self.prepared=None
            self._reset_speed()
            if self.key and e.loaded:e.ipc('set_property','pause',True)
            g.paused=True
            if self.next_card not in (_UNSET,None):
                self.next_card=None
                e.emit(nextCard=None)
            e.emit(roomStatus='连接中断，正在重连');return
        if event=='RoomEvent':
            if args:self._handle_room_events([args[0]],True)
            return
        if event=='RoomEvents':
            if args:self._handle_room_events(args[0],False)
            return
        if event in ('QueueState','QueueChanged'):
            if args:self._apply_queue_state(args[0])
            return
        if event=='QueueDelta':
            if args:self._apply_queue_delta(args[0])
            return
        if event=='QueueRevision':
            rev=args[0] if args else None
            if isinstance(rev,int) and rev>self.queue_revision:
                self.latest_queue_revision=max(self.latest_queue_revision,rev)
                g.request_queue()
            return
        if event=='PrepareNextPlayback':
            self.prepared=args[0] if args and isinstance(args[0],dict) else None
            if self.prepared and (not self.queue or self.queue[0].get('actionId')!=self.prepared.get('actionId')):
                g.request_queue()
            return
        if event not in ('SetNowPlaying','PlaybackStopped','MusicCut'):
            if not g.track:return
            if event=='PlaybackPosition' and len(args)>=2 and args[0]==g.track:
                g.anchor(args[1],stamp,args[2] if len(args)>2 else None,snap=True)
            elif event=='RoomPlaybackState' and len(args)>=2 and (len(args)<=2 or not args[2] or args[2]==g.track):
                g.paused=bool(args[0]);g.anchor(args[1],stamp,args[3] if len(args)>3 else None,snap=True)
            else:return
            self.sync(True);self.status();self.emit_stats(force=True);return
        if event=='MusicCut':
            cut_pid=args[1].get('playbackId') if len(args)>1 and isinstance(args[1],dict) else None
            if not g.track or (cut_pid and cut_pid!=g.track):return
        if event=='PlaybackStopped' and args and args[0] and args[0]!=g.track:return
        if event=='SetNowPlaying':
            m=args[0];pid=m['playbackId']
            self.cloud_id='w'+str(m['id']) if re.fullmatch('[0-9]{1,20}',str(m.get('id',''))) else ''
            e.emit(roomLikes=args[3] if len(args)>3 else 0,roomLiked=bool(args[4]) if len(args)>4 else False,roomBy=str(args[1] or '')[:80],roomSong=str(m.get('id',''))[:32])
            if not isinstance(pid,str) or not pid:raise ValueError()
            url=media(g.base,m['url'])
            same_track=(pid==g.track and (e.loaded or e.waiting))
            was_reconnecting=self.reconnecting
            self.reconnecting=False
            g.paused=bool(args[5]) if len(args)>5 else False
            g.anchor(args[2],stamp,m.get('startAt'),snap=(not same_track or was_reconnecting))
            if same_track:
                self.sync(force=was_reconnecting);self.status();self.emit_stats(force=was_reconnecting);return
        else:
            self.reconnecting=False
        if self.saved is None:
            e.cfg['quickRoom']=g.base
            e.emit(quickRoom=g.base)
            e.persist()
            self.saved=(e.pos,e.paused or not(e.loaded or e.waiting))
            g.connected=True
        self.stop_track()
        if event in ('PlaybackStopped','MusicCut'):
            g.track=None;e.emit(roomLikes=0,roomLiked=False,roomBy='',roomSong='',current='',pos=0,paused=True,loading=False,lines=[],clip='',info='等待房间点歌')
        else:
            g.track=pid;g.url=url
            self.key='r'+hashlib.sha256((g.base+pid).encode()).hexdigest()[:24]
            item=dict(id=self.key,name=str(m.get('name') or '同听')[:200],artist=_format_artists(m.get('artists')),
                      album=str(m.get('album') or '')[:200],dur=float(m.get('length') or m.get('durationMs') or 0)/1000,fmt='房间')
            if self.cloud_id and self.cloud_id not in e.songs:
                e.songs[self.cloud_id]=dict(item,id=self.cloud_id,cover=cover_url(g.base,m.get('coverUrl') or '') if str(m.get('coverUrl') or '').startswith('https://') else '')
                e.emit(items=[e.songs[self.cloud_id]])
            e.songs[self.key]=item
            e.emit(items=[item],current=self.key,paused=True,loading=True,lines=[],wave=[],clip='',beat=[],pos=g.target(),info='正在同步')
            e.job(('art',e.serial),self.artwork,g,m,item)
            self.load()
        self.emit_stats(force=True)
        self.status()
