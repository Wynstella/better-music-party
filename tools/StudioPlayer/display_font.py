import sys
from pathlib import Path
bench=Path(sys.argv[1]);sys.path.insert(0,str(bench/'fontlib'))
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
f=TTFont(Path(__file__).resolve().parents[2]/'music-party/public/fonts/BodoniModaVF.ttf')
print([(a.axisTag,a.minValue,a.maxValue) for a in f['fvar'].axes])
f=instantiateVariableFont(f,{a.axisTag: min(a.maxValue, 800 if a.axisTag=='wght' else 26) for a in f['fvar'].axes})
for rec in f['name'].names:
 if rec.nameID in (1,2,4,6,16,17):
  rec.string={1:'Solo Display',2:'Bold',4:'Solo Display Bold',6:'SoloDisplay-Bold',16:'Solo Display',17:'Bold'}[rec.nameID].encode(rec.getEncoding())
f.save(bench/'SoloDisplay.ttf')

