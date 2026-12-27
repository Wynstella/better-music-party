"""One guest connection. Session-only SignalR client with explicit user actions."""
from collections import deque
from datetime import datetime
import http.cookiejar,json,math,re,statistics,threading,time
from urllib import request,parse

class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self,*args):return None

def origin(value):
    if not isinstance(value,str) or not re.fullmatch(r'https?://[a-zA-Z0-9.-]+(?::[0-9]{1,5})?/?',value):raise ValueError()
    u=parse.urlsplit(value)
    if not u.hostname or u.port==0 or (u.scheme=='http' and u.hostname not in ('localhost','127.0.0.1')):raise ValueError()
    return value.rstrip('/')

def media(base,path):
    if re.fullmatch(r'/(?:musicproxy/[a-fA-F0-9]{32}|api/local-tracks/[a-fA-F0-9]{32}/audio/[a-fA-F0-9]{32})',path):
        return base+path
    if re.fullmatch(r'https://[a-zA-Z0-9.-]+\.music\.126\.net/[^\s\\#]+',path):return path
    raise ValueError()

def cover_url(base,path):
    """Validate and normalize a room track cover URL; return empty string if unsafe or missing."""
    if not isinstance(path,str) or not path or any(c.isspace() for c in path) or '\\' in path or '#' in path:return ''
    if re.fullmatch(r'/api/local-tracks/[a-fA-F0-9]{32}/cover',path):return base+path
    if path.startswith('http://') and re.fullmatch(r'http://[a-zA-Z0-9.-]+\.music\.126\.net/[^\s\\#]+',path):
        return 'https://'+path[7:]
    if base.startswith('http://') and path.startswith(base+'/api/local-tracks/'):
        suffix=path[len(base):]
        if re.fullmatch(r'/api/local-tracks/[a-fA-F0-9]{32}/cover',suffix):return path
    if re.fullmatch(r'https://[a-zA-Z0-9.-]+/[^\s\\#]+',path):return path
    return ''

def _percentile(sorted_values,pct):
    if not sorted_values:return 0.0
    if len(sorted_values)==1:return float(sorted_values[0])
    pos=(len(sorted_values)-1)*pct/100.0
    lo=int(math.floor(pos))
    hi=min(len(sorted_values)-1,lo+1)
    frac=pos-lo
    return float(sorted_values[lo]*(1.0-frac)+sorted_values[hi]*frac)

_PUSH_EVENTS=frozenset((
    'SetNowPlaying','RoomPlaybackState','PlaybackPosition','PlaybackStopped',
    'StudioChanged','RoomOwnerChanged','CurrentSongLiked','PlaybackHistoryChanged','OnlineUserLogin','OnlineUserLogout','OnlineUserRename','MusicCut','RoomEvent','RoomEvents','QueueChanged','QueueDelta','PrepareNextPlayback'
))

