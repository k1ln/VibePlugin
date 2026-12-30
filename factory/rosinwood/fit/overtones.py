"""The overtones of a violin alone against real solo recordings, by frequency: where is the model's wood too loud or too soft?

    python3 fit/overtones.py save real_1.npy recording.wav          # once for each recording, and once for the model (the same notes are not needed)
    python3 fit/overtones.py cmp real_ model.npy [more.npy ...]     # dB against the middle of the recordings, in eighths of an octave

Every note from G4 to B5 gives the level of its first twelve overtones; a pitch and overtone is compared where at least three recordings have it.
"""
import sys, env, numpy as np,data,many
SR=44100;W=4096;w=np.hanning(W);F=np.fft.rfftfreq(W,1/SR)
def study(f,t1=130,t0=0):
    x=data.load(f); x=x.mean(1) if x.ndim==2 else x; x=x[int(t0*SR):int(t1*SR)]; p,ap=many.track(x,240); o=[]
    for a,b,q in many.notes(p,ap):
        i0,i1=int((a/100+.05)*SR),int((b/100-.01)*SR)
        if b-a<16 or i1-i0<W or not 66<q<83: continue
        f0=440*2**((q-69)/12); P=np.mean([np.abs(np.fft.rfft(x[i:i+W]*w))**2 for i in range(i0,i1-W+1,1024)],0); h=np.array([P[abs(F-f0*n)<25+.02*f0*n].sum() for n in range(1,13)]); h=10*np.log10(h/h.sum()+1e-9)
        o+=[[q,n+1,f0*(n+1),h[n]] for n in range(12)]
    return np.array(o)
if __name__=='__main__':
    if sys.argv[1]=='save': np.save(sys.argv[2],study(sys.argv[3]))
    else:
        C=1000*2**(np.arange(-6,20)/8); from collections import defaultdict
        def prof(o): # by key and overtone
            d=defaultdict(list)
            for q,n,f,h in o: d[(round(q),int(n))].append((f,h))
            return {k:np.median(v,0) for k,v in d.items()}
        import glob; R=[prof(np.load(f)) for f in glob.glob(sys.argv[2]+'*.npy')]; print('Hz      ',' '.join('%5d'%c for c in C))
        for m in sys.argv[3:]:
            M=prof(np.load(m)); e=defaultdict(list)
            for k,(f,h) in M.items():
                r=[p[k][1] for p in R if k in p]
                if len(r)>=3: e[int(round(8*np.log2(f/1000)))+6].append(h-np.median(r))
            print('%-9s'%m.split('/')[-1][:-4],' '.join('%5.1f'%np.mean(e[i]) if len(e[i])>1 else '  -  ' for i in range(len(C))))
