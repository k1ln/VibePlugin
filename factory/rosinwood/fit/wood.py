import sys; WS=sys.argv[1:]; import tone,json,subprocess,glob,numpy as np,data,targets,space,phrases,env,os; from data import SR; from concurrent.futures import ThreadPoolExecutor,ProcessPoolExecutor
"""level of single overtones that fall in narrow bands, against the whole note: recorded dry notes minus ours"""
BB=[250,300,350,400,450,500,550,630,710,800,1000,1300]
def model(who,keys,w):
    J=[dict(who=who,midi=k,vel=v,style=0 if l else 4) for k,v,l in keys]; b=subprocess.run(['node',tone.HERE+'/section.mjs',w],input=json.dumps(J).encode(),capture_output=True,check=True).stdout; X=np.frombuffer(b,np.float32).astype(float).reshape(len(J),2,-1); return np.array([tone.over(x.T if l else data.trim(x.T),k,l) for x,(k,v,l) in zip(X,keys)])
def rec(r):
    x=targets.onset(targets._decoded(r['path'],tuple(r.get('seg',())),10**7),r['sid']); return (r['midi'],.6,True,tone.over(x,r['midi']+r['cents']/100,True)) if len(x)>SR else None
def show(n,keys,R,M):
    f=np.array([440*2**((k[0]-69)/12)*np.arange(1,tone.NH+1) for k in keys]); d=R-M; ok=np.isfinite(d)&(np.maximum(R,M)>-30); print('%-28s'%n,' '.join('%5.1f'%np.median(d[ok&(f>=a)&(f<b)]) if (ok&(f>=a)&(f<b)).sum()>2 else '   . ' for a,b in zip(BB,BB[1:])))
if __name__=='__main__':
    print(' '*28,' '.join('%5d'%b for b in BB[:-1]))
    for name,who,l,s in tone.SETS[:3]:
        with ProcessPoolExecutor(8) as ex: rows=list(ex.map(tone.load,[(p,True) for p in sorted(glob.glob(tone.A+l))]+[(p,False) for p in sorted(glob.glob(tone.A+s))],chunksize=6))
        keys=sorted({r[:3] for r in rows}); R=np.array([np.nanmedian([r[3] for r in rows if r[:3]==k],0) for k in keys])
        for w in WS: show(name+' '+os.path.basename(w)[:14],keys,R,model(who,keys,w))
    recs=[r for r in targets.load_all() if space.STYLES[r['sid']]=='Sustain' and 55<=r['midi']<=96]
    with ProcessPoolExecutor(8) as ex: rows=list(ex.map(rec,recs,chunksize=8))
    rows=[r for r in rows if r is not None]; keys=sorted({r[:3] for r in rows}); R=np.array([np.nanmedian([r[3] for r in rows if r[:3]==k],0) for k in keys])
    for w in WS: show('solo violin '+os.path.basename(w)[:14],keys,R,model(1,keys,w))
