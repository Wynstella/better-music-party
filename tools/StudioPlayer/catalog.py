"""Independent, read-only track information and cover metadata.

Only catalogue IDs from Netease go to the network. Names and paths of local
files stay on this device. The original file and its tags are never written.
"""
import re
from collections import Counter
from datetime import datetime, timezone, timedelta
from pathlib import Path
import mutagen

CST = timezone(timedelta(hours=8))
def date_text(v):
    try:
        if isinstance(v,(int,float)) and v>0:
            return datetime.fromtimestamp(v/1000,CST).strftime('%Y/%m/%d')
        parts=re.match(r'^(19\d{2}|20\d{2})(?:[./-](\d{1,2}))?(?:[./-](\d{1,2}))?',str(v or ''))
        if parts:return '/'.join(s.zfill(2) for s in parts.groups() if s)
    except (OverflowError,OSError,ValueError):
        pass
    return ''

def ordinal(v):
    try:return int(str(v).split('/')[0])
    except (ValueError,TypeError):return 0

def people(artist):
    return [s.strip() for s in re.split(r'\s+(?:/|&|×|feat\.?|with|x)\s+|、',artist,flags=re.I) if s.strip()]

def keys(item):
    """Prefer the artist tags; untitled compilations are kept separate."""
    return (item.get('album','').strip().casefold(),
            (item.get('albumartist','') or people(item.get('artist',''))[0] if item.get('artist') else '').strip().casefold())

def local_details(item):
    details=[];intro=''
    try:
        a=mutagen.File(item['path'],easy=True)
        for k,t in [('composer','作曲'),('lyricist','作词'),('arranger','编曲'),('producer','制作人'),('label','厂牌'),('copyright','版权')]:
            values=[str(s).strip() for s in (a.get(k) or []) if str(s).strip()]
            if values:details.append(f"{t}：{' / '.join(values)}"[:240])
        for tag in ('description','albumdescription','summary'):
            text=(a.get(tag) or [''])[0].strip()
            if 6<len(text)<3000 and not text.startswith(('http:','https:','{','[')):
                intro=text
                break
    except (OSError,ValueError,AttributeError,TypeError,mutagen.MutagenError):
        pass
    return intro,details

def local_page(library,songs,kind,source):
    item=songs[source]
    title=item['name']
    author=item.get('artist') or '未知歌手'
    album=item.get('album') or ''
    included=[songs[x] for x in library if x in songs]
    if source not in library:included.append(item)
    who=people(author) or [author]
    identity=who[0].casefold()
    artist_songs=[t for t in included if identity in [s.casefold() for s in people(t['artist'])]]
    # For a compilation, do not restrict the track list to one featured artist.
    same=[r for r in included if album and r.get('album','').casefold()==album.casefold()]
    groups={keys(s) for s in same}
    # Avoid conflating unrelated singles with common titles.
    if len(groups)>1 and (len(same)<4 or (item.get('albumartist') and keys(item)[1])):
        same=[s for s in same if keys(s)==keys(item)] or [item]
    same=same or [item]
    same.sort(key=lambda a:(a.get('disc',0),a.get('track') or 10000,a['name'].casefold()))
    meta=dict(title=title,sub=author,id=source,kind=kind,desc='',local=True,date=item.get('date',''))
    if kind=='song':
        meta['sub']=author+'  ·  '+album
        meta['intro'],meta['credits']=local_details(item)
        if not meta['intro'] and album:meta['intro']=album_line(item,same)
        meta['desc']=' · '.join(v for v in [item.get('fmt',''),item.get('date','')] if v)
        related=[t for t in artist_songs if t['id']!=source]
        ids={t['id'] for t in related}
        related.extend(t for t in same if t['id'] not in ids and t['id']!=source)
        return meta,related[:50],item
    if kind=='artist':
        groups={}
        for t in artist_songs:
            if t['album']:groups.setdefault(t['album'],[]).append(t)
        albums=[]
        for name,tracks in groups.items():
            head=tracks[0].copy()
            head.update(count=len(tracks),type='专辑' if len(tracks)>1 else '单曲')
            albums.append(head)
        meta['albums']=sorted(albums,key=lambda z:z.get('date',''),reverse=True)
        meta.update(title=who[0],sub=f"{len(artist_songs)} 首歌曲 · {len(albums)} 张专辑")
        if groups:
            names='、'.join('《'+k+'》' for k in list(groups.keys())[:3])
            meta['desc']=f'本地收录{names}'+('等作品。' if len(groups)>3 else '。')
        return meta,artist_songs,item
    intro,_=local_details(item)
    group_author=item.get('albumartist') or (', '.join(Counter(t['artist'] for t in same).most_common(1)[0][:1]) if len(same)>1 else author)
    meta.update(title=album or '未标注专辑',sub=group_author,desc=intro or album_line(item,same))
    return meta,same,item

def album_line(item,same):
    seconds=round(sum(t['dur'] for t in same))
    artist=item.get('albumartist') or item.get('artist') or ''
    fmt=' / '.join(sorted({t.get('fmt','') for t in same if t.get('fmt')}))
    return ' · '.join(x for x in [artist,item.get('date',''),f"本地收录 {len(same)} 首",f"{seconds//60} 分 {seconds%60:02d} 秒",fmt] if x)

def remote_albums(api,artist,key,offset):
    data=api('artist_album',id=key,limit=50,offset=offset)
    values=data.get('hotAlbums') or []
    records=[dict(id='a'+str(x['id']),name=x['name'],album=x['name'],artist=artist,
              cover=x.get('picUrl') or '',alid=x['id'],aid=key,dur=0,
              date=date_text(x.get('publishTime')),count=x.get('size') or 0,type=x.get('type') or '专辑')
             for x in values if x.get('id')]
    return records,bool(data.get('more',len(records)==50)) and len(records)>0

def supplement(api,item):
    result={'credits':[],'intro':''}
    try:
        if item.get('alid'):
            a=api('album',id=item['alid']).get('album',{})
            result['intro']=(a.get('description') or a.get('company') or '')[:8000]
            result['date']=date_text(a.get('publishTime'))
    except Exception:pass
    try:
        value=(api('lyric',id=item['id'][1:]).get('lrc') or {}).get('lyric','')
        for row in value.splitlines()[:18]:
            info=re.sub(r'^\s*(?:\[[^\]]+\]\s*)+', '', row).strip()
            if re.match(r'^(?:作词|作曲|词|曲|作詞|编曲|制作人|混音|录音|演唱|和声|吉他|钢琴|母带|lyrics|music|composer|produced by|arranged by)\s*[:：]',info,re.I):
                if info not in result['credits']:result['credits'].append(info[:240])
    except Exception:pass
    return result

