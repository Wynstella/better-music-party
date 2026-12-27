"""Generated fixtures only. No cloud account or music directory writes."""
from pathlib import Path
import sys,subprocess as sp,io,base64,os
sys.path.insert(0,str(Path("lib").resolve()))
from PIL import Image,ImageDraw
import effects as fx

def sample(op,**kw):
    songs=[dict(id=i+1,name='Song '+str(i),ar=[dict(name=('北岸','潮声','蓝月','深空')[min(i//7,3)])],publishTime=946684800000+i*365*86400000) for i in range(25)]
    return {'user_record':dict(weekData=[dict(song=x) for x in songs[:12]],allData=[dict(song=x) for x in songs]),'record_recent_song':dict(data=dict(list=[dict(data=x) for x in songs[:18]])),'record_recent_album':dict(data=dict(list=[])),'user_playlist':dict(playlist=[dict(tags=['电子','器乐']),dict(tags=['器乐','摇滚'])]),'likelist':dict(ids=[1,2,3]),'song_detail':dict(songs=songs[1:4])}[op]

def demo(root):
    (root/'testdata'/'art').mkdir(exist_ok=True,parents=True)
    folder=root/'testdata'/'effects';folder.mkdir(exist_ok=True,parents=True)
    p=folder/'test.flac'
    result=fx.portrait(sample,1,dict(charts=True,recent=True,collection=True),lambda:True)
    for i,(a,b) in enumerate([('#143151','#f08061'),('#e29073','#fbe3bf'),('#638bc1','#f4dcd0'),('#4b265f','#b885b9'),('#122440','#75c6ba')]):
        art=Image.new('RGB',(320,320),a)
        draw=ImageDraw.Draw(art)
        for j in range(15):
            draw.ellipse((24+4*j,45+j*9,294-3*j,167+j*8),outline=b,width=3)
        buf=io.BytesIO();art.save(buf,'JPEG')
        result['covers'].append(base64.b64encode(buf.getvalue()).decode())
        if i==4:art.save(folder/'cover.jpg')
    return dict(id='lfixturefx',name='深蓝色的夜',artist='北岸',album='潮汐',dur=65,fmt='FLAC',mtime=2,path=str(p)),result

if __name__=='__main__':
    root=Path.cwd();entry,result=demo(root);p=Path(entry['path'])
    assert result['count']==25 and len(result['years'])>=3 and not result['errors']
    assert not fx.portrait(sample,1,dict(charts=False,recent=False,collection=False),lambda:False)['groups']
    assert fx.cover(lambda *a,**k:dict(data=dict(videoPlayUrl='https://example.org/wrong')),dict(id='w1'),p.parent)==''
    def generate(*args):
        sp.run(['./ffmpeg.exe','-y','-loglevel','error','-f','lavfi','-i',*args],check=True)
    generate('anullsrc=r=44100:cl=stereo','-t','65',str(p))
    generate('gradients=s=320x320:r=15:c0=0x112345:c1=0x51c2b1:c2=0xffcf91:speed=0.35','-t','3','-pix_fmt','yuv420p',str(p.with_suffix('.cover.mp4')))
    l='[30000,4500]'+''.join('(%d,450,0)%s'%(30000+i*450,c) for i,c in enumerate('潮水轻轻漫过我的窗台'))
    p.with_suffix('.yrc').write_text('[27000,2200](27000,2200,0)夜幕渐渐降临\n'+l+'\n[34500,2400](34500,2400,0)向着海风出发',encoding='utf8')
    assert fx.sync(l,[])[0][4][1][0]==30.45
    assert fx.sync('[00:02.00]<00:02.00>风<00:02.40>声',[])[0][1]=='风声'
    assert fx.sync('nothing',[[2,'test']])==[[2,'test']]
    file=fx.cover(None,entry,root/'testdata/art')
    assert Image.open(file).n_frames>=40
    print('WebP frames, YRC, enhanced LRC, consent, deduplication and fallback OK')
