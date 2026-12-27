"""Player-only media features. No account secrets or streaming addresses cached."""
import json, re, os, subprocess, time, urllib.request
from collections import Counter
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit

def sync(text, rows, translated=(), roman=()):
    from timing import merge
    return merge(text,rows,translated,roman)

def cover(api,song,folder):
    local='path' in song
    if local:
        side=Path(song['path']).with_suffix('.cover.mp4')
        if not side.is_file():return ''
        stamp=str(side.stat().st_mtime_ns)
    else:stamp='cloud'
    name=folder/(song['id']+'-'+stamp+'-clip.webp')
    if name.exists():return str(name)
    if local:
        with side.open('rb') as f:data=f.read(24_000_001)
    else:
        url=(api('song_dynamic_cover',id=song['id'][1:]).get('data') or {}).get('videoPlayUrl','')
        if not url:return ''
        parts=urlsplit(url)
        if parts.scheme not in ('http','https') or parts.netloc!='dcover.music.126.net':return ''
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self,*args):return None
        with urllib.request.build_opener(NoRedirect).open(parts._replace(scheme='https').geturl(),timeout=6) as r:
            data=r.read(24_000_001)
    if len(data)>24_000_000:return ''
    tmp=name.with_suffix('.'+str(time.time_ns())+'.webp')
    try:
        # File input permits seeking MP4s with a trailing moov atom.
        src=tmp.with_suffix('.mp4')
        src.write_bytes(data)
        subprocess.run([str(Path.cwd()/'ffmpeg.exe'),'-nostdin','-loglevel','error','-protocol_whitelist','file','-f','mov','-i',str(src),'-t','10','-an','-sn','-vf','fps=15,scale=320:320:force_original_aspect_ratio=increase,crop=320:320','-c:v','libwebp_anim','-quality','80','-compression_level','2','-loop','0',str(tmp)],timeout=24,creationflags=subprocess.CREATE_NO_WINDOW,check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        if tmp.stat().st_size>0:tmp.replace(name)
        for old in sorted(folder.glob('*-clip.webp'),key=lambda x:x.stat().st_mtime,reverse=True)[30:]:
            try:old.unlink()
            except OSError:pass
        return str(name)
    finally:
        src.unlink(missing_ok=True);tmp.unlink(missing_ok=True)


def portrait(api,uid,opts,valid,*,assets=None):
    """Read only selected categories. Retain no server responses or addresses
    in the data sent to the renderer. The temporary asset map is broker-only."""
    groups={}; errors=[]; profile={}; heart_count=0
    if assets is None: assets={}
    def request(op,**kw):
        if not valid() or opts.get('offline'):raise ValueError()
        return api(op,**kw)
    def read(label,fn):
        try: groups[label]=fn()
        except Exception:
            if valid(): errors.append(label)
    if not opts.get('offline') and opts.get('basic'):
        try:
            data=request('user_detail',uid=uid)
            user=data.get('profile') or {}
            profile=dict(name=str(user.get('nickname',''))[:80],
                         bio=str(user.get('signature') or '')[:260],
                         level=data.get('level'),days=data.get('createDays'),count=data.get('listenSongs'))
            assets['avatar']=user.get('avatarUrl')
            assets['background']=user.get('backgroundUrl')
        except Exception:errors.append('基本资料')
    if not opts.get('offline') and opts.get('charts'):
        def chart(mode):
            rows=request('user_record',uid=uid,type=mode).get('weekData' if mode else 'allData') or []
            return [dict(r['song'],_plays=r.get('playCount')) for r in rows[:100] if r.get('song')]
        for label,mode in [('周榜',1),('历史榜',0)]:read(label,lambda:chart(mode))
    if not opts.get('offline') and opts.get('recent'):
        read('最近播放',lambda:[x['data'] for x in request('record_recent_song',limit=100)['data']['list'][:100] if x.get('data')])
        read('最近专辑',lambda:[x['data'] for x in request('record_recent_album',limit=50)['data']['list'][:50] if x.get('data')])
    if not opts.get('offline') and opts.get('collection'):
        def hearts():
            nonlocal heart_count
            ids=request('likelist',uid=uid)['ids']
            heart_count=len(ids)
            return request('song_detail',ids=','.join(map(str,ids[:50])))['songs'] if ids else []
        read('红心',hearts)
        read('歌单',lambda:request('user_playlist',uid=uid,limit=50)['playlist'][:50])
    if not valid():
        groups.clear();profile.clear();assets.clear();heart_count=0
    sections={};seen={};artists=Counter();years=Counter();tags=Counter();covers=[];albums=Counter()
    derive=opts.get('portrait',True)
    for label,items in groups.items():
        section=[]
        for item in items:
            if not isinstance(item,dict):continue
            if label=='歌单' and derive:tags.update(t[:40] for t in (item.get('tags') or []) if isinstance(t,str))
            if not item.get('name'):continue
            first=(item.get('ar') or item.get('artists') or ([item.get('artist')] if item.get('artist') else []))
            names=list(dict.fromkeys(a.get('name','')[:150] for a in first if isinstance(a,dict) and a.get('name')))
            meta=' / '.join(names)
            kind={'歌单':'p','最近专辑':'a'}.get(label,'w')
            if kind=='p':meta=str(item.get('trackCount',0))+' 首'
            album=item.get('al') or item.get('album') or {}
            key=kind+str(item['id']) if str(item.get('id','')).isdigit() else ''
            url=item.get('coverImgUrl') if kind=='p' else item.get('picUrl') if kind=='a' else album.get('picUrl')
            if key:
                assets[key]=dict(id=key,name=item['name'][:240],artist=meta,album=album.get('name','') if kind=='w' else item['name'][:240],
                    cover=url or '',aid=(first[0] or {}).get('id') if first else None,alid=album.get('id') if kind=='w' else item.get('id'),
                    dur=(item.get('dt') or item.get('duration') or 0)/1000)
            section.append([item['name'][:240],meta,key,item.get('_plays') or '',bool(url),album.get('name','')])
            if kind!='w' or not key or key in seen:continue
            seen[key]=True
            if url and url not in covers:covers.append(url)
            if not derive:continue
            artists.update(names)
            if album.get('name'):albums[album['name']]+=1
            stamp=item.get('publishTime') or album.get('publishTime') or 0
            if isinstance(stamp,(int,float)) and 0<stamp<time.time()*1000:years[str(datetime.fromtimestamp(stamp/1000).year//10*10)+' 年代']+=1
        sections[label]=section
    weekly={r[2] for r in sections.get('周榜',[]) if r[2]}
    alltime={r[2] for r in sections.get('历史榜',[]) if r[2]}
    return dict(sections=sections,count=len(seen),artists=artists.most_common(8),albums=albums.most_common(8),years=years.most_common(5),
        tags=tags.most_common(8),errors=errors,basic=profile,hearts=heart_count,new_week=len(weekly-alltime) if derive else 0,
        groups={k:len(v) for k,v in groups.items()},covers=covers[:8])

