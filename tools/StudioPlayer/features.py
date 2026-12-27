"""Read-only catalog and local listening diary. No account data is sent to the room."""
from collections import Counter
from pathlib import Path
from datetime import datetime, timedelta, timezone, date
from PIL import Image,ImageOps,ImageFilter,ImageEnhance,ImageDraw
import catalog, journal
import subprocess,io,os,urllib.request,re,mutagen,hashlib,math,time,json
from functools import lru_cache
def today():
    return datetime.now(timezone(timedelta(hours=8))).date()
def by_day():
    return str(today())
def _split_genres(raw):
    if not raw:return []
    items=[str(x).strip() for x in raw] if isinstance(raw,(list,tuple,set)) else re.split(r'\s*(?:/|、|;|,|，|；)\s*',str(raw))
    out=[]
    for item in items:
        g=item.strip()
        if g and g not in out:out.append(g)
    return out
def _clean_genre(raw):
    parts=_split_genres(raw)
    return ' / '.join(parts) if parts else ''
def _split_listening(end_dt,duration):
    if duration<=0:return []
    start_dt=end_dt-timedelta(seconds=duration)
    if start_dt.date()==end_dt.date() and start_dt.hour==end_dt.hour:
        return [(end_dt.date().isoformat(),str(end_dt.hour),duration,end_dt)]
    parts=[];cur=start_dt;used=0.
    while cur<end_dt:
        next_hour=cur.replace(minute=0,second=0,microsecond=0)+timedelta(hours=1)
        seg_end=end_dt if next_hour>=end_dt else next_hour
        if seg_end>=end_dt:sec=max(0.,duration-used)
        else:sec=(seg_end-cur).total_seconds();used+=sec
        if sec>0:parts.append((cur.date().isoformat(),str(cur.hour),sec,seg_end))
        cur=seg_end
    return parts
