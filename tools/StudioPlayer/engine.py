"""Private stdin/stdout broker for MP Solo. Optional guest playback only on explicit join."""

import sys,os,json,time,threading as th,queue,subprocess as sp,re,random,hashlib,io,ctypes as ct,urllib.request as web
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
sys.path.insert(0,str(Path('lib').resolve()))
import mutagen
import features as ft
import catalog,journal,desktop,timing,studio,indexer
import effects as fx,base64
from PIL import Image,ImageFilter,ImageEnhance,ImageOps,ImageDraw
root=Path.cwd()
test='--bench' in sys.argv or '--check' in sys.argv
home=root/('testdata' if test else 'profile')
home.mkdir(exist_ok=True)
(home/'art').mkdir(exist_ok=True)
os.environ.update(TMP=str(home),TEMP=str(home))
flags=sp.CREATE_NO_WINDOW
outlock=th.Lock()
def card_pic(g,key,url):
    try:
        path=url.removeprefix(g.base)
        if re.fullmatch(r'/api/local-tracks/[a-fA-F0-9]{32}/cover',path):raw=g.req(path,timeout=3)
        elif re.fullmatch(r'https://[a-zA-Z0-9.-]+\.music\.126\.net/[^\s]+',url):raw=ft.fetch(url)
        else:return
        if raw and len(raw)<=5000000:
            out=io.BytesIO()
            ImageOps.fit(Image.open(io.BytesIO(raw)).convert("RGB"),(96,96)).save(out,"JPEG")
            if listener.g is g:emit(cardImage=[key,base64.b64encode(out.getvalue()).decode()])
    except Exception:pass
def emit(**data):
    for field in ('requestCard','nextCard'):
        card=data.get(field)
        if card and card.get('cover') and listener.g:
            url=card['cover'];key='notice-'+hashlib.sha256(url.encode()).hexdigest()[:18]
            data[field]=dict(card,id=key,cover='')
            thumbpool.submit(card_pic,listener.g,key,url)
    with outlock:
        print(json.dumps(data,ensure_ascii=False,separators=(',',':')),flush=True)
def note(s):emit(note=s)
def save(file,obj):
    tmp=file.with_suffix('.new')
    tmp.write_text(json.dumps(obj,ensure_ascii=False),encoding='utf8')
    tmp.replace(file)
def read(file,default):
    try:return json.loads(file.read_text(encoding='utf8'))
    except Exception:return default
def protect(data,unseal=False):
    class Blob(ct.Structure):
        _fields_=[('size',ct.c_uint32),('p',ct.c_void_p)]
    mem=ct.create_string_buffer(data)
    src=Blob(len(data),ct.addressof(mem));dest=Blob()
    op=ct.windll.crypt32.CryptUnprotectData if unseal else ct.windll.crypt32.CryptProtectData
    if not op(ct.byref(src),None,None,None,None,1,ct.byref(dest)):raise OSError()
    try:return ct.string_at(dest.p,dest.size)
    finally:ct.windll.kernel32.LocalFree(ct.c_void_p(dest.p))
session_file=home/'session.dat'
try:session=protect(session_file.read_bytes(),True).decode() if not test else ''
except Exception:session=''
client=None;calls={};lock=th.Lock()
def receive(p):
    for line in p.stdout:
        try:
            r=json.loads(line)
            if r['id'] in calls:calls[r['id']].put(r['body'])
        except Exception:continue
def api(op,**args):
    global client
    with lock:
        if not client or client.poll()!=None:
            client=sp.Popen([str(root/'node.exe'),'cloud.cjs'],stdin=sp.PIPE,stdout=sp.PIPE,stderr=sp.DEVNULL,creationflags=flags)
            th.Thread(target=receive,args=(client,),daemon=True).start()
        n=str(time.time_ns());q=calls[n]=queue.Queue()
        client.stdin.write((json.dumps(dict(op=op,args=args,id=n,session=session))+'\n').encode())
        client.stdin.flush()
    try:
        b=q.get(timeout=14)
        if not b.get('code') or b['code'] in (301,401,403):raise ValueError()
        return b
    finally:calls.pop(n,None)
def cloud_item(s):
    a=s.get('al') or s.get('album') or {}
    return dict(id='w'+str(s['id']),date=catalog.date_text(s.get('publishTime') or a.get('publishTime')),artists=[{'id':value.get('id'),'name':value.get('name')} for value in s.get('ar',s.get('artists',[])) if value.get('name')],aid=((s.get('ar') or s.get('artists') or [{}])[0]).get('id'),alid=a.get('id'),name=s['name'],artist=' / '.join(x['name'] for x in s.get('ar',s.get('artists',[]))),album=a.get('name',''),cover=a.get('picUrl') or '',dur=(s.get('dt') or s.get('duration') or 0)/1000)
def tags(path):
    audio=mutagen.File(path,easy=True)
    def field(k):return (audio.get(k) or [''])[0].strip()
    return dict(id='l'+hashlib.sha256(str(path).encode()).hexdigest()[:20],rate=getattr(audio.info,'sample_rate',0),genre=field("genre"),date=catalog.date_text(field('date')),albumartist=field('albumartist'),disc=catalog.ordinal(field('discnumber')),track=catalog.ordinal(field('tracknumber')),name=field('title') or path.stem,artist=' / '.join(audio.get('artist',[])) or '未知歌手',album=field('album'),dur=audio.info.length,path=str(path),fmt=path.suffix[1:].upper(),mtime=path.stat().st_mtime_ns)
def lyrics(text):
    rows={};adj=re.search(r'(?i)\[offset:([+-]?\d+)\]',text)
    for line in text.splitlines():
        words=re.sub(r'\[[^\]]+\]|<\d+:\d+[^>]*>','',line).strip()
        if not words:continue
        for m,s,d in re.findall(r'\[(\d+):(\d+)(?:[.:](\d+))?\]',line):
            t=round(int(m)*60+int(s)+float('0.'+(d or '0'))-(int(adj[1])/1000 if adj else 0),3)
            if words not in rows.setdefault(t,[]):rows[t].append(words)
    for t,v in rows.items():
        if len(v)!=1:continue
        # Separate pasted bilingual lines only at an explicit Latin / Han boundary.
        m=re.fullmatch(r'([A-Za-z0-9 \t:!?.,…‘’“”"()\-\'/]+?)\s+([\u3400-\u9fff].*)',v[0])
        if m and len(re.findall('[A-Za-z]',m[1]))>=4 and len(re.findall(r'[\u3400-\u9fff]',m[2]))>=2:
            rows[t]=[m[1],m[2]]
    return [[t,*rows[t][:2]] for t in sorted(rows)]
def hue(path):
    pic=Path(path)
    cache=pic.with_suffix(".palette-2.json")
    try:
        if cache.exists() and cache.stat().st_mtime_ns>=pic.stat().st_mtime_ns:
            saved=read(cache,{})
            if saved.get("colors"):return saved
        with Image.open(pic) as image:
            image.draft('RGB',(192,192))
            if image.width!=image.height or image.width<192:
                image=ImageOps.fit(image,(192,192))
            raw=image.convert("RGBA").tobytes()
        result=sp.run([str(root/'node.exe'),'palette.cjs'],input=raw,timeout=3,
                      stdout=sp.PIPE,stderr=sp.DEVNULL,creationflags=flags)
        if result.returncode==0:
            palette=json.loads(result.stdout)
            if palette.get("colors"):
                try:save(cache,palette)
                except OSError:pass
                return palette
    except (OSError,ValueError,sp.SubprocessError):pass
    return {}

