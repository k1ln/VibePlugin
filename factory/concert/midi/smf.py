import struct
def read_full(b):
    """division, [(track name, [(tick, kind, channel, a, b)])], [(tick, microseconds per quarter)]"""
    assert b[:4]==b'MThd'
    div=struct.unpack('>H',b[12:14])[0]; at=8+struct.unpack('>I',b[4:8])[0]
    tracks=[]; tempi=[]
    while at+8<=len(b):
        n=struct.unpack('>I',b[at+4:at+8])[0]
        if b[at:at+4]==b'MTrk':
            i=at+8; end=min(len(b),i+n); tick=0; status=0; ev=[]; name=''
            def var():
                nonlocal i
                v=0
                while True:
                    c=b[i]; i+=1; v=v*128+(c&127)
                    if not c&128 or i>=end: return v
            while i<end:
                tick+=var(); c=b[i]
                if c&128: i+=1
                else: c=status
                if c==0xff:
                    t=b[i]; i+=1; L=var()
                    if t==0x51 and L==3: tempi.append((tick,int.from_bytes(b[i:i+3],'big')))
                    elif t in(3,4) and not name: name=b[i:i+L].decode('latin1').strip('\0 ')
                    i+=L
                elif c in(0xf0,0xf7): L=var(); i+=L
                else:
                    status=c; k=c&0xf0; a=b[i]; i+=1; d=0
                    if k not in(0xc0,0xd0): d=b[i]; i+=1
                    ev.append((tick,k,c&15,a,d))
            tracks.append((name,ev))
        at+=8+n
    return div, tracks, sorted(tempi)


def read(b):
    """[(track name, events)], and a function from tick to seconds."""
    import bisect
    div, tracks, tempi = read_full(b)
    if not tempi or tempi[0][0] > 0:
        tempi.insert(0, (0, 500000))
    times = [0.0]
    for j in range(1, len(tempi)):
        times.append(times[-1] + (tempi[j][0] - tempi[j - 1][0]) * tempi[j - 1][1] / 1e6 / div)

    def seconds(tick):
        j = bisect.bisect_right(tempi, (tick, 1 << 30)) - 1
        return times[j] + (tick - tempi[j][0]) * tempi[j][1] / 1e6 / div
    return tracks, seconds
