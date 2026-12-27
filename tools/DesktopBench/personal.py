"""Isolated player demo. Run from the prepared scratch directory, one instance at a time."""
from pathlib import Path
import subprocess as sp,os,time,sys,json,urllib.request,socket
import msvcrt
lock=open("personal.lock","a+b")
try:msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
except OSError:raise SystemExit("Close the other prototype first")
source=Path(__file__).resolve().parent
verify='--verify' in sys.argv
native='--gp' in sys.argv
flags=sp.CREATE_NO_WINDOW
pipe=r'\\.\pipe\mpstudio'+str(time.time_ns())
mpv=os.path.expandvars(r'%LOCALAPPDATA%\BetterMusicParty\Audio\mpv\mpv.exe')
paths=[str(Path(x).resolve(strict=True)) for x in sys.argv[1:] if not x.startswith('--')]
silent=verify or not paths
if not paths: paths=['fixture.flac']*3
assert len(paths)<=3
gateway=app=player=None
def command(*args):
    with open(pipe,'r+b',buffering=0) as f:
        f.write((json.dumps(dict(command=args,request_id=5))+'\n').encode())
        while True:
            r=json.loads(f.readline())
            if r.get("request_id")==5:return r.get("data")
def now():return command("get_property","time-pos")
def mark(file,text):
    partial=Path(file+'.new');partial.write_text(text)
    for i in range(40):
        try:partial.replace(file);return
        except PermissionError:time.sleep(.005)
    raise RuntimeError(file)
def boot():
    for port in (33671,33672):
        with socket.socket() as s:
            s.bind(('127.0.0.1',port))
    proc=sp.Popen(['node',str(source/'gateway.cjs'),'--studio'],creationflags=flags,stdout=sp.PIPE)
    if not proc.stdout.readline().startswith(b'room-ready'):raise RuntimeError('room startup')
    for _ in range(60):
        try:
            with urllib.request.urlopen('http://127.0.0.1:33671/api/profile',timeout=1) as r:
                if r.status==200:return proc
        except OSError:time.sleep(.1)
    raise RuntimeError('timeout')
for name in ['room.go','back.go','command.txt','clock.txt','frames.txt','personal.ready']:
    Path(name).unlink(missing_ok=True)
try:
    player=sp.Popen([mpv,'--no-config','--no-video','--loop-playlist=inf','--input-ipc-server='+pipe]+(['--ao=null'] if silent else [])+['--']+paths,creationflags=flags,stdout=sp.DEVNULL,stderr=sp.DEVNULL)
    time.sleep(.55)
    assert now()!=None
    app=sp.Popen(['target/release/mp-studio.exe' if native else 'studio/Studio.exe'],env={**os.environ,**({'MP_ROOM_TEST':'1'} if verify else {})})
    stage=0;last=time.monotonic();started=last
    while app.poll()==None:
        t=time.monotonic()
        if verify and t-started>85:raise RuntimeError(('timeout',stage))
        val=now();index=command('get_property','playlist-pos')
        if val is not None and index is not None:mark('clock.txt',str(index)+' '+str(val))
        if verify and native and Path('personal.ready').exists() and t-last>1:
            if stage==0:mark('command.txt','pause');pos=val
            if stage==1:
                assert abs(val-pos)<.15
                mark('command.txt','next')
            if stage==2:
                assert index==1 and val>.4
                print('local pause + next pass',flush=True);break
            stage+=1;last=t
        if verify and not native and stage in (1,3) and Path("frames.txt").exists():
            stats=json.loads(Path('frames.txt').read_text())['stats']
            assert not stats.get('error') and stats['end']-stats['begin']>1.7,stats.get('error')
            print(stats,flush=True)
            assert stats['owner']==(stage==1)
            if stage==1:origin=stats['epoch']/1000-stats['begin']
            else:
                drift=stats['epoch']/1000-stats['begin']-origin
                print('join drift',round(drift,3),flush=True)
                assert stats['begin']>1 and abs(drift)<1
            assert abs(now()-pos)<.2
            print('room verified',stage,round(stats['end']-stats['begin'],2),flush=True)
            Path("frames.txt").unlink();mark("back.go","1");stage+=1
        if verify and not native and stage==4 and val and val>pos+1:
            print('personal progress restored',round(pos,2),round(val,2),flush=True);break
        file=Path('command.txt')
        if file.exists():
            msg=file.read_text()
            if not msg:continue
            file.unlink()
            if msg=='pause':command('cycle','pause')
            if msg=='next':
                command('playlist-next','force');command('set_property','pause',False)
            if msg in ('create','join'):
                if msg=='create' and not gateway:gateway=boot()
                if msg=='join' and not gateway:
                    with socket.socket() as s:
                        if s.connect_ex(('127.0.0.1',33671)):print('No demo room');continue
                paused=command('get_property','pause');command('set_property','pause',True)
                pos=now();mark('room.go',msg);stage+=1
            if msg=='resume':command('set_property','pause',paused)
        time.sleep(.09)
    if verify and app.poll()!=None:raise RuntimeError('unexpected exit')
finally:
    if app and app.poll()==None:app.terminate();app.wait()
    if player and player.poll()==None:player.terminate();player.wait()
    if gateway and gateway.poll()==None:
        urllib.request.urlopen("http://127.0.0.1:33671/finish",timeout=3).close()
        gateway.wait(5)