def decorate(song):
    lyric_status='missing';img=None;text='';roman={};timed='';tr=[];ro=[]
    if 'path' in song:
        p=Path(song['path'])
        try:
            tags=mutagen.File(p)
            if hasattr(tags,'pictures'):
                if tags.pictures:img=tags.pictures[0].data
                text=(tags.get('lyrics') or tags.get('syncedlyrics') or [''])[0]
            elif tags.tags:
                pics=tags.tags.getall('APIC');ls=tags.tags.getall('USLT')
                if pics:img=pics[0].data
                if ls:text=ls[0].text
            if not img:
                for f in ['cover.jpg','folder.jpg','cover.png']:
                    if (p.parent/f).exists():img=(p.parent/f).read_bytes();break
        except Exception:pass
        if not img and song.get('cover') and not permissions.get('offline'):
            try:img=ft.fetch(song['cover'])
            except Exception:pass
        if p.with_suffix('.yrc').is_file():
            try:timed=p.with_suffix('.yrc').read_text(encoding='utf-8-sig')
            except (OSError,UnicodeError):pass
        if p.with_suffix('.lrc').is_file():
            for enc in ['utf-8-sig','gb18030','utf-16']:
                try:
                    l=p.with_suffix('.lrc').read_text(encoding=enc)
                    if lyrics(l) or re.search(r'(?m)^\[\d+,\d+\]',l):text=l;break
                except Exception:pass
    elif song.get('radio'):pass
    elif 'room' in song:
        m=song['room']
        timed=m.get('wordLyrics') or ''
        tr=lyrics(m.get('translatedLyrics') or '')
        ro=lyrics(m.get('romanLyrics') or '')
        text=m.get('lyrics') or ''
        img=song.get('room_image')
        url=str(m.get('coverUrl') or '').replace('http://','https://')
        if re.fullmatch(r'https://[\w.-]+\.music\.126\.net/[^\s]+',url):
            try:
                from room import NoRedirect
                with web.build_opener(NoRedirect).open(url,timeout=4) as reply:img=reply.read(5000000)
            except OSError:pass
    else:
        try:
            url=song['cover'].replace('http://','https://')
            if re.match(r'https://[\w.-]+\.music\.126\.net/',url):img=web.urlopen(url+'?param=720y720',timeout=5).read(5000000)
        except Exception:pass
        try:
            try:l=api('lyric_new',id=song['id'][1:])
            except Exception:l={}
            if not (l.get('lrc') or l.get('yrc')):l=api('lyric',id=song['id'][1:])
            timed=(l.get('yrc') or {}).get('lyric','')
            tr=lyrics((l.get('ytlrc') or l.get('tlyric') or {}).get('lyric',''))
            ro=lyrics((l.get('yromalrc') or l.get('romalrc') or {}).get('lyric',''))
            roman={x[0]:x[1] for x in lyrics((l.get('romalrc') or {}).get('lyric',''))}
            text=(l.get('lrc') or {}).get('lyric','')
            if l.get('nolyric'):lyric_status='instrumental'
        except Exception:lyric_status='failed'
    key=song['id']+'-'+str(song.get('mtime',0))+('-bound' if song.get('path') and song.get('cover') else '')
    pic=home/'art'/(key+'.jpg');wash=home/'art'/(key+'-bg.jpg')
    if not pic.exists() or not wash.exists():
        try:
            cover=ImageOps.fit(Image.open(io.BytesIO(img)).convert('RGB'),(660,660))
        except Exception:
            cover=Image.new('RGB',(660,660),'#383252');draw=ImageDraw.Draw(cover)
            for i in range(300,63,-6):draw.ellipse((330-i,330-i,330+i,330+i),outline='#685984',width=2)
            draw.ellipse((253,253,407,407),fill='#edb78d');draw.ellipse((318,318,342,342),fill='#383252')
        cover.save(pic,quality=92)
        tiny=cover.resize((12,8))
        bg=ImageEnhance.Color(tiny).enhance(2.1).resize((550,340),Image.Resampling.BICUBIC).filter(ImageFilter.GaussianBlur(48))
        bg=Image.blend(bg,Image.new('RGB',bg.size,(249,243,255)),.63)
        bg.save(wash,quality=94)
    wash=ft.backdrop(pic,home/'art')
    avg=Image.open(pic).resize((1,1)).getpixel((0,0))
    hi=max(avg);lo=min(avg)
    accent=[int(39+(x-lo)*70/max(hi-lo,24)) for x in avg]
    lines=lyrics(text)
    for row in lines:
        if row[0] in roman:
            if len(row)==2:row.append('')
            row.append(roman[row[0]])
    try:lines=fx.sync(timed or text,lines,tr,ro)
    except (ValueError,OverflowError):pass
    if 'path' in song:
        binding=desk.db.get("bindings",{}).get(song["id"])
        if binding and re.fullmatch(r'w[0-9]{1,20}',binding) and not test and not permissions.get("offline"):
            sidecar=home/(binding+".yrc.json")
            extra=read(sidecar,[])
            if not extra:
                try:
                    cloud=api('lyric_new',id=binding[1:])
                    extra=timing.merge((cloud.get("yrc") or {}).get("lyric",""),lines,lyrics((cloud.get("ytlrc") or cloud.get("tlyric") or {}).get("lyric","")),lyrics((cloud.get("yromalrc") or cloud.get("romalrc") or {}).get("lyric","")))
                    if extra and any(len(x)>4 and x[4] for x in extra):save(sidecar,extra)
                except Exception:pass
            if extra and any(len(x)>4 and x[4] for x in extra):lines=extra
        extra=[(x['row']+[[]])[:5]+[dict(role=x['role'],agent=x['agent'] or '',end=x['end'])] for x in timing.ttml_tracks(Path(song['path']).with_suffix('.ttml'))]
        if not extra and (side:=Path(song['path']).with_suffix('.qrc')).is_file() and side.stat().st_size<2000000:
            try:extra=timing.qrc(side.read_text(encoding="utf-8-sig"))
            except (UnicodeError,ValueError,OSError):pass
        if extra:
            if not any(v[2] for v in extra):timing.align(extra,[[r[0],r[2]] for r in lines if len(r)>2],2)
            lines=extra
    return dict(lyricStatus='ready' if lines else lyric_status,art=str(pic),sleeve_tone=ft.sleeve_tone(str(pic),prefs.get("tint")),wash=str(wash),lines=lines,ink=int.from_bytes(bytes(accent),'big'))
events=queue.Queue()
pool=ThreadPoolExecutor(5)
def job(kind,fn,*args,**kwargs):
    def go():
        try:events.put((kind,fn(*args,**kwargs)))
        except Exception:events.put(('failure',kind))
    pool.submit(go)
