"""Offline regression against actual preview broker & mpv null sink."""
import sys, time, tempfile, queue, json, os
from pathlib import Path
from unittest.mock import patch
sys.argv.append('--check')
import engine as e,studio,feeds
def cmd(*a):e.route('cmd',list(a))
def pump(fn):
    end=time.monotonic()+8
    while time.monotonic()<end:
        try:e.route(*e.events.get(timeout=.05))
        except queue.Empty:pass
        e.tick();e.desk.tick()
        if fn():return
    raise AssertionError((e.loaded,e.cursor,e.pos))
with tempfile.TemporaryDirectory() as t:
    e.home=Path(t);(e.home/'art').mkdir()
    e.diary=e.ft.Diary(e.home/'history.json');e.desk=studio.Studio(e)
    out={};e.emit=lambda **x:out.update(x);e.prefs.update(animated=False,wave=False,pulse=False)
    try:
        e.spawn()
        song=e.tags(Path('fixture.flac').resolve())
        e.songs.update(l1=dict(song,id='l1',name='One'),l2=dict(song,id='l2',name='Two'))
        cmd('batch',['l1','l2']);pump(lambda:e.loaded and e.pos>.1)
        assert out['requestCard']['name']=='Two'
        for key in 'home library sync sound mix room sources backup'.split():
            cmd('desk',key);assert out['desk']['key']==key
        def go(name,v=None):e.desk.command(None,name,v)
        e.desk.command('probe');go('analyze');pump(lambda:bool(e.desk.analysis))
        go('offset',.05);assert out['trackOffset']==.05;go('keepOffset');assert e.desk.db['offsets']['l1']==.05
        go('speed',1.25);assert e.get('speed')==1.25
        go('speed',1);go('mark');go('jump');go('snapshot','demo');go('backup');go('preview')
        assert e.desk.backup['queue']==['l1','l2']
        go('gain',-2);go('enable');pump(lambda:bool(e.get('af')))
        print('DSP',len(e.get('af')))
        go('enable');assert not e.get('af')
        go('gapless');cmd('seek',song['dur']-3)
        pump(lambda:e.desk.prepared is not None)
        pump(lambda:e.cursor==1 and e.loaded and e.pos>.05)
        assert out['trackOffset']==0
        go('restore');pump(lambda:e.cursor==0 and e.loaded and e.paused)
        go('diagnostic');assert str(e.home) not in (e.home/'diagnostic.json').read_text()
        with patch('feeds.socket.getaddrinfo',return_value=[(0,0,0,0,('8.8.8.8',443))]):
            assert len(feeds.parse_feed(b'<rss><channel><item><title>A</title><enclosure url="https://example.org/test.mp3"/></item></channel></rss>'))==1
        go("extension",json.dumps(dict(name='Fixture',permissions=['feed.read'],url='https://example.org/rss',version=1)))
        go('allow');assert e.desk.db['extension']['host']=='example.org'
        go('disable');assert 'extension' not in e.desk.db
        try:feeds.manifest(json.dumps(dict(name='Test',url='file:///test',permissions=['file.read'],version=1)))
        except ValueError:pass
        else:raise AssertionError()
        print('workspace, cards, restore, offset, DSP bypass, local playlist handoff and RSS OK')
    finally:
        e.stop();e.pool.shutdown();e.thumbpool.shutdown()
