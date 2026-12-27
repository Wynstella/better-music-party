"""Aggregation for MP Solo's local listening journal.

Daily totals from earlier builds remain usable. Missing counts, hours or
language fields are not reverse-engineered from a track length or wall clock.
"""
from collections import Counter
from datetime import datetime, timedelta, timezone, date
from pathlib import Path
import json, math, re
from statistics import mean

UTC8=timezone(timedelta(hours=8))
def period_start(key, today, days):
    if key=='week':return today-timedelta(days=6)
    if key=='month':return today.replace(day=1)
    if key=='year':return today.replace(month=1,day=1)
    if key=='all':
        valid=[k for k in days if re.fullmatch(r'20\d\d-\d\d-\d\d',k)]
        if valid:return min(today,date.fromisoformat(min(valid)))
        return today
    try:
        if re.fullmatch(r'20\d{2}-\d\d',key):return date.fromisoformat(key+'-01')
        if re.fullmatch(r'20\d{2}',key):return date.fromisoformat(key+'-01-01')
    except ValueError:pass
    raise ValueError("Unknown report period")

def digest(days,key,now,songs=None,likes=()):
    songs=songs or {}
    start=period_start(key,now,days)
    end=now
    if key.isdigit():end=min(now,date(start.year,12,31))
    elif '-' in key:end=min(now,(start.replace(day=28)+timedelta(days=6)).replace(day=1)-timedelta(days=1))
    total=0.;tracks={};hours=[0.]*24
    artists=Counter();albums=Counter();lang=Counter();history=set()
    heat={};moods=[];chain=streak=finished=skips=plays=favs=old_count=0
    last=None;recent=[];first=None
    week=previous=0.
    for day,entries in sorted(days.items()):
        if not entries:continue
        if not first:first=day
        d=date.fromisoformat(day)
        if d<start:history.update(entries)
        secs=sum(float(t[2]) for t in entries.values())
        gap=(now-d).days
        if 0<=gap<7:week+=secs
        if 7<=gap<14:previous+=secs
        if d<start or d>end or not secs:continue
        heat[day]=secs
        chain=chain+1 if last and d==last+timedelta(days=1) else 1
        last=d;streak=max(streak,chain)
        for ident,row in entries.items():
            name,artist,seconds=row[:3];extra=row[3] if len(row)>3 and isinstance(row[3],dict) else {}
            info=songs.get(ident,{})
            record=tracks.setdefault(ident,[name,artist,0.,ident,0])
            record[2]+=seconds;total+=seconds
            count=max(1,extra.get('count') or 1)
            if 'count' not in extra or extra.get('preexisting'):old_count+=1
            record[4]+=count;plays+=count
            for a in dict.fromkeys(t.strip() for t in artist.split(' / ') if t.strip()):artists[a]+=count
            if album:=info.get('album') or extra.get('album'):albums[album]+=count
            if l:=extra.get('lang'):lang[l]+=count
            if bpm:=extra.get('bpm'):moods.append(bpm)
            if ident in likes:favs+=count
            for k,v in extra.get('hours',{}).items():hours[int(k)%24]+=v
            finished+=extra.get('complete',0);skips+=extra.get('skip',0)
            recent.append([name,artist,seconds,ident,count,day,extra.get('last',0)])
    trend=[str(start+timedelta(days=i)) for i in range(max(1,(end-start).days+1))]
    top=sorted(tracks.values(),key=lambda x:(-x[4],-x[2],x[0]))
    explore=len(set(tracks)-history)
    head=artists.most_common(1)
    scores=[explore/max(1,plays),finished/max(1,plays),0.,
            head[0][1]/max(1,plays) if head else 0.,favs/max(1,plays),sum(hours[:5])/max(total,1.)]
    # The legacy heat vector is kept for reading old diagnostics.
    dates=[str(now-timedelta(days=n)) for n in reversed(range(112))]
    legacy=[sum(v[2] for v in days.get(k,{}).values()) for k in dates]
    return dict(period=key,total=total,unique=len(tracks),days=len(heat),
                top=top[:100],artistCount=len(artists),artists=artists.most_common(10),albums=albums.most_common(10),
                songs=[a[:3] for a in top[:5]],languages=lang.most_common(10),
                first=first,heat=legacy,dates=dates,streak=streak,hours=hours,week=week,previous=previous,
                trend=[heat.get(k,0) for k in trend],calendar=trend,plays=plays,finished=finished,skips=skips,
                scores=scores,explore=explore,old=old_count,ids=list(tracks),bpm=round(mean(moods)) if moods else 0,
                samples=len(moods),recent=sorted(recent,key=lambda a:(a[5],a[6]),reverse=True)[:8])