songs={};library=[];cfg={} if test else read(home/'state.json',{})
playq=cfg.get('queue',[]);cursor=cfg.get('cursor',0);volume=cfg.get('volume',80);mode=cfg.get('mode',0)
device=cfg.get('device','auto');exclusive=cfg.get('exclusive',True);offset=cfg.get('offset',0)
history=cfg.get('history',[]);favorites=cfg.get('favorites',[]);liked=set()
diary=ft.Diary(home/'listens.json')
prefs={'vertical':False,'bg':True,'dark':False,'size':100,'translation':True,'original':True,'speed':100,'intensity':100,'blur':100,'animated':True,'words':True,'pulse':False,'wave':False,'tint':0,'quality':'lossless','reduced':False,'keys':[],'media':False,'floating':False,'roman':False,**cfg.get('prefs',{})}
orders=cfg.get('orders',{}) if cfg.get('day')==ft.by_day() else {}
notes=cfg.get('notes',{})
blocked=set(cfg.get('blocked',[]))
saved_records={k:set(cfg.get('records',{}).get(k,[])) for k in ('album','artist')}
play_counts=cfg.get('play_counts',{})
undo=None
detail_id=0
thumbpool=ThreadPoolExecutor(3)
def tile(item,large=False):
    emit(tile=[('large:' if large else '')+item['id'],ft.preview(item,home/'art',large)])
def details(kind,key):
    meta,tracks,picture=ft.page(api,cloud_item,library,songs,kind,key)
    meta['pic']=ft.preview(picture,home/'art',True)
    if kind=='song':
        tracks=[v for v in tracks if v['id'] not in blocked]
        item=songs[key]
        text=lambda s:re.sub(r'[\W_]+','',s.casefold())
        title=text(item['name']);artist=text(item['artist'])
        meta['versions']=[t for t in library if t!=key and title and text(songs[t]['name'])==title and text(songs[t]['artist'])==artist]
        meta['blocked']=key in blocked
        meta['note']=notes.get(key,'')
    elif meta.get('local'):
        meta['subscribed']=key in saved_records[kind] or any(v['id'] in saved_records[kind] for v in tracks)
        meta['collection_keys']=[v['id'] for v in tracks]
    meta['tone']=ft.sleeve_tone(meta['pic'],prefs.get('tint'))
    return meta,tracks
SUPPORTED={'.mp3','.flac','.m4a','.wav','.ogg','.opus','.aac','.aiff','.aif','.ape','.wv','.dsf','.dff'}
def imported(paths):
    accepted={}
    for value in paths:
        try:
            path=Path(value)
            if not path.is_absolute() or path.suffix.lower() not in SUPPORTED or not path.is_file():continue
            entry=tags(path.resolve())
            entry['has_lrc']=path.with_suffix('.lrc').is_file()
            accepted[entry['id']]=entry
        except (ValueError,OSError,mutagen.MutagenError,AttributeError,TypeError):continue
    return list(accepted.values())
scan_lock=th.Lock()
def scan():
    with scan_lock:
        if test and os.environ.get('MP_SOLO_FX_TEST'):return [tags(root/'fixture.flac')]
        old=read(home/'index.json',{})
        items=indexer.scan(list(desk.db.get('roots',['E:/Music'])),list(old.values()),tags)
        for x in items:
            x['has_lrc']=not x.get('missingLyrics')
            x['keywords']=' '.join(str(v) for v in [x.get('pinyin',''),x.get('year',''),'重复' if x.get('duplicate') else '', '缺歌词' if not x['has_lrc'] else '', '离线' if x.get('offline') else '', '最近新增' if time.time()-x.get('firstSeen',0)<604800 else '', '无损' if x['fmt'].lower() in ('flac','alac','ape','wv','wav','aiff') else ''])
        save(home/'index.json',{x['id']:x for x in items})
        for x in items:x.update(desk.db.get('tags',{}).get(x['id'],{}))
        return items
def persist():
    diary.save()
    ids=set(playq+history+favorites)
    save(home/'state.json',dict(quickRoom=cfg.get('quickRoom','http://127.0.0.1:5000'),consents=cfg.get('consents',{}),prefs=prefs,notes=notes,blocked=sorted(blocked),records={k:sorted(v) for k,v in saved_records.items()},play_counts=play_counts,
        picked=[songs[i]['path'] for i in ids.difference(library) if i in songs and songs[i].get('path')],orders=orders,day=cfg.get('orderDay',cfg.get('day')),pos=listener.saved[0] if listener.saved else pos,queue=playq,cursor=cursor,volume=volume,mode=mode,device=device,exclusive=exclusive,offset=offset,history=history,favorites=favorites,cloud=[songs[i] for i in ids if i in songs and i.startswith('w')]))
def sendqueue():
    desk.cancel_preload()
    if playq and cursor<len(playq) and mode!=1:
        n=playq[(cursor+1)%len(playq)]
        if n in songs:thumbpool.submit(tile,songs[n])
    emit(queue=playq,cursor=cursor,mode=mode,history=history,favorites=favorites)
    persist()
def account():
    u=api('user_account')['profile']
    return u['userId'],u['nickname'],u.get('avatarUrl') or ''
def avatar_image(url):
    try:
        with Image.open(io.BytesIO(ft.fetch(url))) as image:
            out=io.BytesIO()
            ImageOps.fit(image.convert('RGB'),(128,128)).save(out,'JPEG',quality=90)
            return base64.b64encode(out.getvalue()).decode()
    except Exception:return ''
def login():
    key=api('login_qr_key')['data']['unikey']
    return key,api('login_qr_create',key=key,qrimg=True)['data']['qrimg'].split(',')[1]
pages={}
def online(page,arg,start):
    if page=='radar':
        if not uid or permissions.get('offline') or not permissions.get('collection'):raise ValueError()
        matches=[p for p in api('user_playlist',uid=uid,limit=1000)['playlist'] if p.get('name','').strip()=='私人雷达']
        if len(matches)!=1:raise ValueError()
        l=api('playlist_track_all',id=matches[0]['id'],limit=100,offset=start)['songs']
    if page in ('fm','cloudfiles','intelligent'):
        if not uid or permissions.get('offline'):raise ValueError()
        if page=='fm':l=api('personal_fm')['data']
        else:
            if not permissions.get('collection'):raise ValueError()
            if page=='cloudfiles':
                l=[x['simpleSong'] for x in api('user_cloud',limit=100,offset=start)['data'] if x.get('simpleSong')]
            else:
                pid=api('user_playlist',uid=uid,limit=1)['playlist'][0]['id']
                seed=current()
                if not seed.startswith('w'):raise ValueError()
                l=[x['songInfo'] for x in api('playmode_intelligence_list',id=seed[1:],pid=pid,count=25)['data'] if x.get('songInfo')]
    if page=='dates':
        values=api('history_recommend_songs')['data']['dates']
        return [dict(id='d'+str(i),name=str(i),artist='历史日推',album='',dur=0) for i in values]
    if page=='past':l=api('history_recommend_songs_detail',date=arg)['data']['songs']
    if page=='week' or page=='alltime':
        b=api('user_record',uid=uid,type=1 if page=='week' else 0)
        l=[x['song'] for x in b.get('weekData' if page=='week' else 'allData',[])]
    if page=='cloudrecent':l=[x['data'] for x in api('record_recent_song',limit=100)['data']['list']]
    if page=='search':l=api('cloudsearch',keywords=arg,limit=50,offset=start)['result'].get('songs',[])
    if page=='daily':l=api('recommend_songs')['data']['dailySongs']
    if page=='lists':
        return [dict(id='p'+str(p['id']),name=p['name'],cover=p.get('coverImgUrl',''),artist=str(p['trackCount'])+' 首',album='',dur=0) for p in api('user_playlist',uid=uid,limit=100,offset=start)['playlist']]
    if page=='playlist':l=api('playlist_track_all',id=arg,limit=100,offset=start)['songs']
    return [cloud_item(s) for s in l]