class Diary:
    def __init__(self,file):
        self.file=file
        self.days=json.loads(file.read_text(encoding='utf8')) if file.exists() else {}
        self.last=None
        self.dirty=False
        self.started=False
        self.session=0.
        self.completed=False
        self.meta={}
        self.last_day=None
    def start(self):
        self.last=None
        self.session=0.
        self.started=False
        self.completed=False
        self.meta={}
        self.last_day=None
    def skipped(self,ident):
        day_key=self.last_day or by_day()
        row=self.days.get(day_key,{}).get(ident)
        if not row and day_key!=by_day():
            row=self.days.get(by_day(),{}).get(ident)
        if self.started and not self.completed and row and len(row)>3:
            ex=row[3];ex['skip']=ex.get('skip',0)+1
            self.dirty=True
    def lifetime(self):
        return sum(v[2] for x in self.days.values() for v in x.values())
    def tick(self,song,pos,paused):
        now=time.monotonic()
        prev=self.last
        self.last=(song['id'],pos,now,paused)
        if prev and prev[0]!=song['id']:
            self.session=0.;self.started=False;self.completed=False;self.last_day=None
            return
        if paused or not prev or prev[3]:return
        if pos is None or prev[1] is None or pos<0 or prev[1]<0:return
        dt=max(0.,now-prev[2])
        step=pos-prev[1]
        if step<=0:
            if self.completed and pos<2. and song.get('dur') and prev[1]>=song['dur']*.8:
                self.session=0.;self.started=False;self.completed=False
            return
        if step>=min(2.5,dt+.28):return
        heard=min(step,dt+.012)
        if heard<=0:return
        wall=datetime.now(journal.UTC8)
        segments=_split_listening(wall,heard)
        if not segments:return
        self.session+=heard
        dur=song.get('dur')
        completed_now=bool(dur and self.session>=dur*.9 and not self.completed)
        genre=_clean_genre(song.get('genre'))
        for idx,(day_str,hour_str,sec,seg_end) in enumerate(segments):
            entry=self.days.setdefault(day_str,{}).setdefault(song['id'],[song['name'],song['artist'],0.])
            entry[2]+=sec
            if len(entry)<4:entry.append({'preexisting':entry[2]-sec>.001})
            extra=entry[3]
            extra['last']=int(seg_end.timestamp())
            hours=extra.setdefault('hours',{})
            hours[hour_str]=hours.get(hour_str,0.)+sec
            if not self.started or not extra.get('count'):
                extra['count']=extra.get('count',0)+1
                extra['album']=song.get('album','')
                self.started=True
            elif not extra.get('album') and song.get('album'):
                extra['album']=song.get('album','')
            if genre and not extra.get('genre'):
                extra['genre']=genre
            if completed_now and idx==len(segments)-1:
                extra['complete']=extra.get('complete',0)+1;self.completed=True
            if self.meta:extra.update(self.meta)
            self.last_day=day_str
        self.dirty=True
    def save(self):
        if self.dirty:
            tmp=self.file.with_suffix('.new')
            tmp.write_text(json.dumps(self.days,ensure_ascii=False),encoding='utf8')
            tmp.replace(self.file);self.dirty=False
    def report(self,period,songs=None,likes=()):
        now_date=today()
        songs_map=songs or {}
        base=journal.digest(self.days,period,now_date,songs_map,likes)
        start=journal.period_start(period,now_date,self.days)
        end=now_date
        if period.isdigit():end=min(now_date,date(start.year,12,31))
        elif '-' in period:end=min(now_date,(start.replace(day=28)+timedelta(days=6)).replace(day=1)-timedelta(days=1))
        artist_seconds=Counter()
        genre_counts=Counter()
        genre_seconds=Counter()
        day_plays=Counter()
        day_skips=Counter()
        day_repeats=Counter()
        track_counts=Counter()
        seen_tracks=set()
        local_sec=0.;local_plays=0;local_skips=0;local_finished=0;local_ids=set()
        cloud_sec=0.;cloud_plays=0;cloud_skips=0;cloud_finished=0;cloud_ids=set()
        for day,entries in sorted(self.days.items()):
            if not entries:continue
            d=date.fromisoformat(day)
            secs=sum(float(t[2]) for t in entries.values())
            if d<start or d>end or not secs:continue
            for ident,row in entries.items():
                artist=row[1];seconds=float(row[2])
                extra=row[3] if len(row)>3 and isinstance(row[3],dict) else {}
                info=songs_map.get(ident,{})
                count=max(1,extra.get('count') or 1)
                sk=extra.get('skip',0) or 0
                comp=extra.get('complete',0) or 0
                track_counts[ident]+=count
                day_plays[day]+=count
                day_skips[day]+=sk
                if ident in seen_tracks:
                    day_repeats[day]+=count
                else:
                    seen_tracks.add(ident)
                    day_repeats[day]+=max(0,count-1)
                for a in dict.fromkeys(t.strip() for t in artist.split(' / ') if t.strip()):
                    artist_seconds[a]+=seconds
                for g in _split_genres(info.get('genre') or extra.get('genre')):
                    genre_counts[g]+=count
                    genre_seconds[g]+=seconds
                is_cloud=ident.startswith(('w','r')) and 'path' not in info
                if is_cloud:
                    cloud_sec+=seconds;cloud_plays+=count;cloud_skips+=sk;cloud_finished+=comp;cloud_ids.add(ident)
                else:
                    local_sec+=seconds;local_plays+=count;local_skips+=sk;local_finished+=comp;local_ids.add(ident)
        plays=base['plays']
        repeats=max(0,plays-base['unique'])
        repeat_tracks=sum(1 for c in track_counts.values() if c>1)
        base['scores'][2]=repeats/plays if plays>0 else 0.
        calendar=base['calendar']
        trend=base['trend']
        active_days=base['days']
        avg_seconds=round(base['total']/active_days,2) if active_days>0 else 0.
        peak_day=max(((d,v) for d,v in zip(calendar,trend) if v>0),key=lambda x:x[1],default=None)
        peak_hour=max(((i,v) for i,v in enumerate(base['hours']) if v>0),key=lambda x:x[1],default=None)
        delta_pct=round((base['week']-base['previous'])/base['previous']*100,1) if base['previous']>0 else None
        base.update(
            repeats=repeats,
            repeatTracks=repeat_tracks,
            repeatRate=round(repeats/plays,4) if plays>0 else 0.,
            skipRate=round(base['skips']/plays,4) if plays>0 else 0.,
            completionRate=round(base['finished']/plays,4) if plays>0 else 0.,
            genres=genre_counts.most_common(10),
            genreCount=len(genre_counts),
            genreSeconds=[[k,round(v,2)] for k,v in genre_seconds.most_common(10)],
            artistSeconds=[[k,round(v,2)] for k,v in artist_seconds.most_common(10)],
            sources=dict(
                local=dict(seconds=round(local_sec,2),plays=local_plays,tracks=len(local_ids),skips=local_skips,finished=local_finished),
                cloud=dict(seconds=round(cloud_sec,2),plays=cloud_plays,tracks=len(cloud_ids),skips=cloud_skips,finished=cloud_finished),
            ),
            trends=dict(
                dates=calendar,
                seconds=trend,
                plays=[day_plays.get(d,0) for d in calendar],
                skips=[day_skips.get(d,0) for d in calendar],
                repeats=[day_repeats.get(d,0) for d in calendar],
                week=round(base['week'],2),
                previous=round(base['previous'],2),
                deltaPct=delta_pct,
                activeDays=active_days,
                avgSeconds=avg_seconds,
                peakDay=[peak_day[0],round(peak_day[1],2)] if peak_day else None,
                peakHour=peak_hour[0] if peak_hour is not None else None,
            ),
        )
        return base
