"""Local-only integration checks. No real account, output device or LAN listener."""
import sys,tempfile,ssl,json,http.client,subprocess,struct
from pathlib import Path
sys.argv.append('--check')
import engine as e, studio,lab,handset
def dff(p):
    def chunk(name,data):return name+struct.pack('>Q',len(data))+data+b'\0'*(len(data)%2)
    prop=b'SND '+chunk(b'FS  ',struct.pack('>I',2822400))+chunk(b'CHNL',b'\0\2SLFTSRGT')+chunk(b'CMPR',b'DSD \x0enot compressed')
    p.write_bytes(chunk(b'FRM8',b'DSD '+chunk(b'FVER',bytes([1,5,0,0]))+chunk(b'PROP',prop)+chunk(b'DSD ',b'\x69'*705600)))
with tempfile.TemporaryDirectory() as tmp:
    home=e.home=Path(tmp);e.desk=s=studio.Studio(e)
    out={};e.emit=lambda **kw:out.update(kw)
    item=e.tags(Path('fixture.flac').resolve())
    e.songs[item['id']]=item;e.playq=[item['id']];e.library=[item['id']];e.cursor=0
    for key in ['tools',*s.extension_modules]:
        s.command(key)
        assert out['desk']['key']==key and 1<=len(out['desk']['rows'])<=5,key
        for row in out['desk']['rows']:
            for button in row[2]:assert isinstance(button[1],list) and button[1][0] in ('desk','desk_clip','open','list','batch','prefs'),button
    s.lines=[[0,'AB','','',[[0,.5,'A'],[.5,.5,'B']]]]
    s.command('sync','boundary',[0,0,.6]);assert s.lines[0][4][1][0]==.6
    s.command(None,'undo');assert s.lines[0][4][1][0]==.5
    print('Extension entry pages + edit and undo OK')
    r=handset.Remote(e,'127.0.0.1');s.remote=r
    def send(**obj):
        c=http.client.HTTPSConnection(r.addr,context=ssl._create_unverified_context(),timeout=4)
        c.request('POST','/control',json.dumps(obj),{'Origin':'https://'+r.addr,'X-Solo':'1'})
        resp=c.getresponse();body=resp.read();c.close()
        return resp.status,json.loads(body or '{}')
    try:
        assert send(action='pair',code='invalid')[0]==403
        code,session=send(action='pair',code=r.code);assert code==200
        assert send(action='next',token='x')[0]==403
        assert send(action='next',token=session['token'])[0]==200
        assert send(action='leave',token=session['token'])[0]==200
        assert send(action='next',token=session['token'])[0]==403
        print('HTTPS loopback pairing, wrong code, wrong token, command and revoke OK')
    finally:r.close()
    import mastering,transitions
    items=[]
    for hz in (440,880):
        path=home/f'{hz}.flac'
        subprocess.run(['./ffmpeg.exe','-nostdin','-v','error','-f','lavfi','-i',f'sine=frequency={hz}:duration=8','-ac','2',str(path)],check=True,creationflags=e.flags)
        song=e.tags(path);e.songs[song['id']]=song;items.append(song)
    m=mastering.analyze_song(e,items[0],{'bands':[0]*10})
    assert -40<m['true_peak_db']<-1,m
    t=transitions.render_transition(e,*items,fade=1)
    assert t.get('ok') and Path(t['path']).is_file(),t.get('error')
    print('EBU R128 and crossfade FLAC OK')
    p=home/'exports'/lab.render(home,Path('fixture.flac').resolve(),0,None,None)
    q=home/'test.dff';dff(q)
    for sample in (p,q):
        subprocess.run(['./mpv.exe','--no-config','--idle=no','--force-window=no','--keep-open=no','--vo=null','--ao=null','--no-video','--start=0.1','--length=0.3','--no-terminal','--no-load-scripts','--no-ytdl','--ao-null-untimed=yes','--log-file=testdata/format.log',str(sample)],timeout=16,check=True,creationflags=e.flags)
        print(sample.suffix, 'seek, decode OK',e.tags(sample)['rate'])