def stream(song):
    if song.get('radio') and not song.get('path'):
        if permissions.get('offline'):raise ValueError()
        return song['radio'],'网络音频'
    if 'path' in song:
        if Path(song['path']).is_file():return song['path'],song['fmt']
        source=desk.db.get("bindings",{}).get(song["id"])
        if not source:raise ValueError()
        song=dict(id=source)
    elif song.get("id","").startswith('w'):
        bound=next((i for i,v in desk.db.get("bindings",{}).items() if v==song['id'] and i in songs),None)
        if bound and Path(songs[bound]['path']).is_file():return songs[bound]['path'],songs[bound]['fmt']
    level=prefs.get('quality','lossless')
    try:row=api('song_url_v1',id=song['id'][1:],level=level)['data'][0]
    except (ValueError,KeyError,IndexError):row=api('song_url',id=song['id'][1:],br={'lossless':999000,'exhigh':320000,'higher':192000,'standard':128000}.get(level,999000))['data'][0]
    url=row.get('url') or ''
    if not re.match(r'^https?://[\w.-]+\.music\.126\.net/',url) or row.get('freeTrialInfo'):raise ValueError()
    return url.replace('http://','https://'),{'lossless':'无损','exhigh':'极高','higher':'较高','standard':'标准'}.get(row.get('level'),'在线')
mp=None
def ipc(*args):
    if not mp or mp.poll()!=None:raise OSError()
    with open(pipe,'r+b',buffering=0) as f:
        f.write((json.dumps(dict(command=args,request_id=11))+'\n').encode())
        buf=b''
        while True:
            chunk=f.read(16384)
            if not chunk:raise OSError()
            buf+=chunk
            while b'\n' in buf:
                line,buf=buf.split(b'\n',1);r=json.loads(line)
                if r.get('request_id')==11:return r.get('data')
def get(k):return ipc('get_property',k)
def stop():
    if mp and mp.poll()==None:
        mp.terminate();mp.wait()
def spawn():
    global mp,pipe
    stop()
    pipe=r'\\.\pipe\mpsolo'+str(time.time_ns())
    opts=['--no-config','--load-scripts=no','--ytdl=no','--load-unsafe-playlists=no','--idle=yes','--no-video','--no-terminal','--input-media-keys=no','--gapless-audio=no','--audio-fallback-to-null=no','--keep-open=no','--volume='+str(volume),'--input-ipc-server='+pipe]
    if test:opts+=['--ao=null']
    else:opts+=['--ao=wasapi','--audio-exclusive='+('yes' if exclusive else 'no'),'--audio-device='+device]
    if not test and prefs.get('media'):opts+=['--input-media-keys=yes']
    mp=sp.Popen([str(root/'mpv.exe')]+opts,creationflags=flags,stdout=sp.DEVNULL,stderr=sp.DEVNULL)
    for _ in range(60):
        try:
            devices=[x for x in get('audio-device-list') if x['name']=='auto' or x['name'].startswith('wasapi/')]
            emit(devices=devices,device=device,exclusive=exclusive,volume=volume,offset=offset);return
        except OSError:time.sleep(.04)
    raise OSError()


def reader():
    for line in sys.stdin:
        try:events.put(('cmd',json.loads(line)))
        except ValueError:continue
    events.put(('cmd',['quit']))
from listener import Listener
listener=Listener(sys.modules[__name__])
desk=studio.Studio(sys.modules[__name__])
def current():return listener.key or (playq[cursor] if 0<=cursor<len(playq) else '')
serial=request=login_id=uid=0
loaded=False;waiting=0;active=False;start_at=0;paused=False;info='';pos=cfg.get('pos',0);saved=0
def play(index,seek=0,pause=False):
    if listener.saved is not None:return
    if test and seek==0 and '--bench' in sys.argv:seek=30
    global serial,cursor,waiting,loaded,active,pos,start_at,paused
    if not playq:return
    cursor=index%len(playq);serial+=1
    if not mp or mp.poll()!=None:spawn()
    if exclusive and device!='auto' and not any(x.get('name')==device for x in get('audio-device-list') or []):
        ipc('stop');loaded=active=False;waiting=0;paused=True;emit(paused=True,note='原独占设备不可用，已保持暂停');return
    ipc('stop');waiting=0;loaded=active=False
    pos=start_at=seek;paused=pause
    song=songs[current()]
    if not seek and (song.get('radio') or song.get('episode')):pos=start_at=studio.subscriptions.resume(desk,song)
    desk.begin();sendqueue()
    diary.start()
    emit(current=current(),pos=pos,paused=True,loading=True,clip='',wave=[],beat=[],info='正在读取音源',lines=[])
    if (prefs['wave'] or prefs['pulse']) and 'path' in song:job(('wave',serial),ft.waveform,song,home/'art')
    job(('play',serial),stream,song);job(('art',serial),decorate,song)
    if prefs['animated'] and not song.get('radio'):job(('clip',serial),fx.cover,api,song,home/'art')
def advance(n,auto=False):
    global active
    if not playq:return
    if mode==2 and auto:play(cursor)
    elif mode==1 and len(playq)>1:play(cursor+random.randrange(1,len(playq)))
    else:play(cursor+n)
def tick():
    global waiting,active,loaded,pos,paused,saved
    if not (waiting or loaded):return
    if not mp or mp.poll()!=None:
        loaded=False;waiting=0
        if listener.saved is None and playq and time.monotonic()-desk.touched>30:
            desk.touched=time.monotonic()
            try:
                play(cursor,pos,True);note('已重新连接 mpv，确认设备后可继续');return
            except OSError:pass
        emit(paused=True,loading=False,note='mpv 已退出，点击播放重连');return
    desk.boundary()
    val=get('time-pos')
    sampled=time.time()
    if val is None:
        if loaded:
            loaded=False
            if not paused:
                if listener.saved is not None:emit(paused=True,loading=False)
                elif desk.after:
                    desk.after=False;paused=True;pos=0;emit(paused=True,pos=0,stopAfter=False)
                elif pos+2>=songs[current()]['dur']:advance(1,True)
                else:emit(paused=True,loading=False,note='播放中断，点击播放可重试')
        elif waiting and time.monotonic()-waiting>8:
            waiting=0;ipc('stop');emit(paused=True,loading=False,info='音源或输出设备不可用',note='请检查输出设备和歌曲权限')
        return
    if not loaded:
        loaded=active=True;waiting=0
        if listener.saved is None and (desk.fx().get('enabled') or desk.speed!=1.):desk.apply()
        if listener.saved is None:
            if start_at<=0.01 or current() not in play_counts:play_counts[current()]=play_counts.get(current(),0)+1
            history[:]=[current()]+[i for i in history if i!=current()][:199]
        pars=get('audio-out-params') or get('audio-params') or {}
        fmt=str(pars.get('format','—')).upper()
        bps=get('audio-bitrate')
        src=get('audio-params') or {}
        effects=[]
        if src.get('samplerate') and pars.get('samplerate') and src['samplerate']!=pars['samplerate']:effects.append('重采样')
        if src.get('channels') and pars.get('channels') and src['channels']!=pars['channels']:effects.append('声道转换')
        if get('af'):effects.append('滤镜')
        if get('speed') not in (1,None):effects.append('变速')
        emit(outputInfo=dict(sourceHz=src.get('samplerate'),sourceFmt=str(src.get('format') or '').upper(),
                   processing=' · '.join(effects) or '未检测到重采样或滤镜',codec=get('audio-codec-name') or info,hz=pars.get('samplerate') or 0,
                   format=fmt,channels=pars.get('channels') or '—',kbps=round(bps/1000) if isinstance(bps,(int,float)) else 0,
                   device=get('audio-device') or device))
        rate=pars.get('samplerate') or src.get('samplerate') or 0
        actual=songs[current()]
        duration=actual['dur'] if (actual.get('cue') or listener.key) and actual['dur']>0 else get('duration') or actual['dur']
        emit(loading=False,history=history,info=info+(f'   ·   {rate/1000:g} kHz' if rate else ''),duration=duration)
    pos=max(0,val-songs[current()].get('start',0));paused=bool(get('pause'))
    stalled=not paused and bool(get('paused-for-cache') or get('seeking'))
    emit(pos=pos,paused=paused,stalled=stalled,sampleTime=sampled)
    if listener.saved is not None:
        listener.sync();return
    diary.tick(songs[current()],pos,paused or stalled)
    cfg['pos']=pos
    if time.monotonic()-saved>10:persist();saved=time.monotonic()
