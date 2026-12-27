"""Session-only, explicitly started LAN handset. No filesystem or service controls."""
import http.server,ssl,threading,secrets,ipaddress,json,time,socket,tempfile,subprocess,sys,urllib.parse
from pathlib import Path
PAGE="""<!doctype html><html lang="zh"><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8">
<title>音趴 · 随身遥控</title><style>body{background:linear-gradient(145deg,#c4e7ef,#efdce9);color:#18334b;font:16px system-ui;margin:0;min-height:100svh;display:grid;place-items:center}main{width:min(80%,460px);padding:26px;border-radius:32px;background:#ffffff70;box-shadow:0 16px 60px #29495d19}p{opacity:.7}button,input{padding:14px;background:#fff9;border:none;border-radius:22px;font:inherit;color:inherit;margin:4px}input{width:8em}button:active{background:#254961;color:white}progress{width:100%;accent-color:#226696}h1{font-size:26px;overflow-wrap:anywhere}</style>
<main><b>音趴　/　随身遥控</b><h1 id="title">连接这台播放器</h1><p id="detail">输入电脑上显示的配对码</p><section id="pair"><input inputmode="numeric" maxlength="6" placeholder="六位配对码" id="code"><button onclick="join()">配对</button></section>
<section id="keys" hidden><progress id="rail" max="1"></progress><p></p><button onclick="call('prev')">上一首</button><button onclick="call('pause')" id="toggle">暂停</button><button onclick="call('next')">下一首</button><p></p><button onclick="call('quieter')">音量 −</button><button onclick="call('louder')">音量 ＋</button><button onclick="leave()">断开</button></section></main>
<script>const el=id=>document.getElementById(id);let token='',poll;
async function call(action){try{let r=await fetch('/control',{method:'POST',headers:{'Content-Type':'application/json','X-Solo':'1'},body:JSON.stringify({action,token,code:action==='pair'?el('code').value:''})});if(!r.ok)throw Error();let s=await r.json();if(s.token)token=s.token;el('title').textContent=s.title||'暂无播放';el('detail').textContent=s.artist+' · '+s.volume+'%';el('toggle').textContent=s.paused?'播放':'暂停';el('rail').value=s.ratio;el('pair').hidden=true;el('keys').hidden=false;return true}catch{el('detail').textContent='连接失败，请在电脑重新开启配对';clearInterval(poll);return false}}
async function join(){if(await call('pair')){el('code').value='';poll=setInterval(()=>call('state'),1600)}}
async function leave(){await call('leave');location.reload()}</script></html>"""
class Handler(http.server.BaseHTTPRequestHandler):
 def log_message(self,*a):pass
 def reply(self,status,data=b'',kind='application/json'):
    self.send_response(status);self.send_header('Content-Type',kind);self.send_header('Cache-Control','no-store')
    self.send_header('X-Frame-Options','DENY');self.send_header('X-Content-Type-Options','nosniff')
    self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)
 def do_GET(self):
    if self.path!='/' or self.headers.get('Host')!=self.server.owner.addr:return self.reply(404)
    self.reply(200,PAGE.encode(),'text/html;charset=utf-8')
 def do_POST(self):
    own=self.server.owner
    try:
        n=int(self.headers['Content-Length'])
        if self.path!='/control' or not 0<n<=512 or self.headers.get('Origin')!='https://'+own.addr or self.headers.get('Host')!=own.addr or self.headers.get('X-Solo')!='1':raise ValueError()
        res=own.control(self.client_address[0],json.loads(self.rfile.read(n)))
    except Exception:return self.reply(403)
    self.reply(200,json.dumps(res).encode())
class LocalServer(http.server.ThreadingHTTPServer):
 daemon_threads=True
 def get_request(self):
    s,a=self.socket.accept();s.settimeout(3)
    return self.ctx.wrap_socket(s,server_side=True,do_handshake_on_connect=False),a
