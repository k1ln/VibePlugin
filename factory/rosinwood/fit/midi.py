import struct
def read(path):
    d=open(path,'rb').read(); fmt,n,div=struct.unpack('>HHH',d[8:14]); at=14; out=[]
    for k in range(n):
        L=struct.unpack('>I',d[at+4:at+8])[0]; p=at+8; end=p+L; at=end; t=0; run=0; name=''; notes=[]; on={}
        def var(p):
            v=0
            while True:
                b=d[p]; p+=1; v=v<<7|b&127
                if b<128: return v,p
        while p<end:
            dt,p=var(p); t+=dt; s=d[p]
            if s&128: p+=1; run=s
            else: s=run
            if s==255:
                ty=d[p]; l,p=var(p+1); 
                if ty==3: name=d[p:p+l].decode('latin1')
                p+=l
            elif s in(240,247): l,p=var(p); p+=l
            else:
                h=s>>4; a=d[p]
                if h in(12,13): p+=1
                else:
                    b=d[p+1]; p+=2
                    if h==9 and b: on.setdefault(a,[]).append((t,b))
                    elif h in(8,9) and on.get(a): u=on[a].pop(0); notes.append((u[0],t,a,u[1]))
        out.append((name,sorted(notes)))
    return div,out