revision=0;cached=None
def defaults():return dict(charts=False,recent=False,collection=False,basic=False,portrait=True,offline=False)
permissions=defaults()
def preview_bytes(url,size=(112,112)):
    if not url:return ''
    try:
        raw=ft.fetch(url)
        if not raw:return ''
        with Image.open(io.BytesIO(raw)) as image:
            out=io.BytesIO()
            ImageOps.fit(image.convert('RGB'),size).save(out,'JPEG',quality=90)
            return base64.b64encode(out.getvalue()).decode()
    except Exception:return ''
def local_deck(items):
    ordered={}
    for item in items:
        album=item.get('album') or item['id']
        if album in ordered:continue
        path=ft.preview(item,home/'art',not ordered)
        if path:ordered[album]=path
        if len(ordered)>=8:break
    return journal.art_deck(list(ordered.values()))
def profile_data(user,rev,opts):
    valid=lambda:uid==user and revision==rev
    assets={}
    result=fx.portrait(api,user,opts,valid,assets=assets)
    def thumb(url):
        if not valid():return ''
        return preview_bytes(url,(240,240))
    with ThreadPoolExecutor(3) as workers:
        result['covers']=list(workers.map(thumb,result['covers']))
    if valid() and opts.get('basic'):
        result['picture']=preview_bytes(assets.pop('avatar',''),(120,120))
        if valid():result['header']=preview_bytes(assets.pop('background',''),(870,260))
    result['deck']=journal.art_deck([base64.b64decode(v) for v in result['covers'] if v])
    return result,assets
def temp_photo(rev,ident,url):
    if rev!=revision:return
    data=preview_bytes(url)
    events.put((('profile_photo',rev,ident),data))
def save_long_image(path,report,color,who,period,items):
    art={i:ft.preview(x,home/'art') for i,x in items.items()}
    return journal.poster(path,report,color,who,period,art)
