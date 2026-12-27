import os,sys,subprocess as sp,statistics as st,time,json,ctypes as ct,urllib.request as u,re,math
from pathlib import Path
sys.path.insert(0,str(Path('python').resolve()))
import psutil
from ctypes import wintypes as W
clock=time.perf_counter
mean=st.mean
class Value(ct.Structure):
 _fields_=[("status",W.DWORD),("value",ct.c_double)]
class Row(ct.Structure):
 _fields_=[("name",ct.c_wchar_p),("val",Value)]
def initgpu():
 global q,c
 q=ct.c_void_p();c=ct.c_void_p()
 if pdh.PdhOpenQueryW(None,0,ct.byref(q))!=0:return False
 if pdh.PdhAddEnglishCounterW(q,r'\GPU Engine(*)\Utilization Percentage',0,ct.byref(c))!=0:return False
 pdh.PdhCollectQueryData(q)
 return True
def gpu(ids):
 if not usable:return None
 if pdh.PdhCollectQueryData(q)!=0:return None
 size=W.DWORD();count=W.DWORD()
 pdh.PdhGetFormattedCounterArrayW(c,0x200,ct.byref(size),ct.byref(count),None)
 buf=ct.create_string_buffer(size.value)
 if pdh.PdhGetFormattedCounterArrayW(c,0x200,ct.byref(size),ct.byref(count),buf)!=0:return None
 rows=ct.cast(buf,ct.POINTER(Row));total=0;found=False
 for i in range(count.value):
  r=rows[i];match=re.match(r'pid_(\d+)_.*engtype_3D',r.name)
  if match and int(match[1]) in ids and r.val.status<2:total+=r.val.value;found=True
 return round(total,3) if found else None
pdh=ct.WinDLL("pdh");usable=initgpu()
exe={'gp':'target/release/mp-studio.exe','studio':'studio/Studio.exe','rust':'native.exe','cs':'webcs/MpWeb.exe','tauri':'target/release/mp-tauri-bench.exe'}
def sample(p):
 total=mem=0;ids=[]
 for proc in [p]+p.children(recursive=True):
  try:
   t=proc.cpu_times()
   mem+=proc.memory_info().private;total+=t.user+t.system;ids.append(proc.pid)
  except psutil.Error:continue
 return clock(),total,mem/1048576,gpu(ids),len(ids)
def summarize(a):
 if len(a)<2:return None
 g=[i[3] for i in a if i[3]!=None]
 return dict(cpu=round(100*(a[-1][1]-a[0][1])/(a[-1][0]-a[0][0])/os.cpu_count(),3),private=round(st.median(i[2] for i in a),1),gpu=round(mean(g),3) if g else None,n=max(i[-1] for i in a))
def mpvtime():
 try:
  with open(pipe,'r+b',buffering=0) as f:
   f.write(b'{"command":["get_property","time-pos"]}\n')
   return json.loads(f.readline())['data']
 except Exception:return None
def bench(key,mode):
 global pipe
 if mode!="studio":assert u.urlopen('http://127.0.0.1:33671/app-mode?'+mode).read().decode()==mode
 prof=Path('profile-'+key).resolve()
 ready=Path('ready.txt');frames=Path('frames.txt')
 for f in [ready,frames]:f.unlink(missing_ok=True)
 env=dict(os.environ,BENCH_PROFILE=str(prof),BENCH_MODE=mode)
 player=None
 if mode=="studio":env["MP_TEST"]="1"
 if mode in ("small","studio"):
  pipe=r'\\.\pipe\mpbench'+str(os.getpid())+str(time.time_ns())
  player=sp.Popen([os.path.expandvars(r'%LOCALAPPDATA%\BetterMusicParty\Audio\mpv\mpv.exe'),'--no-config','--no-video','--ao=null','--input-ipc-server='+pipe,'fixture.flac'],creationflags=sp.CREATE_NO_WINDOW,stdout=sp.DEVNULL,stderr=sp.DEVNULL)
  time.sleep(.35)
 start=clock()
 app=sp.Popen([str(Path(exe[key]).resolve())],env=env)
 p=psutil.Process(app.pid);active=[];bg=[];t0=None;hidden=None;pos=[]
 try:
  while app.poll()==None and clock()-start<35:
   now=clock()
   if t0==None and ready.exists():t0=now
   if hidden==None and frames.exists():
    hidden=now
    if player:pos.append(mpvtime())
   if t0 and (not hidden or now-hidden>.75) and (not active or now-(bg or active)[-1][0]>.42):
    if hidden and now-hidden>5.55:break
    try:(bg if hidden else active).append(sample(p))
    except psutil.Error:break
   time.sleep(.003 if not t0 else .03)
  if player:pos.append(mpvtime())
  if not frames.exists():raise Exception((key,'no frames',app.poll(),t0))
  data=json.loads(frames.read_text());stats={}
  if type(data)==dict:stats=data['stats'];data=data['frames']
  gaps=sorted(b-a for a,b in zip(data,data[1:]) if a-data[0]>100)
  windows=[]
  @ct.WINFUNCTYPE(W.BOOL,W.HWND,W.LPARAM)
  def visit(hwnd,arg):
   i=W.DWORD()
   ct.windll.user32.GetWindowThreadProcessId(W.HWND(hwnd),ct.byref(i))
   if i.value==app.pid and ct.windll.user32.IsWindowVisible(W.HWND(hwnd)):
    windows.append(bool(ct.windll.user32.IsIconic(W.HWND(hwnd))))
   return True
  ct.windll.user32.EnumWindows(visit,0)
  out=dict(minimized=any(windows),key=key,mode=mode,ready=round((t0-start)*1000) if t0 else None,fg=summarize(active),bg=summarize(bg),nframes=len(data),p95=round(gaps[int(.95*len(gaps))],2) if gaps else None,long=sum(x>25 for x in gaps),mpv=pos,stats=stats)
  print(json.dumps(out,ensure_ascii=False),flush=True)
  with open("studio.jsonl" if mode=="studio" else "results.jsonl","a") as file:file.write(json.dumps(out)+'\n')
 finally:
  if player:player.terminate();player.wait()
  if mode=="studio" and app.poll()==None:app.terminate()
  try:app.wait(2)
  except sp.TimeoutExpired:app.terminate();app.wait()
  time.sleep(.5)
for task in sys.argv[1:]:
 key,mode=task.split(':');bench(key,mode)


