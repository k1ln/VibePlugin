import sys
import env, numpy as np, data, phrases
from scipy.signal import butter,sosfiltfilt,hilbert
from harmonics import DYN
SR=44100; W = sys.argv[1] if len(sys.argv)>1 else None
def lines(x,f0,K):
    """level of each harmonic in dB and pitch in cents, 200 times a second, following the pitch"""
    x=x if x.ndim==1 else x[:,0]; H=[]
    t=np.arange(len(x))/SR
    # pitch from harmonics 1-3 around f0
    num=den=0
    for k in (1,2,3):
        a=hilbert(sosfiltfilt(butter(2,[k*f0*.8 if k==1 else (k-.3)*f0,(k+.3)*f0],'band',fs=SR,output='sos'),x)); p=abs(a)**2
        num=num+np.gradient(np.unwrap(np.angle(a)))*SR/2/np.pi/k*p; den=den+p
    n=np.ones(400)/400; f=np.convolve(num,n,'same')/np.convolve(den,n,'same'); f=np.clip(f,f0*.94,f0*1.06); ph=2*np.pi*np.cumsum(f)/SR
    lp=butter(2,min(40,f0*.2),fs=SR,output='sos')
    for k in range(1,K+1): H.append(20*np.log10(2*abs(sosfiltfilt(lp,x*np.exp(-1j*k*ph)))+1e-9)[::220])
    return np.array(H),1200*np.log2(f/f0)[::220]
def stats(x,f0):
    K=int(min(24,9000/f0)); H,c=lines(x,f0,K); H=H[:,20:-20]; c=c[20:-20]; tot=10*np.log10((10**(H/10)).sum(0))
    n=60; hp=lambda v:v-np.convolve(np.pad(v,(n//2,n//2),'edge'),np.ones(n)/n,'valid')[:len(v)]
    D=np.array([hp(h) for h in H]); lvl=H.mean(1); on=lvl>lvl.max()-40
    slow=np.array([h for h in H]); fast=np.array([np.std(np.diff(h[::4])) for h in H])
    lo=on&(np.arange(1,K+1)*f0<2000); hi=on&(np.arange(1,K+1)*f0>=2000)
    c2=np.corrcoef(D[on]) if on.sum()>2 else np.eye(2)
    return [np.std(hp(tot)),np.std(tot),np.median(D[lo].std(1)),np.median(D[hi].std(1)) if hi.any() else np.nan,np.median(fast[lo]),np.median(fast[hi]) if hi.any() else np.nan,np.median(c2[np.triu_indices(len(c2),1)]),np.std(c)]
if __name__=='__main__':
    recs=[r for r in data.index() if 55<=r['midi']<=86 and r['dyn'] in DYN and ((r['set']=='A' and r['style']=='sus') or (r['set']=='B' and r['style'] in('arco-normal','non-vibrato') and (r['style']!='arco-normal' or r['take']=='15')))]
    Y=phrases.play([dict(events=[[0,1,r['midi'],DYN[r['dyn']]]],dur=2.3,params={0:1 if r['style']=='non-vibrato' else 0,'violin': int(r['set']=='B'),12:.5}) for r in recs],W)
    print(' '*34+'whole note: quick slow | each harmonic <2k  >2k | in 20 ms <2k  >2k | move together | pitch cents')
    G={}
    for r,y in zip(recs,Y):
        x=data.audio(r,stereo=True)
        if len(x)<1.4*SR: continue
        x0=x if x.ndim==1 else x[:,0]; g,a=data.f0_track(x0[int(.4*SR):int(1.2*SR)],data.hz(r['midi'])); f0=float(np.median(g)); e=min(len(x),int(2.2*SR))
        G.setdefault((r['set'],r['style'],'low' if r['midi']<69 else 'high'),[]).append((stats(x[int(.3*SR):int(.92*e)],f0),stats(y[int(.3*SR):int(.92*e)],data.hz(r['midi']))))
    for k,v in sorted(G.items()):
        for i,n in ((0,'recorded'),(1,'model')): q=np.nanmedian([a[i] for a in v],0); print(f"{' '.join(k):22s}{n:9s}n={len(v):2d}"+'            %4.1f %4.1f |                %4.1f %4.1f |      %4.1f %4.1f |      %5.2f    | %4.0f'%tuple(q))
