"""Isolated offline audio experiments. Never touch the active output chain."""
import os, json, hashlib, subprocess, tempfile, uuid
from pathlib import Path
root=Path(__file__).resolve().parent
def child(req):
    py=Path(os.environ['APPDATA'])/'uv/python/cpython-3.14-windows-x86_64-none/python.exe'
    try:
        p=subprocess.run([str(py),'-I','-X','utf8',str(root/'labworker.py')],input=json.dumps(req),text=True,encoding='utf8',capture_output=True,timeout=45,creationflags=subprocess.CREATE_NO_WINDOW,cwd=root,check=True)
        return json.loads(p.stdout.strip().splitlines()[-1])
    except (OSError,IndexError,subprocess.SubprocessError) as exc:raise ValueError('worker unavailable') from exc
def digest(p):
    path=Path(p).resolve(strict=True)
    base=(Path(os.environ['CommonProgramFiles'])/'VST3').resolve()
    if not path.is_relative_to(base) or path.suffix.lower()!='.vst3':raise ValueError()
    h=hashlib.sha256()
    for f in sorted(path.rglob('*')) if path.is_dir() else [path]:
        if not f.resolve().is_relative_to(base) or f.is_symlink() or f.is_junction():raise ValueError()
        if f.is_file():
            h.update(str(f).encode())
            with f.open('rb') as stream:h.update(hashlib.file_digest(stream,'sha256').digest())
    return h.hexdigest()
def render(home,path,start,plugin,signature):
    folder=home/'exports';folder.mkdir(exist_ok=True)
    target=folder/('solo-'+uuid.uuid4().hex[:10]+('.wav' if plugin else '.dsf'))
    with tempfile.TemporaryDirectory(dir=home) as tmp:
        src=Path(tmp)/'sample.wav'
        subprocess.run([str(root/'ffmpeg.exe'),'-nostdin','-v','error','-ss',str(max(0,start)),'-i',str(path),'-t','10','-vn','-ar','44100','-ac','2','-c:a','pcm_s24le',str(src)],timeout=25,creationflags=subprocess.CREATE_NO_WINDOW,check=True,capture_output=True)
        if plugin and digest(plugin)!=signature:raise ValueError()
        out=Path(tmp)/target.name
        child(dict(action='vst' if plugin else 'dsf',source=str(src),target=str(out),plugin=plugin))
        out.rename(target)
    return target.name
def screen(s,key):
    from studio import row,op
    plugins=getattr(s,'plugins',[]);devices=getattr(s,'asio',[])
    p=plugins[0] if plugins else None
    approved=p and s.db.get('approvedVst',{}).get(p)
    return '音频实验室','离线处理 · 不修改原曲和当前输出',[
        row('VST3 插件',Path(p).name if p else '仅扫描系统 VST3 目录',op('扫描','lab_scan'),*([op('下一个','lab_next'),op('撤销' if approved else '信任','lab_trust')] if p else [])),
        row('处理当前曲目','生成 10 秒副本 · 仅限本地文件',*([op('插件渲染','lab_vst')] if approved else []),op('转 DSF','lab_dsf')),
        row('ASIO 设备',devices[0][1] if devices else '需安装设备专用驱动',op('检测','lab_devices'),*([op('下一台','lab_device'),op('静音测试','lab_asio')] if devices else [])),
        row('实验结果',getattr(s,'labstatus','输出位于 profile / exports'),op('打开目录','lab_folder'))]
def handle(s,cmd,v):
    e=s.e
    if cmd=='lab_folder':
        folder=e.home/'exports';folder.mkdir(exist_ok=True)
        if not e.test:os.startfile(folder)
        return
    if cmd in ('lab_next','lab_device'):
        seq=s.plugins if cmd=='lab_next' else s.asio
        seq.append(seq.pop(0));return
    if cmd=='lab_trust':
        allow=s.db.setdefault('approvedVst',{});p=s.plugins[0]
        if p in allow:del allow[p]
        else:allow[p]=digest(p)
        return
    if cmd in ('lab_dsf','lab_vst'):
        item=e.songs[e.current()]
        if not Path(item['path']).is_file():raise ValueError()
        p=s.plugins[0] if cmd=='lab_vst' else None
        args=(render,e.home,item['path'],item.get('start',0),p,s.db.get('approvedVst',{}).get(p))
    elif cmd=='lab_asio':
        if not e.paused or e.test:return e.note('请先暂停播放')
        args=(child,dict(action='asio',id=s.asio[0][0],name=s.asio[0][1],rate=44100))
    elif cmd in ('lab_scan','lab_devices'):args=(child,dict(action=cmd[4:]))
    else:return
    s.labstatus='正在处理…'
    e.job(('extension','lab',cmd,e.login_id),*args)
def complete(s,cmd,data):
    if cmd=='lab_scan':s.plugins=data['plugins'];s.labstatus=f'找到 {len(s.plugins)} 个插件'
    elif cmd=='lab_devices':s.asio=list(data.items());s.labstatus=f'找到 {len(s.asio)} 台 ASIO 设备'
    elif cmd=='lab_asio':s.labstatus='44.1 kHz 静音流已完成'
    else:s.labstatus=data
