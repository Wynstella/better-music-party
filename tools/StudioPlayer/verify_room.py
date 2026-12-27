"""Integration test against an isolated installation of the ASP.NET room, using null audio."""
import os,sys,tempfile,time,subprocess,socket,queue,json
from pathlib import Path
sys.argv.append('--check')
import engine as e
from room import Guest,origin,media
from urllib.request import Request
for invalid in ['https://a:b@example.org','file:///D:/','http://example.org','https://example.org/?key=x']:
    try:origin(invalid)
    except ValueError:continue
    raise AssertionError()
for invalid in ['file:///test','//example.org','/api/profile','/musicproxy/../test']:
    try:media('https://example.org',invalid)
    except ValueError:continue
    raise AssertionError()
def wait(cond,seconds=12):
    end=time.monotonic()+seconds
    while time.monotonic()<end:
        try:
            k,data=e.events.get(timeout=.075)
            e.route(k,data)
        except queue.Empty:pass
        e.tick()
        if cond():return
    raise AssertionError(('timeout',bool(e.listener.g),bool(e.listener.key),e.loaded,round(e.pos,1)))
def run(root,server):
    e.home=root;e.diary=e.ft.Diary(root/'log.json')
    (root/'art').mkdir()
    out={}
    e.emit=lambda **kw:out.update(kw)
    with socket.socket() as socket0:
        socket0.bind(('127.0.0.1',0));port=socket0.getsockname()[1]
    base='http://127.0.0.1:'+str(port)
    env=dict(os.environ,ASPNETCORE_URLS=base,DataPath=str(root/'data'),MusicDownloadPath=str(root/'library'),FrontEndUrl=base+'0',ASPNETCORE_CONTENTROOT=str(root))
    for k in ('NeteaseCloudMusic','QQMusic','Bilibili'):env['MusicApi__'+k+'__Enabled']='false'
    env['FrontEndUrl']='http://127.0.0.1:1'
    proc=subprocess.Popen([str(server),'--contentRoot',str(root),'--urls',base],env=env,cwd=root,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    try:
        control=Guest(base,e.events)
        for _ in range(55):
            if proc.poll()!=None:raise RuntimeError('isolated host failed')
            try:json.loads(control.req('/api/profile'));break
            except Exception:time.sleep(.12)
        else:raise RuntimeError('not ready')
        print('isolated guest OK',flush=True)
        p=root/'tone.flac'
        subprocess.run(['./ffmpeg.exe','-loglevel','error','-f','lavfi','-i','sine=frequency=240:duration=12','-c:a','flac',str(p)],check=True)
        e.songs['lx']=dict(id='lx',name='Fixture',artist='Artist',album='',dur=120,path=str(p),fmt='FLAC')
        e.playq[:]=['lx']
        e.play(0,1.2,True)
        wait(lambda:e.loaded)
        e.route('cmd',['join',base])
        wait(lambda:e.listener.saved is not None)
        assert not e.listener.key
        print('empty room OK',flush=True)
        wait(lambda:out.get('roomPeople'))
        e.route('cmd',['room','chat','Hello fixture'])
        wait(lambda:any(x['text']=='Hello fixture' for x in out.get('roomLog',[])))
        entry=next(x for x in out['roomLog'] if x['text']=='Hello fixture')
        e.route('cmd',['room','react',entry['id']])
        wait(lambda:any(x['id']==entry['id'] and x['likes']==1 for x in out['roomLog']))
        e.route('cmd',['room','rename','SoloTest'])
        wait(lambda:any(x['name']=='SoloTest' for x in out['roomPeople']))
        e.route('cmd',['room','shared'])
        # The isolated backend can report the closed shared library either as
        # an action error or as an unavailable-library state. Both are the
        # intended guest-facing result and keep the room itself connected.
        wait(lambda: out.get('roomLibraryState') == 'unavailable' or '尚未开放' in out.get('note','') or '拒绝' in out.get('note',''))
        print('chat, reactions, member list, closed library and rename OK',flush=True)
        def upload(title):
            req=Request(base+'/api/local-tracks',p.read_bytes(),{'Content-Type':'application/octet-stream','X-Track-Filename':title+'.flac'})
            with control.http.open(req,timeout=10) as res:assert res.status==204
        upload('Pulse')
        wait(lambda:e.loaded and e.pos>.45 or not e.listener.g)
        assert e.listener.key,out.get("note")
        g=e.listener.g
        print('live local audio OK',round(e.pos,2),flush=True)
        e.route('cmd',['room','like'])
        wait(lambda:out.get('roomLiked') and out.get('roomLikes')==1)
        assert not out.get('roomOwner')
        e.route('cmd',['room','toggle'])
        wait(lambda:'拒绝' in out.get('note',''))
        print('song like and owner guard OK',flush=True)
        def inject(name,*args):
            e.listener.event(g,(name,args,time.monotonic()))
        inject('RoomPlaybackState',True,2.4,g.track)
        wait(lambda:e.paused and abs(e.pos-2.4)<.2)
        inject('PlaybackPosition',g.track,3.2)
        wait(lambda:abs(e.pos-3.2)<.2)
        inject('RoomPlaybackState',False,1.0,g.track)
        wait(lambda:not e.paused and 1<e.pos<1.6)
        e.route('cmd',['pause']);wait(lambda:e.paused)
        e.route('cmd',['pause']);wait(lambda:not e.paused)
        print('synthetic pause, seek, resume and local pause OK',flush=True)
        stamp=g.track
        previous=g.endpoint
        g.drop(previous)
        wait(lambda:g.endpoint and g.endpoint!=previous and e.loaded and not e.paused and g.track==stamp,12)
        print('automatic reconnect OK',flush=True)
        upload('Next')
        wait(lambda:out.get("nextCard") and out['nextCard']['name']=='Next',5)
        assert out['roomQueue'][0]['name']=='Next'
        out['note']=''
        e.route('cmd',['room','delete',out['roomQueue'][0]['id']])
        wait(lambda:'权限' in out.get('note','') or '拒绝' in out.get('note',''))
        assert out['roomQueue'][0]['name']=='Next'
        print("next card confirmed",flush=True)
        wait(lambda:g.track and g.track!=stamp and e.loaded,32)
        print('server track switch OK',flush=True)
        e.route('cmd',['leave'])
        wait(lambda:e.loaded and e.paused and e.current()=='lx')
        assert e.playq==['lx'] and abs(e.pos-1.2)<.25
        assert 'musicproxy' not in (root/'state.json').read_text()
        assert 'local-tracks' not in (root/'state.json').read_text()
        assert json.loads((root/'state.json').read_text())['quickRoom']==base
        e.route('cmd',['quick'])
        wait(lambda:e.listener.g and e.listener.g.connected and e.loaded)
        assert e.listener.g.base==base
        e.route('cmd',['quick'])
        wait(lambda:not e.listener.g and e.loaded and e.current()=='lx')
        e.route('cmd',['forget_room'])
        assert base not in (root/'state.json').read_text()
        print('restore, one-click return, forget and isolation OK')
    finally:
        if e.listener.g:e.listener.g.close()
        e.stop();proc.terminate();proc.wait(timeout=5)
        e.pool.shutdown(wait=True,cancel_futures=True)
if __name__=='__main__':
    with tempfile.TemporaryDirectory() as d:run(Path(d),Path(sys.argv[1]).resolve())
