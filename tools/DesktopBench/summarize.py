import json, statistics as st
from pathlib import Path
rows=[json.loads(x) for x in Path('results.jsonl').read_text().splitlines()]
assert len(rows)==15 and all(r["minimized"] and r["bg"] and r["fg"] for r in rows)
for mode,key in [('full','cs'),('full','tauri'),('small','cs'),('small','tauri'),('small','rust')]:
    group=[r for r in rows if r['mode']==mode and r['key']==key]
    assert len(group)==3
    for r in group:
        if mode=='full':
            s=r["stats"]
            assert s["windows"]==4 and s["end"]-s["begin"]>7.5 and s["viewport"]==[960,600,1.5]
        else:
            assert r["mpv"][1]-r["mpv"][0]>5 and r["nframes"]>420
    def med(values):
        return '—' if None in values else str(st.median(values))
    name={'cs':'C# + WebView2','tauri':'Tauri + WebView2','rust':'Rust + GDI'}[key]
    print('|','完整' if mode=='full' else '轻量','|',name,'|',
          ' | '.join([med([r['ready'] for r in group])] +
          [med([r[stage][field] for r in group]) for stage in ('fg','bg') for field in ('private','cpu','gpu')] +
          [med([r['p95'] for r in group]),med([r['long'] for r in group])]),'|')
    print('<!-- times',[r["ready"] for r in group],'frames',[r["nframes"] for r in group],'-->')

