# Only the benchmark's own top-level window. Never capture the desktop.
import ctypes as c, time, os, subprocess as sp,sys
from ctypes import wintypes as w
from PIL import Image
u=c.windll.user32;g=c.windll.gdi32
u.SetProcessDpiAwarenessContext(c.c_void_p(-4))
def grab(p,path):
    handles=[]
    @c.WINFUNCTYPE(w.BOOL,w.HWND,w.LPARAM)
    def visit(h,_):
        pid=w.DWORD();u.GetWindowThreadProcessId(h,c.byref(pid))
        if pid.value==p.pid and u.IsWindowVisible(h):
            r=w.RECT();u.GetClientRect(h,c.byref(r))
            if r.right>600:handles.append((h,r.right,r.bottom))
        return True
    u.EnumWindows(visit,0)
    if not handles:print('no window',p.poll());return
    h,W,H=handles[0];print(W,H)
    dc=u.GetDC(h);m=g.CreateCompatibleDC(dc);b=g.CreateCompatibleBitmap(dc,W,H);old=g.SelectObject(m,b)
    u.PrintWindow(h,m,3)
    buf=c.create_string_buffer(W*H*4);g.GetBitmapBits(b,len(buf),buf)
    im=Image.frombytes('RGB',(W,H),buf.raw,'raw','BGRX')
    im.save(path+'.png');im.thumbnail((770,490));im.save(path+'-sm.png')
    g.SelectObject(m,old);g.DeleteObject(b);g.DeleteDC(m);u.ReleaseDC(h,dc)
if __name__=='__main__':
    for k in sys.argv[1:]:
        with open(k+'-err.log','w') as err:
            p=sp.Popen('target/release/mp-studio.exe' if k=='gp' else 'studio/Studio.exe',env=dict(os.environ,MP_TEST='1'),stderr=err)
            try:
                for i,delay in enumerate([1.4,1.5,3.6]):
                    time.sleep(delay);grab(p,k+str(i))
                    if p.poll()!=None:break
            finally:
                if p.poll()==None:p.terminate();p.wait()
