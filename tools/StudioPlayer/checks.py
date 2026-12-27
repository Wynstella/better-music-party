import sys, time, subprocess,os,json,queue,threading
sys.argv.append('--check')
import engine as e
def cloud():
    try:
        data=e.online("search","纯音乐",0)
        print("search results",len(data),flush=True)
        key,qr=e.login()
        print('qr image',len(qr)>150,'state',e.api('login_qr_check',key=key)['code'],flush=True)
        for item in data[:5]:
            try:
                uri,quality=e.stream(item)
                print('authorized stream',quality,'https',uri.startswith('https://'),flush=True)
                meta=e.decorate(item)
                print('lyrics',len(meta['lines']),'cover',bool(meta['art']),flush=True)
                e.spawn();e.ipc('loadfile',uri,'replace')
                time.sleep(3);print('cloud decoded',bool(e.get('time-pos')),flush=True);return
            except Exception as ex:print('track unavailable',type(ex).__name__,flush=True)
    finally:
        if e.client:e.client.terminate()
        e.stop()
if __name__=='__main__':
    assert e.protect(e.protect(b'synthetic'),True)==b'synthetic'
    assert e.lyrics('[00:01.30]test\n[00:01.30]translation')==[[1.3,'test','translation']]
    print('local data protection and LRC OK',flush=True)
    cloud()