def fetch(url):
    url=(url or '').replace('http://','https://')
    if not re.match(r'https://[\w.-]+\.music\.126\.net/',url):return None
    with urllib.request.urlopen(url+'?param=640y640',timeout=6) as r:return r.read(6000000)
def raw_pic(item):
    if 'path' not in item:return fetch(item.get('cover'))
    path=Path(item['path']);audio=mutagen.File(path)
    if hasattr(audio,'pictures') and audio.pictures:return audio.pictures[0].data
    if audio.tags and hasattr(audio.tags,'getall'):
        pics=audio.tags.getall('APIC')
        if pics:return pics[0].data
    for name in ('cover.jpg','folder.jpg','cover.png'):
        p=path.parent/name
        if p.is_file():return p.read_bytes()
def preview(item,folder,large=False):
    key=hashlib.sha256((item['id']+str(item.get('mtime',''))+str(large)).encode()).hexdigest()[:20]
    file=folder/('tile-'+key+'.jpg')
    if not file.exists():
        try:
            raw=raw_pic(item)
            if not raw:return ''
            a=480 if large else 96
            pic=ImageOps.fit(Image.open(io.BytesIO(raw)).convert('RGB'),(a,a))
            temp=file.with_suffix('.'+str(time.time_ns())+'.jpg')
            pic.save(temp,quality=91);temp.replace(file)
        except Exception:return ''
    return str(file)