class Remote:
 def __init__(self,e,host=None):
    if host is None:
        host=next((a for a in socket.gethostbyname_ex(socket.gethostname())[2] if any(ipaddress.ip_address(a) in ipaddress.ip_network(net) for net in ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16'))),None)
    if not host:raise ValueError('LAN unavailable')
    self.e=e;self.lock=threading.Lock();self.live=True;self.token=None;self.peer=None;self.tries=0;self.last=0
    self.code=f'{secrets.randbelow(1000000):06}';self.end=time.monotonic()+120
    self.start=time.monotonic();self.snapshot={}
    ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    from lab import child
    with tempfile.TemporaryDirectory(dir=e.home) as tmp:
        self.fingerprint=child(dict(action='certificate',host=host,dir=tmp))['fingerprint']
        ctx.load_cert_chain(str(Path(tmp)/'cert.pem'),str(Path(tmp)/'key.pem'))
    server=LocalServer((host,0),Handler);self.server=server;self.addr=host+':'+str(server.server_port)
    server.owner=self;server.ctx=ctx
    threading.Thread(target=server.serve_forever,kwargs={'poll_interval':.1},daemon=True).start()
 def control(self,ip,data):
    with self.lock:
        now=time.monotonic();action=data.get('action')
        if not self.live or now-self.start>14400:raise ValueError()
        if action=='pair':
            if self.token or self.tries>=5 or now>=self.end:raise ValueError()
            self.tries+=1
            if not secrets.compare_digest(str(data.get('code')),self.code):raise ValueError()
            self.token=secrets.token_urlsafe(32);self.peer=ip;self.code=''
            self.e.events.put(('remote_refresh',None))
            return dict(self.snapshot,token=self.token)
        if self.peer!=ip or not self.token or not secrets.compare_digest(self.token,str(data.get('token'))):raise ValueError()
        if action=='leave':
            self.token=None;self.end=0;self.e.events.put(('remote_refresh',None))
        elif action!='state':
            if action not in ('pause','next','prev','quieter','louder') or now-self.last<.25:raise ValueError()
            self.last=now;self.e.events.put(('remote',(self,action)))
        return self.snapshot
 def close(self):
    with self.lock:self.live=False;self.token=None;self.code=''
    self.server.shutdown();self.server.server_close()
def handle(s,cmd,v):
    if cmd=='handset_stop':
        if getattr(s,'remote',None):s.remote.close();s.remote=None
    if cmd=='handset_start':
        if getattr(s,'remote',None):s.remote.close();s.remote=None
        if s.e.test:raise ValueError()
        s.remote=Remote(s.e)
def tick(s):
    r=getattr(s,'remote',None)
    if not r:return
    if time.monotonic()-r.start>14400 or (not r.token and (time.monotonic()>=r.end or r.tries>=5)):
        r.close();s.remote=None
        if s.key=='handset':s.render()
        return
    e=s.e;x=e.songs.get(e.current(),{})
    r.snapshot=dict(title=x.get('name',''),artist=x.get('artist',''),volume=e.volume,paused=e.paused,ratio=min(1,max(0,e.pos/max(1,x.get('dur') or 1))))
def screen(s,key):
    from studio import row,op,goto
    r=getattr(s,'remote',None)
    rows=[row('局域网遥控','仅限可信局域网，最长 4 小时',op('开启' if not r else '重新配对','handset_start'))]
    if r:
        rows.extend([row('https://'+r.addr,'手机打开此地址，核对临时证书'),
            row('已连接' if r.peer else '配对码  '+r.code,'仅限一台手机 · 两分钟内配对',op('撤销关闭','handset_stop')),
            row('证书 SHA-256 前 16 位',r.fingerprint[:16])])
    rows.append(row('仅控制本机','不授予房主管理权限',goto('返回','room')))
    return '手机遥控','播放、暂停、上一首、下一首与音量',rows
