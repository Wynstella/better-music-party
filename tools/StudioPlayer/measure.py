import os,sys,subprocess as sp,statistics as st,time,json,ctypes as ct,re
from pathlib import Path
sys.path.insert(0,str(Path('lib').resolve()))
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
exe={'solo':'mp-solo.exe'}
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
def bench(key,mode):
 ready=Path('ready.txt');frames=Path('frames.txt')
 for f in [ready,frames,Path('after.txt')]:f.unlink(missing_ok=True)
 start=clock()
 app=sp.Popen([str(Path(exe[key]).resolve()),"--bench"])
 p=psutil.Process(app.pid);active=[];bg=[];t0=None;hidden=None;pos=[]
 try:
  while app.poll()==None and clock()-start<35:
   now=clock()
   if t0==None and ready.exists():t0=now
   if hidden==None and frames.exists():
    hidden=now

   if t0 and (not hidden or now-hidden>.75) and (not active or now-(bg or active)[-1][0]>.42):
    if hidden and now-hidden>5.55:break
    try:(bg if hidden else active).append(sample(p))
    except psutil.Error:break
   time.sleep(.003 if not t0 else .03)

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
  stats["after"]=float(Path("after.txt").read_text())
  out=dict(minimized=any(windows),key=key,mode=mode,ready=round((t0-start)*1000) if t0 else None,fg=summarize(active),bg=summarize(bg),nframes=len(data),p95=round(gaps[int(.95*len(gaps))],2) if gaps else None,long=sum(x>25 for x in gaps),mpv=pos,stats=stats)
  assert out["minimized"] and stats["count"]>0 and stats["phase"]==5 and stats["cursor"]==1 and stats["lyrics"]>0 and stats["after"]-stats["position"]>5
  print(json.dumps(out,ensure_ascii=False),flush=True)
  with open("solo.jsonl","a") as file:file.write(json.dumps(out)+'\n')
 finally:


  try:app.wait(4)
  except sp.TimeoutExpired:app.terminate();app.wait()
  time.sleep(.5)
for i in range(3):bench('solo','real')

