import sys
import env, numpy as np, data, phrases
from harmonics import partials, DYN
SR=44100; W=sys.argv[1] if len(sys.argv)>1 else None
DY=dict(DYN,v1=.3,v2=.8)
ED=[170,210,250,320,400,500,630,800,1000,1250,1600,2000,2500,3150,4000,5000,6300,8000]
recs=[r for r in data.index() if 55<=r['midi']<=80 and r['dyn'] in DY and ((r['set']=='A' and r['style'] in('sus','trem')) or (r['set']=='B' and r['style']=='arco-normal' and r['take'] in('1','15')))]
Y=phrases.play([dict(events=[[0,1,r['midi'],DY[r['dyn']]]],dur=1.8,params={0:3 if r['style']=='trem' else 0,'violin': int(r['set']=='B')}) for r in recs],W)
def string(m): return 'GDAE'[0 if m<62 else 1 if m<69 else 2 if m<76 else 3]
def bandpow(p,f0):
    f=f0*np.arange(1,len(p)+1); i=np.digitize(f,ED)-1; o=np.full(len(ED)-1,np.nan)
    for b in range(len(o)):
        if (i==b).any(): o[b]=10*np.log10((10**(p[i==b]/10)).sum())
    return o
E={}
for r,y in zip(recs,Y):
    x=data.audio(r,stereo=True); n=len(x); x=x[int(.25*n):int(.75*n)][:2*SR]; g,a=data.f0_track(x if x.ndim==1 else x.mean(1),data.hz(r['midi']))
    f0=float(np.median(g[a<.3])) if (a<.3).any() else data.hz(r['midi']); k=int(9000/f0)
    E.setdefault((r['set'],string(r['midi']),r['midi']),[]).append(bandpow(partials(y[SR//2:],data.hz(r['midi']),k),f0)-bandpow(partials(x,f0,k),f0))
if __name__=='__main__':
    print('model minus recording, dB'+' '*9+' '.join(f'{a:4d}' for a in ED[:-1]))
    for s in 'AB':
        for st in 'GDAE':
            v=[np.nanmean(q,0) for (a,b,m),q in E.items() if a==s and b==st]
            if not v: continue
            v=np.array(v); mu=np.nanmean(v,0); print(f"violin {s} string {st} ({len(v):2d} notes)  "+' '.join('   .' if np.isnan(q) else f'{q:4.0f}' for q in mu)+f"  size {np.nanmean(abs(v)):.1f}, all but this note's mean removed: "+f"{np.nanmean([np.nanmean(abs(v[i]-np.nanmean(np.delete(v,i,0),0))) for i in range(len(v))]):.1f}")
