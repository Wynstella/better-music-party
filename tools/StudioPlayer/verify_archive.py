"""Synthetic account and archive regression. No external API or real account."""
import sys,tempfile,datetime,json
from pathlib import Path
sys.argv.append("--check")
import engine as e
from PIL import Image
import journal
calls=[]
def fake(op,**params):
    calls.append(op)
    if op=="login_qr_check":
        return {"code":802} if calls.count(op)==1 else {"code":803,"cookie":"fixture"}
    return dict(login_qr_key={"data":{"unikey":"fixture"}},login_qr_create={"data":{"qrimg":"data:,mock"}},
        user_account={"profile":{"userId":42,"nickname":"Demo"}},likelist={"ids":[9]},
        user_detail={"profile":{"nickname":"Demo"}},user_record={"weekData":[],"allData":[]},
        record_recent_song={"data":{"list":[]}},record_recent_album={"data":{"list":[]}},
        song_detail={"songs":[{"id":9,"name":"Demo"}]},user_playlist={"playlist":[]},like={"code":200})[op]
def pump(*ops):
    for op in ops:
        key,data=e.events.get(timeout=6)
        assert key[0]==op,(key[0],op)
        e.route(key,data)
def command(*args):e.route("cmd",args)
with tempfile.TemporaryDirectory() as temp:
    e.home=Path(temp)
    e.session_file=e.home/'session'
    e.api=fake
    e.emit=lambda **k:None
    e.preview_bytes=lambda *args:''
    e.diary=e.ft.Diary(e.home/'zero.json')
    command('login')
    pump('qr','qrcheck','qrcheck','account','likes')
    assert e.uid==42 and 'w9' in e.liked
    for expected in (False,True):
        command("heart","w9")
        pump('like')
        assert ('w9' in e.liked)==expected
    for category in ('basic','charts','recent','collection'):command('permit',category,True)
    command('portrait',False)
    pump('portrait')
    assert len(e.cached[1]['sections'])==6 and not e.cached[1].get('errors')
    count=len(calls)
    command('portrait',False)
    assert len(calls)==count and e.events.empty()
    command('portrait',True)
    pump('portrait')
    assert len(calls)>count
    command('permit','offline',True)
    count=len(calls)
    command('portrait',True)
    assert not e.cached and len(calls)==count and e.events.empty()
    command('permit','offline',False)
    command('portrait',True)
    command('revoke')
    pump('portrait')
    assert not e.cached
    command('logout')
    assert not e.uid and not e.session_file.exists()
    file=e.home/'list.json'
    file.write_text(json.dumps([dict(name='Demo',id=9)]))
    assert journal.import_list(file)[0][2]=='w9'
    report=journal.digest({},'month',datetime.date.today())
    files=[journal.poster(e.home/'poster.png',report,0x345678,'Demo','month') for _ in range(2)]
    assert files[0]!=files[1]
    for p in files:
        with Image.open(p) as img:assert img.size==(1080,1920)
print('Mock login, hearts, archive, consent, cache, stale response, import and poster OK')