def waveform(item,folder):
    if 'path' not in item:return []
    cache=folder/(item['id']+str(item['mtime'])+'.wave2')
    if cache.is_file():
        try:
            saved=json.loads(cache.read_text())
            if 'bpm' not in saved:
                saved['bpm']=journal.bpm_from_beats(saved.get('beat',[]))
                cache.write_text(json.dumps(saved))
            return saved
        except (OSError,ValueError):pass
    proc=subprocess.run([str(Path.cwd()/'ffmpeg.exe'),'-nostdin','-loglevel','error','-i',item['path'],'-vn','-t','3600','-af','lowpass=f=155','-ac','1','-ar','500','-f','s16le','-'],capture_output=True,timeout=15,creationflags=subprocess.CREATE_NO_WINDOW,check=True)
    samples=memoryview(proc.stdout).cast('h')
    def rms(chunk):return (sum(x*x for x in chunk)/max(1,len(chunk)))**.5
    def levels(n):
        vals=[rms(samples[i*len(samples)//n:(i+1)*len(samples)//n]) for i in range(n)]
        peak=max(1,max(vals))
        return [round((x/peak)**.68,3) for x in vals]
    out=dict(wave=levels(72),beat=levels(max(1,len(samples)//40)))
    out["bpm"]=journal.bpm_from_beats(out["beat"])
    cache.write_text(json.dumps(out))
    return out
def backdrop(pic,folder):
    dest=folder/(pic.stem+'-silk.jpg')
    if dest.exists():return str(dest)
    cover=Image.open(pic).convert('RGB').resize((80,80))
    palette=cover.quantize(9).convert('RGB').getcolors(16)
    palette=sorted(palette,key=lambda p:p[0],reverse=True)
    colors=[p[1] for p in palette if max(p[1])-min(p[1])>18]
    if len(colors)<3:colors+=[p[1] for p in palette]
    import colorsys
    def hue(rgb):return colorsys.rgb_to_hls(*(x/255 for x in rgb))
    def dist(c):
        a=abs(hue(c)[0]-hue(colors[0])[0])
        return min(a,1-a)
    def tint(c,l,sat):
        h,_,s=hue(c)
        return tuple(round(255*x) for x in colorsys.hls_to_rgb(h,l,min(sat,s*1.8)))
    alt=max(colors,key=lambda c:dist(c)*hue(c)[2])
    mid=min(colors,key=lambda c:abs(dist(c)-dist(alt)*.52))
    bg=Image.new('RGB',(400,250),tint(mid,.845,.72))
    for c,light,points,blur in [
        (colors[0],.81,[(0,0),(400,0),(400,205),(313,145),(207,68),(0,19)],31),
        (alt,.75,[(66,-40),(210,71),(310,153),(430,210),(430,310),(291,281),(246,163)],16),
        (colors[0],.775,[(177,-15),(379,-12),(400,108),(348,175),(253,98)],27)]:
        mask=Image.new('L',bg.size);ImageDraw.Draw(mask).polygon(points,fill=245)
        bg.paste(tint(c,light,.92),(0,0,*bg.size),mask.filter(ImageFilter.GaussianBlur(blur)))
    bg=bg.resize((960,600),Image.Resampling.BICUBIC)
    grain=Image.effect_noise(bg.size,32).convert('RGB')
    Image.blend(bg,grain,.045).save(dest,quality=96)
    return str(dest)
def page(api,convert,library,songs,kind,source):
    item=songs[source];meta=dict(title=item['name'],sub=item.get('artist',''),desc='',id=source,kind=kind)
    if 'path' in item:
        return catalog.local_page(library,songs,kind,source)
    if kind=='song':
        meta['sub']=item.get('artist','')+'  ·  '+item.get('album','')
        meta['desc']='网易云音乐'
        try:lst=[convert(s) for s in api('simi_song',id=source[1:],limit=25)['songs']]
        except Exception:lst=[]
        return meta,lst,item
    if kind=='artist':
        aid=item.get('aid')
        if not aid:raise ValueError()
        result=api('artists',id=aid)
        a=result['artist']
        meta.update(title=a['name'],sub=f"{a.get('musicSize',0)} 首歌曲  ·  {a.get('albumSize',0)} 张专辑",desc=a.get('briefDesc') or '',remote=aid,subscribed=bool(a.get('followed')))
        try:
            meta['albums'],meta['albumMore']=catalog.remote_albums(api,a['name'],aid,0)
        except Exception:meta['albums']=[]
        return meta,[convert(x) for x in result['hotSongs']],dict(id='r'+str(aid),cover=a.get('picUrl') or a.get('img1v1Url'))
    aid=item.get('alid')
    if not aid:raise ValueError()
    result=api('album',id=aid);a=result['album']
    meta.update(title=a['name'],sub=(a.get('artist') or {}).get('name',''),desc=a.get('description') or a.get('company') or '',remote=aid,date=catalog.date_text(a.get('publishTime')))
    try:meta['subscribed']=bool(api('album_detail_dynamic',id=aid).get('isSub'))
    except Exception:pass
    return meta,[convert(x) for x in result['songs']],dict(id='a'+str(aid),cover=a.get('picUrl'))


# The desktop paper uses the same cover, filter and diagonal attenuation as
# .sleeve-tone. This is a translucent texture, separate from the GPU backdrop.
@lru_cache(8)
def paper_mask(width,height,radius):
    w,h=width,height
    sx,sy=math.sin(math.radians(118)),-math.cos(math.radians(118))
    side=math.ceil(3*radius)
    box=Image.new('L',(w+2*side,h+2*side))
    box.paste(255,(side,side,w+side,h+side))
    mask=box.filter(ImageFilter.GaussianBlur(radius)).crop((side,side,side+w,side+h))
    p=mask.load()
    for y in range(h):
        for x in range(w):
            t=(sx*(x+.5)+sy*(y+.5))/(sx*w+sy*h)
            opacity=1 if t<.04 else 1-.267*(t-.04)/.34 if t<.38 else .733-.533*min(1.,(t-.38)/.53)
            p[x,y]=round(p[x,y]*opacity)
    return mask
@lru_cache(45)
def sleeve_tone(path,tint):
    if not path:return ''
    try:
        import base64
        with Image.open(path) as src:
            src.draft('RGB',(160,160))
            data=ImageOps.fit(src.convert('RGB'),(128,74))
        # CSS background-blend-mode: soft-light over a 36% theme wash.
        values=[]
        for k in (16,8,0):
            b=((int(tint or 0x24997a)>>k)&255)/255
            f=math.sqrt(b) if b>.25 else ((16*b-12)*b+4)*b
            for i in range(256):
                t=i/255
                c=b-(1-2*t)*b*(1-b) if t<=.5 else b+(2*t-1)*(f-b)
                values.append(round(255*(.64*t+.36*c)))
        data=data.point(values).filter(ImageFilter.GaussianBlur(7.4))
        m=[]
        for i in range(3):
            m.extend([1.14*((2.1 if i==j else 0)-1.1*gray) for j,gray in enumerate((.213,.715,.072))]+[0])
        data=data.convert('RGB',m)
        data.putalpha(paper_mask(128,74,7.4))
        dst=io.BytesIO()
        data.save(dst,'PNG',compress_level=1)
        return base64.b64encode(dst.getvalue()).decode('ascii')
    except (OSError,TypeError,ValueError):return ''

