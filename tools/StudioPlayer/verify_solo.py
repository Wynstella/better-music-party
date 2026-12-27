"""Local-only checks: no real accounts, executable launches or music writes."""
from pathlib import Path
import tempfile,sys
from unittest.mock import patch
sys.argv.append('--check')
import engine as e,desktop,timing
with tempfile.TemporaryDirectory() as tmp:
    d=Path(tmp)
    with patch.object(desktop,'PERSONAL',d/'profiles'),patch.object(desktop,'PACKAGE',d/'apps'),patch.object(desktop.subprocess,'Popen') as launch:
        for key in desktop.APPS.values():
            file=desktop.PACKAGE/key
            file.parent.mkdir(parents=True,exist_ok=True)
            file.touch()
        def profile(name):
            path=desktop.PERSONAL/name
            path.mkdir(parents=True)
            (path/'settings.json').touch()
        profile('41')
        assert not desktop.tools(42) and not desktop.tools(0) and len(desktop.tools(41))==3
        e.uid=41;e.emit=lambda **k:None
        e.route(('companion',e.login_id,'flow'),(41,'',''))
        assert not launch.called
        e.test=False
        e.route(('companion',e.login_id,'flow'),(42,'',''))
        e.route(('companion',e.login_id-1,'flow'),(41,'',''))
        assert not launch.called
        e.route(('companion',e.login_id,'flow'),(41,'',''))
        assert launch.call_count==1
        profile('42')
        assert not desktop.tools(41)
    source='[offset:200]\n[00:03.00]<00:03.00>A <00:03.20>B<00:03.60>'
    line=timing.merge(source,e.lyrics(source),[],[])[0]
    assert line[0]==2.8 and line[4][1][0]==3.0 and line[1]=='A B'
    source='[12000,2500](100,500,0)你(600,800,0)好'
    assert timing.merge(source,[],[],[])[0][0]==12.1
    source='[12000,2500](12100,500,0)你(12600,800,0)好'
    assert timing.merge(source,[],[],[])[0][4][1][0]==12.6
    rows=timing.merge('',[[1,'A'],[1.5,'B']],[[1.45,'甲']],[[1,'a']])
    assert rows==[[1,'A','','a'],[1.5,'B','甲']]
    path=d/'test.ttml'
    path.write_text('<tt xmlns="http://www.w3.org/ns/ttml"><body><p begin="0:03.00"><span begin="3s" end="3.5s">A</span> <span begin="3500ms" end="4s">B</span><span role="x-translation">例</span></p></body></tt>',encoding='utf8')
    row=timing.ttml(path)[0]
    assert row[:3]==[3,'A B','例'] and row[4][1][0]==3.5
    path.write_text('bad')
    assert not timing.ttml(path)
print('Host gating, stale identity, launcher mock, absolute/relative timing, offset, bilingual matching and TTML OK')