class Guest:
    def __init__(self,url,events):
        self.base=origin(url)
        self.events=events
        self.http=request.build_opener(NoRedirect,request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.stop=threading.Event()
        self.endpoint=None
        self.track=None
        self.url=''
        self.muted=False
        self.paused=False
        self.connected=False
        self.rtt=0.0
        self.stamp=0.0
        self.position=0.0
        self.conn_id=0
        self.rtt_samples=deque(maxlen=20)
        self.drift_samples=deque(maxlen=240)
        self._lock=threading.Lock()
        self._inv_seq=0
        self._pending={}
        self.actions=threading.Lock()
        self.outbox=deque()
        self.sending=False
        self.qr_generation=0
    def room_api(self,action,value=''):
        cid=self.conn_id
        if action in ('login','cancel'):
            self.qr_generation+=1
            if action=='cancel':return
        generation=self.qr_generation
        def worker():
            try:
                if action=='rules':
                    options=json.loads(self.req('/api/studio/options'))['options']
                    self.emit('Rules',{k:options.get(k) is True for k in ('guestsMove','guestsSeek','guestsSkip','guestsDelete','round')},conn_id=cid)
                if action=='shared':
                    data=json.loads(self.req('/api/studio/shared-library'))
                    rows=[dict(id=t['id'],name=str(t.get('name',''))[:180],artist=' / '.join(t.get('artists',[]))[:180] if isinstance(t.get('artists'),list) else str(t.get('artists',''))[:180],format=str(t.get('format',''))[:12],album=str(t.get('album',''))[:160],seconds=t.get('seconds')) for t in data.get('tracks',[]) if re.fullmatch('[a-zA-Z0-9_-]{1,96}',t.get('id',''))]
                    self.emit('Shared',rows,conn_id=cid)
                if action=='shared_play' and re.fullmatch('[a-zA-Z0-9_-]{1,96}',value):
                    req=request.Request(self.base+'/api/studio/play/'+value,b'',{'X-Party':'1'})
                    with self.http.open(req,timeout=20) as res:
                        if res.status!=200:raise ValueError()
                    self.emit('Result','EnqueueMusic',None,conn_id=cid)
                if action=='login' and self.base=='http://127.0.0.1:5000':
                    path='/api/neteasecloudmusic/qr'
                    image=json.loads(self.req(path,b''))['image'].split(',')[-1]
                    if generation!=self.qr_generation or cid!=self.conn_id:return
                    self.emit('LoginImage',image,conn_id=cid)
                    for _ in range(55):
                        if self.stop.wait(2) or generation!=self.qr_generation or cid!=self.conn_id:return
                        state=json.loads(self.req(path))['state']
                        if state=='authenticated':
                            self.emit('LoginImage','',conn_id=cid)
                            self.invoke(self.endpoint,'GetRoomPermissions',[],cid)
                            self.invoke(self.endpoint,'GetOnlineUsers',[],cid)
                            self.emit('RoomLoginOK',conn_id=cid);return
                        if state=='expired':break
                    raise ValueError()
            except Exception:
                if action!='rules' and generation==self.qr_generation:self.emit('ActionError',action,conn_id=cid)
        threading.Thread(target=worker,daemon=True).start()
    def submit(self,ops):
        path,cid=self.endpoint,self.conn_id
        with self.actions:
            if not path or len(self.outbox)>=40:
                self.emit('ActionError','busy');return
            self.outbox.append((path,cid,ops))
            if self.sending:return
            self.sending=True
        def write():
            while True:
                with self.actions:
                    if not self.outbox:
                        self.sending=False;return
                    url,generation,batch=self.outbox.popleft()
                try:
                    for method,args in batch:
                        if self.stop.is_set() or generation!=self.conn_id or self.endpoint!=url:break
                        self.invoke(url,method,args,generation)
                except Exception:self.emit('ActionError','network',conn_id=generation)
        threading.Thread(target=write,daemon=True).start()
    def req(self,path,body=None,method=None,timeout=8):
        req=request.Request(self.base+path,body,{'Content-Type':'text/plain;charset=UTF-8'},method=method)
        with self.http.open(req,timeout=timeout) as res:
            if res.status==204 and not method:raise ConnectionError()
            b=res.read(4_194_305)
            if len(b)>4_194_304:raise ValueError()
            return b
    def post(self,path,msg):
        t=time.monotonic()
        self.req(path,json.dumps(msg).encode()+b'\x1e')
        self.record_rtt(time.monotonic()-t)
    def invoke(self,path,target,arguments=None,conn_id=None):
        """Send a SignalR invocation frame and track its pending completion."""
        now=time.monotonic()
        with self._lock:
            self._inv_seq+=1
            inv_id=str(self._inv_seq)
            cid=self.conn_id if conn_id is None else conn_id
            if len(self._pending)>64:
                cutoff=now-30.0
                self._pending={k:v for k,v in self._pending.items() if v[1]>=cutoff}
            self._pending[inv_id]=(target,now,cid)
        try:
            self.post(path,dict(type=1,invocationId=inv_id,target=target,arguments=list(arguments or [])))
        except Exception:
            with self._lock:self._pending.pop(inv_id,None)
            raise
        return inv_id
    def emit(self,name,*args,conn_id=None):
        if not self.stop.is_set():
            cid=self.conn_id if conn_id is None else conn_id
            self.events.put((('room',self),(name,args,time.monotonic(),cid)))
    def start(self):
        threading.Thread(target=self.run,daemon=True).start()
    def close(self):
        self.stop.set()
        if self.endpoint:threading.Thread(target=self.drop,args=(self.endpoint,),daemon=True).start()
    def drop(self,path):
        try:self.req(path,method='DELETE',timeout=3)
        except Exception:pass
    def record_rtt(self,sample):
        """Record an RTT sample in seconds and update the jitter-filtered RTT estimate."""
        val=float(sample)
        if not math.isfinite(val) or val<0 or val>5.0:return
        with self._lock:
            if val>2.0 and self.rtt_samples:return
            self.rtt_samples.append(min(2.0,val))
            ordered=sorted(self.rtt_samples)
            low=ordered[:max(1,(len(ordered)+1)//2)]
            self.rtt=min(0.8,float(statistics.median(low)))
    def rtt_stats(self):
        """Return recent RTT summary statistics in milliseconds."""
        with self._lock:
            samples=list(self.rtt_samples)
            current=self.rtt
        if not samples:
            return dict(count=0,currentMs=round(current*1000,1),lastMs=0.0,minMs=0.0,medianMs=0.0,p95Ms=0.0,maxMs=0.0)
        ordered=sorted(samples)
        return dict(
            count=len(ordered),
            currentMs=round(current*1000,1),
            lastMs=round(samples[-1]*1000,1),
            minMs=round(ordered[0]*1000,1),
            medianMs=round(_percentile(ordered,50)*1000,1),
            p95Ms=round(_percentile(ordered,95)*1000,1),
            maxMs=round(ordered[-1]*1000,1),
        )
    def record_drift(self,drift_seconds):
        """Record signed playback drift (local minus room target) in seconds."""
        val=float(drift_seconds)
        if not math.isfinite(val) or abs(val)>60.0:return
        with self._lock:self.drift_samples.append(val)
    def drift_stats(self):
        """Return recent drift distribution statistics in milliseconds."""
        with self._lock:samples=list(self.drift_samples)
        if not samples:
            return dict(count=0,lastMs=0.0,meanMs=0.0,absMeanMs=0.0,p50Ms=0.0,p95Ms=0.0,maxMs=0.0)
        abs_sorted=sorted(abs(x) for x in samples)
        return dict(
            count=len(samples),
            lastMs=round(samples[-1]*1000,1),
            meanMs=round((sum(samples)/len(samples))*1000,1),
            absMeanMs=round((sum(abs_sorted)/len(abs_sorted))*1000,1),
            p50Ms=round(_percentile(abs_sorted,50)*1000,1),
            p95Ms=round(_percentile(abs_sorted,95)*1000,1),
            maxMs=round(abs_sorted[-1]*1000,1),
        )
    def request_snapshots(self,path,cid):
        """Fetch current track, queue, room events, and prepared next playback snapshots."""
        for target in ('RequestSetNowPlaying','GetQueueState','GetRoomEvents','GetPreparedPlayback','GetPlaybackHistory','GetOnlineUsers','GetRoomPermissions'):
            if self.stop.is_set():return
            try:self.invoke(path,target,[],conn_id=cid)
            except ConnectionError:raise
            except Exception:
                if target=='RequestSetNowPlaying':raise
    def request_queue(self):
        """Asynchronously request a fresh queue snapshot to heal revision gaps."""
        path=self.endpoint
        if not path or self.stop.is_set():return
        cid=self.conn_id
        def fetch():
            try:self.invoke(path,'GetQueueState',[],conn_id=cid)
            except Exception:pass
        threading.Thread(target=fetch,daemon=True).start()
    def refresh(self,path,done,cid):
        while not done.wait(8) and not self.stop.is_set():
            try:
                self.invoke(path,'RequestSetNowPlaying',[],conn_id=cid)
            except Exception:
                done.set();self.drop(path);return
    def _handle_completion(self,msg,cid):
        inv_id=str(msg.get('invocationId') or '')
        with self._lock:meta=self._pending.pop(inv_id,None)
        if meta is None or meta[2]!=cid:return
        if 'error' in msg:
            self.emit('ActionError',meta[0],conn_id=cid);return
        target=meta[0]
        result=msg.get('result')
        if target in ('GetPlaybackHistory','GetOnlineUsers','GetRoomPermissions','LikeCurrentSong','RemoveQueuedSong','MoveQueuedSong','EnqueueMusic','ChatSay','Rename'):
            self.emit('Result',target,result,conn_id=cid)
        elif target=='GetQueueState' and isinstance(result,dict):
            self.emit('QueueState',result,conn_id=cid)
        elif target=='GetRoomEvents' and isinstance(result,list):
            self.emit('RoomEvents',result,conn_id=cid)
        elif target=='GetPreparedPlayback':
            self.emit('PrepareNextPlayback',result,conn_id=cid)
        elif target=='RequestSetNowPlaying' and isinstance(result,int):
            self.emit('QueueRevision',result,conn_id=cid)
    def run(self):
        for attempt in range(5):
            if self.stop.is_set():return
            done=threading.Event()
            try:
                self.user_id=json.loads(self.req('/api/profile')).get('id')
                if not self.user_id:raise ValueError()
                result=json.loads(self.req('/music/negotiate?negotiateVersion=1',b''))
                path='/music?id='+parse.quote(result['connectionToken'],safe='')
                if self.stop.is_set():return
                with self._lock:
                    self.conn_id+=1
                    cid=self.conn_id
                    self._pending.clear()
                    self.rtt_samples.clear()
                self.endpoint=path
                t=time.monotonic()
                self.req(path)
                self.record_rtt(time.monotonic()-t)
                self.post(path,dict(protocol='json',version=1))
                first=True
                while not self.stop.is_set() and not done.is_set():
                    packet=self.req(path,timeout=26)
                    for frame in packet.split(b'\x1e'):
                        if not frame:continue
                        msg=json.loads(frame)
                        if first:
                            if 'error' in msg or 'type' in msg:raise ValueError()
                            first=False
                            self.request_snapshots(path,cid)
                            threading.Thread(target=self.refresh,args=(path,done,cid),daemon=True).start()
                        elif msg.get('type')==6:continue
                        elif msg.get('type')==7:raise ConnectionError()
                        elif msg.get('type')==3:self._handle_completion(msg,cid)
                        elif msg.get('type')==1 and msg.get('target') in _PUSH_EVENTS:
                            self.emit(msg['target'],*msg.get('arguments',[]),conn_id=cid)
            except Exception:pass
            finally:
                done.set()
                if self.endpoint:self.drop(self.endpoint)
                self.endpoint=None
            if self.stop.is_set():return
            if attempt==4 or not self.connected:break
            self.emit('retry',conn_id=self.conn_id)
            if self.stop.wait(min(8,2**attempt)):return
        self.emit('failed',conn_id=self.conn_id)
    def anchor(self,seconds,stamp,start=None,snap=True):
        """Update playback clock anchor, snapping on state/seek changes or smoothing heartbeats."""
        value=float(seconds)
        if not math.isfinite(value) or not -10<=value<=86400:raise ValueError()
        if snap or self.paused or self.stamp<=0:
            self.position=max(0.0,value)
            self.stamp=stamp-self.rtt/2+max(0.0,-value)
            if start and not value and not self.paused:
                try:
                    delta=datetime.fromisoformat(start).timestamp()-time.time()
                    if 0<delta<5:self.stamp=stamp+delta
                except (ValueError,TypeError,OverflowError):pass
            return
        predicted=self.position+max(0.0,stamp-self.stamp)
        measured=max(0.0,value)+self.rtt/2
        err=measured-predicted
        if abs(err)>0.45:
            self.position=max(0.0,value)
            self.stamp=stamp-self.rtt/2+max(0.0,-value)
        else:
            clamped=max(-0.12,min(0.12,err))
            self.stamp-=0.25*clamped
    def target(self):
        return self.position+(0 if self.paused else max(0.0,time.monotonic()-self.stamp))