def for_date(days,key):
    rows=[]
    for ident,row in days.get(key,{}).items():
        ext=row[3] if len(row)>3 and isinstance(row[3],dict) else {}
        rows.append([*row[:3],ident,ext.get('count',1),ext.get('last',0)])
    return sorted(rows,key=lambda v:v[-1],reverse=True)

def language(lines):
    lyrics=' '.join(v[1] for v in lines if len(v)>1)[0:1600]
    if not lyrics:return ''
    kana=len(re.findall('[ぁ-ヿ]',lyrics))
    if kana>4:return '日语'
    if len(re.findall('[가-힣]',lyrics))>5:return '韩语'
    if len(re.findall('[一-龥]',lyrics))>4:return '中文'
    if len(re.findall('[А-Яа-я]',lyrics))>6:return '俄语'
    if len(re.findall('[A-Za-z]',lyrics))>22:return '英语'
    return '其他'

def bpm_from_beats(samples):
    # 80 ms RMS low-frequency envelope. Retain a tempo only for sufficiently
    # periodic material, and keep the half/double-time ambiguity explicit.
    if len(samples)<195:return 0
    flux=[max(0,v-samples[k]) for k,v in enumerate(samples[1:1601])]
    m=mean(flux)
    if m<.003:return 0
    events=[i for i in range(1,len(flux)-1) if flux[i]>max(1.8*m,flux[i-1],flux[i+1])]
    if len(events)<18:return 0
    def match(rate):
        angle=2*math.pi*rate/750.
        x=sum(math.cos(i*angle) for i in events);y=sum(math.sin(i*angle) for i in events)
        return math.hypot(x,y)/len(events)
    power,rate=max((match(n*.25),n*.25) for n in range(272,801))
    return round(rate) if power>max(.17,2.35/(len(events)**.5)) else 0

def import_list(path):
    file=Path(path)
    if not file.is_file() or file.suffix.lower()!='.json' or file.stat().st_size>3000000:raise ValueError()
    data=json.loads(file.read_text(encoding='utf-8-sig'))
    if not isinstance(data,list):raise ValueError()
    values=[]
    for entry in data[:2000]:
        if not isinstance(entry,dict):continue
        title=entry.get('title') or entry.get('name')
        if not isinstance(title,str) or not title.strip():continue
        artists=entry.get('artists') or entry.get('artist') or []
        if isinstance(artists,str):artists=[artists]
        if not isinstance(artists,list):artists=[]
        names=[x if isinstance(x,str) else x.get('name','') if isinstance(x,dict) else '' for x in artists[:10]]
        album=entry.get('album') or ''
        if isinstance(album,dict):album=album.get('name','')
        identifier=str(entry.get('id',''))
        values.append([title.strip()[:160],' / '.join(v for v in names if isinstance(v,str) and v)[:320],
                       'w'+identifier if re.fullmatch(r'[1-9][0-9]{0,15}',identifier) else '', '',False,str(album)[:160]])
    if not values:raise ValueError()
    return values


def duration(seconds):
    seconds=int(seconds)
    if seconds<60:return f"{seconds} 秒"
    return (f"{seconds//3600} 小时 " if seconds>=3600 else "") + f"{seconds//60%60} 分"

