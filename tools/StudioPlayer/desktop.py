"""Local installed companion shortcuts, never a source of server privileges."""
import os,subprocess,json
from pathlib import Path

PACKAGE=Path('D:/codex/MusicParty/MusicPartyLauncher/beta-3.1')
PERSONAL=Path(os.environ['LOCALAPPDATA'])/'MusicParty'/'personal'
APPS={'server':'BetterMusicParty.exe','audio':'BetterMusicParty.Audio.exe','flow':'MusicFlow/MusicFlow.exe'}

def matches(uid):
    if not uid or not str(uid).isascii() or not str(uid).isdigit():return False
    try:
        profiles=[d for d in PERSONAL.iterdir() if d.name.isdigit() and d.is_dir() and (d/'settings.json').is_file()]
        return len(profiles)==1 and profiles[0].name==str(uid)
    except OSError:return False

def tools(uid):
    if not matches(uid):return {}
    return {k:(PACKAGE/v).is_file() for k,v in APPS.items()}

def launch(uid,key):
    if not tools(uid).get(key):raise ValueError()
    target=PACKAGE/APPS[key]
    if not target.resolve().is_relative_to(PACKAGE.resolve()):raise ValueError()
    subprocess.Popen([str(target)],cwd=target.parent,close_fds=True,creationflags=subprocess.CREATE_NO_WINDOW)


def status(uid):
    import psutil
    if not matches(uid):return ''
    known={'server':'backend/MusicParty.exe','audio':APPS['audio'],'flow':APPS['flow']}
    targets={str((PACKAGE/v).resolve()).casefold():key for key,v in known.items()}
    running=set()
    for proc in psutil.process_iter(['name']):
        try:
            if (proc.info['name'] or '').lower() not in ('musicparty.exe','bettermusicparty.audio.exe','musicflow.exe'):continue
            key=targets.get(proc.exe().casefold())
            if key:running.add(key)
        except (OSError,psutil.Error):pass
    return '    '.join(name+(' · 运行中' if key in running else ' · 未运行') for key,name in [('server','房间'),('audio','助手'),('flow','MusicFlow')])
