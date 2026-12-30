"""How many notes of a violin part are hollow, like a clarinet's: one of the first four overtones 9 dB or more weaker than real violins have it.

    python3 fit/holes.py part.f32 [...]      # mono, with part.f32.json: [[on, off, key, loudness], ...]
"""
import sys,json,re,env,numpy as np,lone,glob,os,data,metric
root=str(data.ROOT)+"/audio/"; A=[(p,data.midi_of(q[1])) for p in glob.glob(root+"Strings_2/violin/*_arco-normal.mp3") if (q:=re.match(r"violin_([A-G]s?\d)_(1|15)_(piano|mezzo-piano|mezzo-forte|forte)_",os.path.basename(p)))]
if __name__=='__main__':
    R=lone.sampled(A); SR=44100
    # how often do real single notes have such a hole against the middle of the real ones?
    h=n=0
    for a in A:
        k,o=lone.one(a)
        if o is None or not 69<=k<=84: continue
        n+=1; h+=(R[k]-o)[:4].max()>9
    print('real single notes: %d of %d with a hole (%.0f %%)'%(h,n,100*h/n))
    for f in sys.argv[1:]:
        x=np.fromfile(f,np.float32).astype(float); h=n=0; m=[]
        for on,off,k,v in json.load(open(f+'.json')):
            if off-on<.28 or k not in R: continue
            o=lone.overtones(x[int((on+.06)*SR):int((off-.02)*SR)],k)
            if o is None: continue
            d=R[k]-o; n+=1; h+=d[:4].max()>9; m.append(np.median(abs(d[:8])))
        print(f.split('/')[-1],'%d of %d notes with a hole (%.0f %%), typical miss %.1f dB, %.1f LUFS'%(h,n,100*h/n,np.median(m),metric.lufs(np.stack([x,x],1))))
