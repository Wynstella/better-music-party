"""Smoke test, independent of room and accounts. All real music is decoded to a null sink."""
import sys,time,json,queue,threading,subprocess as sp
from pathlib import Path
p=sp.Popen(['py','-3','-X','utf8','engine.py','--check'],stdin=sp.PIPE,stdout=sp.PIPE)
messages=queue.Queue()
def listen():
    for line in p.stdout:messages.put(json.loads(line))
threading.Thread(target=listen,daemon=True).start()
def send(*cmd):
    p.stdin.write((json.dumps(cmd)+'\n').encode())
    p.stdin.flush()
def wait(fn,timeout=17):
    until=time.monotonic()+timeout
    while time.monotonic()<until:
        r=messages.get(timeout=max(.01,until-time.monotonic()))
        if fn(r):return r
    raise TimeoutError
try:
    devices=wait(lambda r:'devices'in r)['devices']
    dac=next((x for x in devices if 'DC04U' in x['description']),None)
    lib=wait(lambda r:'library'in r)['library']
    assert len(lib)>0
    wait(lambda r:r.get('pos',0)>.1)
    send('pause');a=wait(lambda r:r.get('paused')==True and 'pos'in r)['pos']
    send('seek',32)
    b=wait(lambda r:abs(r.get('pos',0)-32)<.4 and r.get('paused'))['pos']
    send('pause');wait(lambda r:r.get('pos',0)>b+.25)
    print('pause seek resume OK')
    if dac:
        send('output',dac['name'],True)
        wait(lambda r:r.get('exclusive') and r.get('device')==dac['name'])
        wait(lambda r:r.get('pos',0)>32.4 and r.get('paused')==False)
        print('DC04U settings + restart (null output) OK')
        send('output','auto',False);wait(lambda r:r.get('exclusive')==False)
    send('clear');wait(lambda r:r.get('queue')==[])
    send('list',lib[2:5],0);wait(lambda r:r.get('pos',0)>0)
    send('next');r=wait(lambda r:r.get('current')==lib[3])
    send('prev');wait(lambda r:r.get('current')==lib[2])
    send('add',lib[5]);wait(lambda r:len(r.get('queue',[]))==4)
    send('remove',1);wait(lambda r:r.get('queue')==[lib[2],lib[4],lib[5]])
    send('undo');wait(lambda r:r.get('queue')==lib[2:6])
    send('reorder',3,0);wait(lambda r:r.get('queue')==[lib[5]]+lib[2:5])
    for kind in ['artist','album','song']:
        send('detail',kind,lib[2]);wait(lambda r:r.get('detail',{}).get('kind')==kind)
    send('prefs','pulse',True);wait(lambda r:r.get('prefs',{}).get('pulse'))
    assert len(wait(lambda r:r.get('beat'))['beat'])>72
    send('clear');wait(lambda r:r.get('queue')==[])
    send('add',lib[0]);wait(lambda r:r.get('paused')==False and r.get('pos',0)>0)
    print('undo, reorder, details, bass envelope and first request OK')
    send('mode');wait(lambda r:'mode'in r)
    print('queue controls OK')
    send('page','search','纯音乐',0);r=wait(lambda r:r.get('results'))
    print('cloud results',len(r['results']))
    send('login');wait(lambda r:len(r.get('qr',''))>100)
    send('cancel');wait(lambda r:r.get('qr')=='')
    print('QR cancel OK')
finally:
    send('quit');p.wait(timeout=8)

