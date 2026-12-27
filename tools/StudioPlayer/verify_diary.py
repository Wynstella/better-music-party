"""Offline checks using only temporary files."""
import sys,tempfile
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path("lib").resolve()))
import features

with tempfile.TemporaryDirectory() as tmp:
    f=Path(tmp)/'listens.json'
    d=features.Diary(f)
    song=dict(id='l0',name='Track',artist='Artist')
    with patch.object(features.time,'monotonic',side_effect=[0,.5,1,1.5,2,2.5,3]):
        for pos,paused in [(0,False),(.5,False),(180,False),(181,True),(182,True),(183,False),(183.5,False)]:
            d.tick(song,pos,paused)
    d.save()
    for period in ('month','year','all'):
        report=features.Diary(f).report(period)
        assert report['total']==1 and report['heat'][-1]==1 and len(report['heat'])==112
        assert report['unique']==1 and report['days']==1
print("Diary, seek, pause, calendar and persistence OK")

