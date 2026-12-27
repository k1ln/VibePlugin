#!/usr/bin/env python3
# Downloads the works of works.txt from the Mutopia Project, with their licences.
#   git clone --depth 1 https://github.com/MutopiaProject/MutopiaProject mutopia      (for the headers)
#   python3 -I factory/concert/midi/fetch.py factory/concert/midi/works.txt mutopia <download folder> mutopia.json
#   (mutopia.json: python3 -I factory/concert/midi/catalogue.py mutopia mutopia.json)
import os,sys,json,time,glob,io,zipfile,urllib.request,urllib.parse,re
work, repo, out = sys.argv[1], sys.argv[2], sys.argv[3]
index={x['dir']:x for x in json.load(open(sys.argv[4]))}
base='https://www.mutopiaproject.org/ftp/'
def get(url):
    try:
        with urllib.request.urlopen(urllib.request.Request(url,headers={'User-Agent':'midi-fetch/1.0'}),timeout=40) as r:
            return r.read(6_000_000)
    except Exception: return None
def natural(s): return [int(t) if t.isdigit() else t for t in re.split(r'(\d+)',s.lower())]
result=[]; 
for n,line in enumerate(open(work)):
    composer,title,group,dirs=line.rstrip('\n').split('|')
    movements=[]; ok=True
    for d in dirs.split():
        folder=os.path.join(repo,'ftp',d)
        if not os.path.isdir(folder): ok=False; print('NO DIR',d); break
        stems=[os.path.basename(d)]+[f[:-3] for f in os.listdir(folder) if f.endswith('.ly')]+[f[:-4] for f in os.listdir(folder) if f.endswith('-lys')]
        files=None
        for s in dict.fromkeys(stems):
            q=urllib.parse.quote(f'{d}/{s}')
            b=get(base+q+'.mid'); time.sleep(0.2)
            if b and b[:4]==b'MThd': files=[b]; inner=[s+'.mid']; break
            z=get(base+q+'-mids.zip'); time.sleep(0.2)
            if z and z[:2]==b'PK':
                zf=zipfile.ZipFile(io.BytesIO(z))
                names=sorted([i.filename for i in zf.infolist() if i.filename.lower().endswith(('.mid','.midi')) and i.file_size<5_000_000],key=natural)[:40]
                inner=names; files=[zf.read(x) for x in names]
                files=[f for f in files if f[:4]==b'MThd']
                if files: break
        if not files: ok=False; print('NO MIDI',d); break
        meta=index.get(d) or next((v for k,v in index.items() if d.startswith(k+'/') or k.startswith(d+'/')),None)
        if not meta: ok=False; print('NO META',d); break
        paths=[]
        for i,b in enumerate(files):
            p=f'{n:03d}_{len(movements)}_{i}.mid'; open(os.path.join(out,p),'wb').write(b); paths.append(p)
        movements.append({'names':inner,'dir':d,'files':paths,'license':meta.get('license') or meta.get('mutopialicense') or meta.get('mutopiacopyright') or meta.get('copyright'),
                          'maintainer':meta.get('maintainer'),'instrument':meta.get('mutopiainstrument') or meta.get('instrument'),'footer':meta.get('footer')})
    if ok: result.append({'n':n,'composer':composer,'title':title,'group':group,'movements':movements}); print('ok',n,title)
    sys.stdout.flush()
    json.dump(result,open(os.path.join(out,'works.json'),'w'),indent=1)
print(len(result))