def route(k,data):
    global loaded,active,waiting,serial,info,request,login_id,uid,session,liked,device,exclusive,offset,mode,cursor,volume,paused,pos
    global detail_id,undo,cached,revision,permissions,scan_ready
    op=k[0] if type(k)==tuple else k
    if type(k)==tuple and op in ('qr','qrcheck','account','likes') and k[1]!=login_id:return
    if op=='extension':
        if k[1]=='transitions':studio.transitions._runtime(desk)['busy']=False
        if k[3]!=login_id or listener.saved is not None or k[1] not in ('subscriptions','mastering','transitions','lab'):return
        try:
            desk.extension_modules[k[1]].complete(desk,k[2],data)
            desk.save();desk.render()
        except Exception:note('扩展任务未完成，请重试')
        return
    if op=='remote_refresh':
        if desk.key=='handset':desk.render()
        return
    if op=='remote':
        r,action=data
        if r is getattr(desk,'remote',None) and r.live and r.token and listener.saved is None:
            if action in ('pause','prev','next'):route('cmd',[action])
            elif action in ('quieter','louder'):route('cmd',['vol',2 if action=='louder' else -2])
        return
    if op=='analysis':
        if k[1]==current():
            desk.analysis=data;desk.render()
        return
    if op=='feed':
        if k[1]!=login_id or permissions.get('offline') or listener.saved is not None:return
        existing=set(playq)
        songs.update((x['id'],x) for x in data);emit(items=data)
        ids=[x['id'] for x in data if x['id'] not in existing]
        if ids:route('cmd',['batch',ids])
        else:note('没有新增的可播放节目')
        return
    if op=='binding':
        if k[1]!=current() or k[2]!=login_id:return
        if permissions.get('offline') or listener.saved is not None:return
        if data['status']!='matched':
            choices=[x for x in data.get('candidates',[]) if abs(songs[current()]['dur']-x['dur'])<=1.5][:4]
            if choices:
                desk.choices=(current(),login_id,choices);desk.key='candidates';desk.render();note('请选择对应录音')
            else:note('没有时长相符的录音，保留原歌词')
            return
        if abs(songs[current()]['dur']-data['candidate']['dur'])>1.5:return note('时长不一致，保留原歌词')
        desk.db.setdefault('bindings',{})[current()]=data['candidate']['id']
        desk.db.setdefault('suggestions',{})[current()]={x:data['candidate'].get(x,'') for x in ('name','artist','album','date','cover')}
        desk.save();desk.render()
        job(('art',serial),decorate,songs[current()]);note('已绑定同一录音并请求逐字歌词');return
    if op=='rescan':
        songs.update((x['id'],x) for x in data)
        library[:]=[x['id'] for x in data];emit(items=data,library=library);return
    if op=='memberRefresh':return
    if op=='room':
        try:listener.event(k[1],data)
        except (OSError,KeyError,TypeError,ValueError,IndexError,AttributeError,OverflowError):
            listener.detach('房间音源不支持，已返回独听')
        return
    if op=='host_status':
        if k[1]==login_id and uid:emit(hostStatus=data)
        return
    if op=='companion':
        if k[1]!=login_id or not uid or test:return
        if str(data[0])!=str(uid) or not desktop.matches(uid):
            emit(hostTools={},note='账号不匹配，请重新登录');return
        try:
            desktop.launch(uid,k[2])
            emit(note='已请求打开本机组件')
        except (ValueError,OSError):emit(hostTools=desktop.tools(uid),note='未找到对应的本机组件')
        return
    if op=='failure':
        if isinstance(data,tuple) and data[0] in ('binding','feed','rescan','analysis'):note('读取失败，原有曲库未改动');return
        what=data[0] if type(data)==tuple else data
        if what=='memberRefresh':return
        if what=='extension':
            if data[1]=='transitions':studio.transitions._runtime(desk)['busy']=False;desk.render()
            if data[1]=='lab':desk.labstatus='任务失败，已旁路';desk.render()
            note('后台处理未完成，原文件保持不变');return
        if what=='companion':
            if data[1]==login_id:emit(hostTools={},note='账号校验失败，未打开组件')
        elif what=='play' and data[1]==serial:
            emit(paused=True,loading=False,info='当前音源不可播放',note='请检查网络、登录状态和歌曲权限')
        elif what in ('clip','art','play','wave'):return
        elif what=='portrait':
            if data[1]==revision:emit(portraitBusy=False,note='画像暂不可用')
        elif what=='supplement':return
        elif what=='import_report':note('请选择小于 3 MB 的 JSON 歌曲数组')
        elif what=='save_report':note('长图保存失败，请检查保存位置')
        elif what=='album_more':
            if data[1]==detail_id:emit(albumsAdded=[],albumMore=False,note='更多专辑暂不可用')
        elif what=='detail':
            if data[1]==detail_id:emit(detailBusy=False,note='详情暂不可用，可返回重试')
        elif what=='page' and data[1]!=request:return
        elif what=='account':note('账号暂时不可用，请检查网络或重新扫码')
        elif what=='scan':note('本地索引失败，请检查 E 盘')
        elif what=='qrcheck' and data[1]==login_id:emit(qr='',note='扫码超时，请重试')
        else:emit(busy=False,note='请求失败，请检查网络或登录状态')
    elif op=='import_song':
        values=data.get('songs') or []
        if values:
            entry=cloud_item(values[0]);songs[entry['id']]=entry;emit(items=[entry]);route('cmd',['add',entry['id']])
    elif op=='import':
        if not data:
            note('没有找到可播放的音频文件')
        else:
            songs.update((x['id'],x) for x in data)
            emit(items=data)
            route('cmd',['batch',[x['id'] for x in data]])
    elif op=='scan':
        scan_ready=True
        if not test and not library and cfg.get('picked'):
            songs.update((x['id'],x) for x in imported(cfg['picked']))

        library[:]=[x['id'] for x in data]
        songs.update((x['id'],x) for x in data+cfg.get('cloud',[]))
        if test:
            x=tags(root/'fixture.flac');x.update(name='晚风来信',artist='星野电台',album='日落航线')
            songs[x['id']]=x
            pick=[]
            for i in library:
                p=Path(songs[i]['path']).with_suffix('.lrc')
                if songs[i]['fmt']=='FLAC' and songs[i]['dur']>80 and p.is_file():
                    ll=lyrics(p.read_text(encoding='utf8',errors='ignore'))
                    if len(ll)>24 and sum(1 for a in ll if 30<a[0]<43)>3:pick.append(i)
                    if len(pick)>=2:break
            if os.environ.get('MP_SOLO_FX_TEST') and '--bench' in sys.argv:
                from verify_effects import demo
                entry,demo_profile=demo(root)
                songs[entry['id']]=entry;pick=[entry['id']]
                emit(account='演示听众',permissions=dict(charts=True,recent=True,collection=True,portrait=True),portrait=demo_profile)
            playq[:]=pick+[i for i in library if i not in pick][:38] or [x['id']];cursor=0
        playq[:]=[i for i in playq if i in songs]
        cursor=min(max(cursor,0),max(0,len(playq)-1))
        emit(items=list(songs.values()),playedBefore=list(play_counts),library=library,history=history,favorites=favorites)
        sendqueue()
        if test:play(0)
        elif not active and current():
            emit(current=current(),pos=pos,paused=True);desk.begin();job(('art',serial),decorate,songs[current()])
        elif not current() and library:
            emit(current=library[0],paused=True);job(('art',serial),decorate,songs[library[0]])
    elif op=='album_more' and k[1]==detail_id:
        items,more=data
        songs.update((x['id'],x) for x in items)
        emit(albumsAdded=[x['id'] for x in items],albumMore=more,items=items)
    elif op=='supplement' and k[1]==detail_id:
        emit(supplement=data)
    elif op=='clip' and k[1]==serial and prefs['animated']:emit(clip=data)
    elif op=='portrait' and k[1]==revision and k[2]==uid:
        report,assets=data
        cached=(time.monotonic(),report,assets)
        emit(portrait=report,portraitBusy=False)
    elif op=='profile_photo' and k[1]==revision and cached:
        emit(profilePhoto=[k[2],data])
    elif op=='local_deck':
        emit(localDeck=[k[1],data])
    elif op=='import_report':
        emit(temporaryList=[k[1],data])
    elif op=='save_report':
        emit(note='听歌长图已保存到 '+Path(data).name)
    elif op=='art' and k[1]==serial:
        if listener.saved is None and (lang:=journal.language(data['lines'])):diary.meta['lang']=lang
        desk.lines=data['lines'];job(('palette',serial),hue,data['art'])
        emit(**data)
    elif op=='palette' and k[1]==serial:emit(palette=data)
    elif op=='play' and k[1]==serial:
        url,info=data
        ipc('set_property','pause',paused)
        song=songs[current()]
        options={'start':str(start_at+song.get('start',0))}
        if song.get('cue'):options['end']=str(song['start']+song['dur'])
        ipc('loadfile',url,'replace',-1,options)
        waiting=time.monotonic()
    elif op=='wave' and k[1]==serial:
        if data.get('bpm'):diary.meta['bpm']=data['bpm']
        emit(**data)
    elif op=='detail' and k[1]==detail_id:
        meta,tracks=data
        if meta['kind']=='song':
            key=meta['id'];record=[(day,row[key][2]) for day,row in diary.days.items() if key in row]
            meta.update(plays=max(play_counts.get(key,0),len(record)),seconds=sum(t[1] for t in record),last=max((t[0] for t in record),default='今天'))
            if key.startswith('w'):job(('supplement',detail_id),catalog.supplement,api,songs[key])
        albums=meta.pop('albums',[])
        items=tracks+albums
        songs.update((x['id'],x) for x in items)
        meta.update(tracks=[x['id'] for x in tracks],albums=[x['id'] for x in albums])
        emit(detail=meta,items=items,detailBusy=False)
    elif op=='subscribe' and k[1]==detail_id and k[3]==login_id:
        if data.get('code')==200:emit(subscription=k[2],note='已更新收藏状态')
        else:note('未能更新收藏状态')
    elif op=='page' and k[1]==request:
        if k[4] is not None:
            if len(pages)>=32:pages.pop(next(iter(pages)))
            pages[k[4]]=(time.monotonic(),data)
        songs.update((s['id'],s) for s in data)
        emit(items=data,results=[s['id'] for s in data],busy=False,append=k[2]>0,more=len(data)==k[3])
    elif op=='account' and k[1]==login_id:
        uid,name,avatar_url=data;revision+=1;cached=None
        options={} if test else desktop.tools(uid)
        emit(hostTools=options,hostStatus='')
        if options:job(('host_status',login_id),desktop.status,uid)
        if avatar_url:job(('avatar',login_id),avatar_image,avatar_url)
        permissions={**defaults(),**cfg.get('consents',{}).get(str(uid),{})}
        emit(permissions=permissions,portrait={},portraitBusy=False,account=name,qr='',note='网易云已连接');job(('likes',login_id),lambda:api('likelist',uid=uid)['ids'])
    elif op=='avatar' and k[1]==login_id:emit(avatar=data)
    elif op=='likes' and k[1]==login_id:
        liked={'w'+str(i) for i in data};emit(liked=list(liked))
    elif op=='like' and k[1]==login_id:
        if data['code']==200:
            pages.clear()
            if k[3]:liked.add(k[2])
            else:liked.discard(k[2])
            emit(liked=list(liked),note='已更新网易云红心')
        else:note('红心更新失败')
    elif op=='qr' and k[1]==login_id:
        emit(qr=data[1],note='请使用网易云音乐扫码')
        job(('qrcheck',login_id,data[0]),api,'login_qr_check',key=data[0])
    elif op=='qrcheck' and k[1]==login_id:
        if data['code']==803 and data.get('cookie'):
            session=data['cookie'];session_file.write_bytes(protect(session.encode()));emit(qr='')
            job(('account',login_id),account)
        elif data['code'] in (801,802):
            if data['code']==802:note('请在手机确认')
            def poll():
                time.sleep(2);return api('login_qr_check',key=k[2])
            job(k,poll)
        else:emit(qr='',note='二维码已过期，请重新获取')
    elif op=='cmd':
        a,*args=data
        if a=='quit':
            if listener.g:listener.g.close()
            return False
        if a=='host_status':
            if not test and desktop.matches(uid):job(('host_status',login_id),desktop.status,uid)
            return
        if a=='companion':
            if not test and uid and desktop.tools(uid).get(args[0]):
                job(('companion',login_id,args[0]),account)
            return
        if a=='desk':
            try:desk.command(*args)
            except (OSError,ValueError,TypeError,IndexError,KeyError,AttributeError,OverflowError):note('操作未完成，请检查数据、设备或音源')
            return
        if a in ('join','quick') and listener.saved is None:
            if getattr(desk,'remote',None):desk.remote.close();desk.remote=None
            desk.cancel_preload();desk.speed=1.;desk.loop=[];desk.after=False
            if mp and mp.poll()==None:
                ipc('set_property','af','');ipc('set_property','speed',1)
            emit(playSpeed=1,stopAfter=False,trackOffset=0)
        if listener.command(a,args):return
        if listener.saved is not None and a in ('heart','detail','save_artist','save_album') and listener.key and listener.key in args:
            note('当前房间音源没有可用的网易云详情');return
        if a=='permit' and args[0] in ('offline','collection'):
            pages.clear();request+=1;emit(results=[],busy=False)
        if a=='permit' and (uid or args[0] in ('portrait','offline')) and args[0] in permissions:
            permissions[args[0]]=bool(args[1])
            cfg.setdefault('consents',{})[str(uid)]=permissions.copy()
            revision+=1;cached=None;persist()
            emit(permissions=permissions,portrait={},portraitBusy=False)
        if a=='revoke' and uid:
            permissions={k:False for k in defaults()}
            cfg.setdefault('consents',{})[str(uid)]=permissions.copy()
            revision+=1;cached=None;persist()
            emit(permissions=permissions,portrait={},portraitBusy=False,note='已撤销报告授权，清空临时数据')
        if a=='profile_photos' and cached and uid:
            for key in args[0][:14]:
                item=cached[2].get(key)
                if item and item.get('cover'):thumbpool.submit(temp_photo,revision,key,item['cover'])
        if a=='profile_use' and cached and uid:
            item=cached[2].get(args[0])
            if item:
                key=item['id']
                songs[key]=item;emit(items=[item])
                if args[1]=='add' and key.startswith('w'):route('cmd',['add',key])
                else:emit(viewProfileItem=key)
        if a=='import_song' and str(args[0]).isdigit() and len(str(args[0]))<=16:
            job('import_song',api,'song_detail',ids=str(args[0]))
        if a=='portrait' and uid and not permissions.get('offline') and any(v for k,v in permissions.items() if k not in ('portrait','offline')):
            if not args[0] and cached and time.monotonic()-cached[0]<600:emit(portrait=cached[1],portraitBusy=False)
            else:
                revision+=1;emit(portraitBusy=True)
                job(('portrait',revision,uid),profile_data,uid,revision,permissions.copy())
        if a=='volume_set':
            volume=int(max(0,min(100,args[0])));ipc('set_property','volume',volume);emit(volume=volume);persist()
        if a=='offset_set':
            offset=round(max(-5,min(5,args[0])),2);emit(offset=offset);persist()
        if a=='reset_display':
            if args[0]=='look':
                prefs.update(intensity=100,speed=100,blur=100,animated=True,pulse=False,reduced=False)
                if current():job(('clip',serial),fx.cover,api,songs[current()],home/'art')
            elif args[0]=='lyrics':
                prefs.update(size=100,original=True,translation=True,roman=False,words=True)
                offset=0.;emit(offset=offset)
            emit(prefs=prefs);persist()
        if a=='prefs':
            if args[0] in prefs:
                if args[0]=='floating':prefs['caption']=False
                prefs[args[0]]=args[1];emit(prefs=prefs);persist()
                if args[0]=='media' and not test:
                    was=loaded or waiting
                    spawn()
                    if listener.key:listener.load()
                    elif was:play(cursor,pos,paused)
                if args[0]=='animated':
                    if args[1] and current():job(('clip',serial),fx.cover,api,songs[current()],home/'art')
                    else:emit(clip='')
                if args[0] in ('wave','pulse') and args[1] and current() and 'path' in songs[current()]:job(('wave',serial),ft.waveform,songs[current()],home/'art')
        if a=='report':
            emit(report=diary.report(args[0],songs,set(favorites)|liked),lifetime=diary.lifetime())
        if a=='local_deck':
            items=[songs[t] for t in args[0][:18] if t in songs]
            job(('local_deck',args[1]),local_deck,items)
        if a=='day_tracks':emit(dayTracks=journal.for_date(diary.days,args[0]),selectedDay=args[0])
        if a=='import_report':job(('import_report',args[1]),journal.import_list,args[0])
        if a=='save_report':
            report=diary.report(args[0],songs,set(favorites)|liked)
            art={v[3]:songs[v[3]] for v in report['top'][:5] if v[3] in songs}
            job('save_report',save_long_image,args[1],report,args[2],args[3],args[4],art)
        if a=='tiles' or a=='sleeves':
            for i in args[0][:16]:
                if i in songs:thumbpool.submit(tile,songs[i],a=='sleeves')
        if a=='detail' and args[1] in songs:
            detail_id+=1
            job(('detail',detail_id),details,args[0],args[1])
        if a=='cancel_detail':detail_id+=1
        if a=='album_more':job(('album_more',detail_id),catalog.remote_albums,api,args[1],args[0],args[2])
        if a=='note_track' and args[0] in songs:
            if args[1]:notes[args[0]]=str(args[1])[:600]
            else:notes.pop(args[0],None)
            persist();note('已保存个人笔记')
        if a=='block_song' and args[0] in songs:
            if args[1]:blocked.add(args[0])
            else:blocked.discard(args[0])
            persist();note('不再出现在相似歌曲中' if args[1] else '已恢复推荐')
        if a in ('save_album','save_artist') and args[0] in songs:
            kind=a[5:];key,on=args[:2];group=saved_records[kind]
            if on:group.add(key)
            else:
                group.difference_update(args[2] if len(args)>2 and isinstance(args[2],list) else [])
                group.discard(key)
            persist();emit(subscription=on,records={k:sorted(v) for k,v in saved_records.items()},note='已保存到本机' if on else '已从本机收藏移除')
        if a=='batch_shuffle':
            ids=list(args[0]);random.shuffle(ids);route('cmd',['batch',ids])
        if a=='subscribe':
            if not uid:note('请先扫码登录网易云')
            elif args[0] in ('artist','album'):job(('subscribe',detail_id,args[2],login_id),api,args[0]+'_sub',id=args[1],t=1 if args[2] else 0)
        if a=='reorder' and 0<=args[0]<len(playq) and 0<=args[1]<len(playq):
            src,dest=args
            playq.insert(dest,playq.pop(src))
            if cursor==src:cursor=dest
            elif src<cursor<=dest:cursor-=1
            elif dest<=cursor<src:cursor+=1
            sendqueue()
        if a=='undo' and undo:
            n,i=undo;undo=None;n=min(len(playq),n)
            if n<=cursor and playq:cursor+=1
            playq.insert(n,i);sendqueue();emit(canUndo=False)
        if a=='shuffle':
            ids=[i for i in args[0] if i in songs and i[0] in 'wl']
            if ids:random.shuffle(ids);playq[:]=ids;play(0)
        if a=='batch':
            ids=[i for i in args[0] if i in songs and i[0] in 'wl']
            if ids:
                empty=not playq
                playq.extend(ids)
                if empty:play(0)
                else:sendqueue()
                desk.notice(ids)
        if a in ('batch','add','list','shuffle'):
            if cfg.get('orderDay')!=ft.by_day():
                if cfg.get('orderDay',cfg.get('day'))!=ft.by_day():orders.clear()
                cfg['orderDay']=ft.by_day()
            items=[args[0]] if a=='add' else ([args[0][args[1]]] if a=='list' and args[0] else args[0])
            for i in items:
                if i in songs:orders[i]=1
            emit(orders=list(orders))
        if a=='import':job('import',imported,args[0])
        if a=='uncache':
            for key in list(pages):
                if key[2:4]==tuple(args[:2]):del pages[key]
        if a=='insert_next' and args[0] in songs:
            if not playq:route('cmd',['add',args[0]])
            else:
                playq.insert(cursor+1,args[0]);orders[args[0]]=1
                sendqueue();emit(orders=list(orders));desk.notice([args[0]])
        if a=='clear_next':
            if playq:del playq[cursor+1:]
            undo=None;sendqueue();emit(canUndo=False)
        if a=='scan':job('rescan',scan);note('正在重扫曲库')
        if a=='list':
            ids=[i for i in args[0] if i in songs and i[0] in 'wl']
            if ids:
                playq[:]=ids;play(int(args[1]))
        if a=='add' and args[0] in songs:
            first=not playq
            playq.append(args[0]);sendqueue()
            if first:play(0)
            desk.notice([args[0]])
        if a=='index':play(int(args[0]))
        if a=='remove' and 0<=args[0]<len(playq):
            n=args[0];undo=(n,playq.pop(n));emit(canUndo=True)
            if n==cursor:
                if playq:play(cursor)
                else:
                    serial+=1;loaded=active=False;waiting=0;ipc('stop');pos=0;emit(current='',pos=0,paused=True,clip='',lines=[],loading=False)
            elif n<cursor:cursor-=1
            sendqueue()
        if a=='clear':
            serial+=1;loaded=active=False;waiting=0;pos=0;cursor=0;ipc('stop');playq.clear();sendqueue();emit(current='',pos=0,paused=True,loading=False,clip='',lines=[])
        if a=='next':diary.skipped(current());advance(1)
        if a=='prev':advance(-1)
        if a=='pause':
            if waiting and not loaded:
                note('正在加载音源，请稍候')
            elif loaded:ipc('cycle','pause')
            elif playq:play(cursor,pos)
            elif library:playq[:]=library;play(0)
        if a=='seek' and loaded:ipc('seek',max(0,args[0])+songs[current()].get('start',0),'absolute+exact')
        if a=='mode':mode=(mode+1)%3;sendqueue()
        if a=='vol':
            volume=min(100,max(0,volume+args[0]));ipc('set_property','volume',volume);emit(volume=volume);persist()
        if a=='offset':offset=round(max(-5,min(5,offset+args[0])),2);emit(offset=offset);persist()
        if a=='output':
            if args[0]!='auto' and not args[0].startswith('wasapi/'):return
            device=args[0];exclusive=args[1];was=loaded or waiting
            spawn();persist()
            if was:play(cursor,pos,paused)
        if a=='devices' and (not mp or mp.poll()!=None):spawn()
        if a=='devices':emit(devices=[x for x in get('audio-device-list') if x['name']=='auto' or x['name'].startswith('wasapi/')])
        if a=='cancel_page':request+=1;emit(busy=False)
        if a=='page':
            request+=1;page,arg,start=args;emit(busy=True)
            key=(uid,ft.by_day(),page,arg,start) if uid and page not in ('search','fm','intelligent') else None
            count={'search':50,'lists':100,'playlist':100}.get(page,-1)
            token=('page',request,start,count,key)
            if key in pages and time.monotonic()-pages[key][0]<600:
                stamp,results=pages[key]
                songs.update((x['id'],x) for x in results)
                emit(items=results,results=[x['id'] for x in results],busy=False,append=start>0,more=len(results)==count)
            else:job(token,online,page,arg,start)
        if a=='login':
            login_id+=1;emit(qr='',note='正在获取二维码');job(('qr',login_id),login)
        if a=='cancel' and not uid:login_id+=1;emit(qr='')
        if a=='logout':
            request+=1;detail_id+=1;emit(results=[],detail={},busy=False,portrait={})
            login_id+=1;request+=1;uid=0;session='';pages.clear();liked.clear();session_file.unlink(missing_ok=True)
            revision+=1;cached=None;permissions=defaults()
            emit(permissions=permissions,portrait={},portraitBusy=False,account='',hostTools={},hostStatus='',avatar='',liked=[],qr='',results=[],busy=False,note='已退出独立版网易云')
        if a=='heart':
            i=args[0]
            if i.startswith('w'):
                if uid:job(('like',login_id,i,i not in liked),api,'like',id=i[1:],like=i not in liked)
                else:note('请先登录网易云')
            elif i in songs:
                if i in favorites:favorites.remove(i)
                else:favorites.insert(0,i)
                sendqueue()
    return True