def poster(path,report,accent,name,period,art=None):
    """Render the same 1080-by-1920 listening card as the web client."""
    from PIL import Image,ImageDraw,ImageFont,ImageOps
    target=Path(path)
    if target.suffix.lower()!='.png':target=target.with_suffix('.png')
    if not target.is_absolute() or not target.parent.is_dir():raise ValueError()
    rgb=tuple((int(accent)>>k)&255 for k in (16,8,0))
    page=Image.new('RGB',(1080,1920))
    canvas=ImageDraw.Draw(page)
    for y in range(1920):
        t=min(1,y/1760)
        color=tuple(round((a*(1-t)+b*t)*2/3+d/3) for a,b,d in zip(rgb,(20,35,55),(6,18,33)))
        canvas.line((0,y,1080,y),fill=color)
    fonts={}
    def font(size):
        if size not in fonts:
            f=ImageFont.truetype('NotoSansSC-VF.ttf',size)
            try:f.set_variation_by_axes([610])
            except (ValueError,AttributeError,OSError):pass
            fonts[size]=f
        return fonts[size]
    def line(text,y,size=34,x=75):
        ft=font(size)
        while ft.getlength(text)>1000-x and size>17:
            size-=1;ft=font(size)
        if ft.getlength(text)>1000-x:
            while ft.getlength(text+'…')>1000-x:text=text[:-1]
            text+='…'
        canvas.text((x,y),text,font=ft,anchor='ls',fill='white')
    line('MP    /    BETTER MUSIC PARTY',120,28)
    line(name+' 的听歌报告',260,62)
    line(period+'    ·    '+str(datetime.now(UTC8).date()),330)
    line(duration(report['total']),515,92)
    line(f"明细 {duration(report['total'])}   /   {report['unique']} 首歌    /    {report['days']} 天    /    {report.get('artistCount',len(report['artists']))} 位歌手",600)
    for i,sec in enumerate(report['hours']):
        h=round(150*sec/max(1,*report['hours']))
        canvas.rectangle((76+39*i,840-h,102+39*i,843),fill='#cad0d9')
    line('00:00',889,25);line('12:00',889,25,503);line('24:00',889,25,931)
    line('反复听的歌',1020,48)
    for i,t in enumerate(report['top'][:5]):
        y=1080+135*i
        line('0'+str(i+1),y+65,30)
        line(t[0],y+44,36,264)
        suffix=f'   ·   {t[4]} 次' if not report['old'] else ''
        line(t[1]+suffix+'   ·   '+duration(t[2]),y+87,28,264)
        cover=(art or {}).get(t[3])
        if cover:
            try:
                with Image.open(cover) as img:
                    img=ImageOps.fit(img.convert('RGB'),(100,100))
                    mask=Image.new('L',img.size);ImageDraw.Draw(mask).rounded_rectangle((0,0,100,100),14,fill=255)
                    page.paste(img,(136,y+1),mask)
            except (ValueError,OSError):pass
    line('音趴   ·   每一首，都有回忆。',1840,28)
    # Never overwrite a pre-existing file, even if a path gains .png here.
    dest=target
    for i in range(1,1001):
        try:
            with dest.open('xb') as out:page.save(out,'PNG')
            return str(dest)
        except FileExistsError:dest=target.with_name(f'{target.stem} ({i}){target.suffix}')
    raise FileExistsError()


def art_deck(covers):
    """Bounded, anonymous in-memory thumbnails for the report header and spectrum."""
    if not covers:return {}
    import base64,io
    from PIL import Image,ImageOps,ImageDraw,ImageFilter
    def encoded(image,fmt):
        dest=io.BytesIO();image.save(dest,fmt,quality=90)
        return base64.b64encode(dest.getvalue()).decode()
    pics=[]
    for cover in covers[:8]:
        if not cover:continue
        try:
            with Image.open(io.BytesIO(cover) if isinstance(cover,bytes) else cover) as f:
                f.draft('RGB',(450,450) if not pics else (86,86))
                pics.append(f.convert('RGB'))
        except (OSError,ValueError):continue
    if not pics:return {}
    main=pics[0]
    ink=int.from_bytes(bytes(round(29+c*.54) for c in main.resize((1,1)).getpixel((0,0))),'big')
    card=ImageOps.fit(main,(288,288))
    mask=Image.new('L',card.size,0)
    ImageDraw.Draw(mask).rounded_rectangle((0,0,287,287),26,fill=255)
    card.putalpha(mask)
    card=card.rotate(-6,Image.Resampling.BICUBIC,expand=True)
    shadow=Image.new('RGBA',(416,436),(7,21,37,0))
    alpha=Image.new('L',shadow.size)
    alpha.paste(card.getchannel('A'),((416-card.width)//2,244-card.height//2))
    shadow.putalpha(alpha.filter(ImageFilter.GaussianBlur(29)).point(lambda a:int(a*.33)))
    shadow.alpha_composite(card,((416-card.width)//2,208-card.height//2))
    stripe=Image.new('RGB',(424,104))
    for i,v in enumerate(pics):
        l=round(424*i/len(pics));r=round(424*(i+1)/len(pics))
        stripe.paste(ImageOps.fit(v,(r-l,104)),(l,0))
    return dict(wide=encoded(ImageOps.fit(main,(970,197)),'JPEG'),art=encoded(ImageOps.fit(main,(594,594)),'JPEG'),rotated=encoded(shadow,'PNG'),
                stripe=encoded(stripe.filter(ImageFilter.GaussianBlur(19)),'JPEG'),tint=ink)

