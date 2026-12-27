"""Run after stopping gateway.cjs. Dedicated null sink and generated FLAC only."""
import os, json, subprocess, time, socket
from pathlib import Path
with socket.socket() as s:
    assert s.connect_ex(("127.0.0.1",33671)) != 0
pipe = r'\\.\pipe\mpoffline' + str(time.time_ns())
mpv = os.path.expandvars(r'%LOCALAPPDATA%\BetterMusicParty\Audio\mpv\mpv.exe')
p = subprocess.Popen([mpv,'--no-config','--no-video','--ao=null','--idle=yes',
                      '--input-ipc-server='+pipe],creationflags=subprocess.CREATE_NO_WINDOW,
                     stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
try:
    for _ in range(60):
        try:
            f = open(pipe,'r+b',buffering=0)
            break
        except FileNotFoundError:
            time.sleep(.05)
    else:
        raise RuntimeError('mpv unavailable')
    with f:
        def cmd(*args):
            f.write((json.dumps(dict(command=args,request_id=1))+'\n').encode())
            while True:
                x = json.loads(f.readline())
                if x.get("request_id")==1:
                    assert x["error"]=="success", x["error"]
                    return x.get("data")
        def pos():
            return cmd("get_property","time-pos")
        cmd("loadfile",str(Path("fixture.flac").resolve()),"replace")
        time.sleep(1)
        cmd("set_property","pause",True)
        time.sleep(.2)
        a=pos()
        time.sleep(.5)
        b=pos()
        cmd("seek",20,"absolute+exact")
        time.sleep(.3)
        c=pos()
        cmd("set_property","pause",False)
        time.sleep(1.2)
        d=pos()
        print(dict(start=a,paused=b,seek=c,resume=d))
        assert a>.1 and abs(a-b)<.05 and abs(c-20)<.2 and d-c>.9
finally:
    p.terminate()
    p.wait()