def main():
    global serial,cached
    permissions.update(cfg.get('consents',{}).get('0',{}))
    emit(prefs=prefs,permissions=permissions,orders=list(orders),records={k:sorted(v) for k,v in saved_records.items()},day=ft.by_day(),report=diary.report('month'),lifetime=diary.report('all')['total'])
    emit(quickRoom=cfg.get('quickRoom','http://127.0.0.1:5000'))
    spawn();job('scan',scan)
    if session:job(('account',login_id),account)
    th.Thread(target=reader,daemon=True).start()
    last=heartbeat=0
    while True:
        try:
            try:
                k,v=events.get(timeout=.06)
                if route(k,v)==False:break
            except queue.Empty:pass
            if time.monotonic()-last>(.045 if listener.key else .10):
                if cached and time.monotonic()-cached[0]>=600:
                    cached=None;emit(portrait={},portraitBusy=False)
                if cfg.get('orderDay',cfg.get('day'))!=ft.by_day():
                    cfg['orderDay']=ft.by_day();orders.clear();pages.clear()
                    emit(day=ft.by_day(),orders=[])
                tick();desk.tick();last=time.monotonic()
                if last-heartbeat>=3:
                    heartbeat=last
                    power=(ct.c_ubyte*12)()
                    battery=bool(ct.windll.kernel32.GetSystemPowerStatus(power) and power[0]==0)
                    emit(protocol=2,onBattery=battery,heartbeat=time.time())
        except (OSError,KeyError,ValueError,TypeError,IndexError):note('操作未完成，请重试或检查设备')
    if songs:persist()
if __name__=='__main__':
    try:main()
    finally:
        if getattr(desk,'remote',None):desk.remote.close()
        if desk.tray:desk.tray.close()
        stop()
        if client and client.poll()==None:client.terminate()
        thumbpool.shutdown(wait=False,cancel_futures=True)
        pool.shutdown(wait=False,cancel_futures=True)
        os._exit(0)







