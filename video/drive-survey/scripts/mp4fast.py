"""Fast frame fetch from an H.264 mov/mp4 on the Mini's rclone http server, no ffmpeg seek.
1) one ssh: read the top-level atoms and return the moov (index) bytes; 2) parse it here; 3) one ssh: range-read the keyframe samples
we want (a few hundred KB each); 4) rebuild Annex B and decode one frame locally with ffmpeg. Writes no file on the Mini."""
import base64, bisect, json, struct, subprocess, urllib.parse

PORT = 18765
SSH = ['ssh', '-n', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', 'mini']

class Unsupported(Exception): pass

MINI_WALK = r'''
import sys,json,urllib.request,struct
from concurrent.futures import ThreadPoolExecutor
a=json.loads(sys.argv[1]); u=a['url']; out=sys.stdout.buffer
def rng(off,n):
    r=urllib.request.Request(u,headers={'Range':'bytes=%d-%d'%(off,off+n-1)})
    return urllib.request.urlopen(r,timeout=120).read()
size=int(urllib.request.urlopen(urllib.request.Request(u,method='HEAD'),timeout=120).headers['Content-Length'])
K=1536*1024; KH=256*1024
with ThreadPoolExecutor(2) as ex:
    fh=ex.submit(rng,0,min(KH,size)); ft=ex.submit(rng,max(0,size-K),min(K,size))
    head=fh.result(); tail=ft.result()
moov=b''; seen=[]
# moov in the tail: find 'moov' whose size field runs exactly to the end of the file
tb=max(0,size-K); i=tail.find(b'moov')
while i>=4 and not moov:
    sz=struct.unpack('>I',tail[i-4:i])[0]
    if tb+i-4+sz==size and sz>8:
        st=i-4
        moov=tail[st+8:st+sz] if st+sz<=len(tail) else b''
        if not moov: moov=rng(tb+st+8,sz-8)
        seen.append('moov-at-end')
        break
    i=tail.find(b'moov',i+1)
if not moov:
    off=0
    for _ in range(40):
        if off>=size: break
        h=head[off:off+16] if off+16<=len(head) else rng(off,16)
        sz,typ=struct.unpack('>I4s',h[:8]); hdr=8
        if sz==1: sz=struct.unpack('>Q',h[8:16])[0]; hdr=16
        if sz==0: sz=size-off
        seen.append(typ.decode('latin1'))
        if typ==b'moov': moov=rng(off+hdr,sz-hdr); break
        off+=sz
out.write(struct.pack('>qq',size,len(moov))); out.write(moov); out.write(json.dumps(seen).encode())
'''
MINI_RANGES = r'''
import sys,json,urllib.request,urllib.error,struct
from concurrent.futures import ThreadPoolExecutor
a=json.loads(sys.argv[1]); u=a['url']; out=sys.stdout.buffer
def one(x):
    off,n=x
    for att in range(2):
        try:
            r=urllib.request.Request(u,headers={'Range':'bytes=%d-%d'%(off,off+n-1)})
            return urllib.request.urlopen(r,timeout=120).read()
        except urllib.error.HTTPError as e:
            sys.stderr.write('HTTP %d\n'%e.code)
            if e.code in (403,429,500,503): import time; time.sleep(3+3*att)
        except Exception as e:
            sys.stderr.write('ERR %s\n'%str(e)[:60])
    return b''
with ThreadPoolExecutor(min(12,max(1,len(a['ranges'])))) as ex:
    res=list(ex.map(one,a['ranges']))
for d in res:
    out.write(struct.pack('>q',len(d))); out.write(d)
'''

def _mini(script, arg, timeout):
    cmd = "python3 -c 'import base64;exec(base64.b64decode(\"%s\"))' '%s'" % (base64.b64encode(script.encode()).decode(), json.dumps(arg))
    p = subprocess.run(SSH + [cmd], capture_output=True, timeout=timeout)
    return p.stdout, p.stderr.decode(errors='replace')

def _boxes(b, s, e):
    while s + 8 <= e:
        sz, typ = struct.unpack('>I4s', b[s:s + 8]); hdr = 8
        if sz == 1: sz = struct.unpack('>Q', b[s + 8:s + 16])[0]; hdr = 16
        elif sz == 0: sz = e - s
        if sz < hdr: break
        yield typ, s + hdr, min(s + sz, e)
        s += sz

def _find(b, s, e, *path):
    for typ, ps, pe in _boxes(b, s, e):
        if typ == path[0].encode():
            return (ps, pe) if len(path) == 1 else _find(b, ps, pe, *path[1:])
    return None

class Idx:
    pass

def open_index(path):
    url = 'http://127.0.0.1:%d/%s' % (PORT, urllib.parse.quote(path))
    out, err = _mini(MINI_WALK, {'url': url}, 300)
    if len(out) < 16: raise Unsupported('walk failed: ' + err[-100:])
    size, ml = struct.unpack('>qq', out[:16]); b = out[16:16 + ml]
    if not b: raise Unsupported('no moov (atoms: %s)' % out[16 + ml:][:120])
    v = None; hasaudio = False; mvdur = None
    for typ, ps, pe in _boxes(b, 0, len(b)):
        if typ != b'trak': continue
        h = _find(b, ps, pe, 'mdia', 'hdlr')
        if not h: continue
        hand = b[h[0] + 8:h[0] + 12]
        if hand == b'soun': hasaudio = True
        if hand == b'vide' and v is None: v = (ps, pe)
    if not v: raise Unsupported('no video track')
    ps, pe = v
    I = Idx(); I.url = url; I.size = size; I.audio = hasaudio
    m = _find(b, ps, pe, 'mdia', 'mdhd'); ver = b[m[0]]
    if ver == 1: I.ts, dur = struct.unpack('>IQ', b[m[0] + 20:m[0] + 32])
    else: I.ts, dur = struct.unpack('>II', b[m[0] + 12:m[0] + 20])
    st = _find(b, ps, pe, 'mdia', 'minf', 'stbl'); sps_, spe_ = st
    d = _find(b, sps_, spe_, 'stsd'); es = d[0] + 8
    esz, etype = struct.unpack('>I4s', b[es:es + 8])
    if etype not in (b'avc1', b'avc3', b'hvc1', b'hev1'): raise Unsupported('codec ' + etype.decode('latin1'))
    I.w, I.h = struct.unpack('>HH', b[es + 32:es + 36])
    I.codec = 'hevc' if etype in (b'hvc1', b'hev1') else 'h264'
    if I.codec == 'hevc':
        av = _find(b, es + 86, es + esz, 'hvcC')
        if not av: raise Unsupported('no hvcC')
        a = b[av[0]:av[1]]; I.lensz = (a[21] & 3) + 1; o = 23; ps_list = []
        for _ in range(a[22]):
            nn = struct.unpack('>H', a[o + 1:o + 3])[0]; o += 3
            for _ in range(nn):
                n = struct.unpack('>H', a[o:o + 2])[0]; ps_list.append(a[o + 2:o + 2 + n]); o += 2 + n
    else:
      av = _find(b, es + 86, es + esz, 'avcC')
      if not av: raise Unsupported('no avcC')
      a = b[av[0]:av[1]]; I.lensz = (a[4] & 3) + 1; ns = a[5] & 31; o = 6; ps_list = []
      for _ in range(ns):
        n = struct.unpack('>H', a[o:o + 2])[0]; ps_list.append(a[o + 2:o + 2 + n]); o += 2 + n
      npp = a[o]; o += 1
      for _ in range(npp):
        n = struct.unpack('>H', a[o:o + 2])[0]; ps_list.append(a[o + 2:o + 2 + n]); o += 2 + n
    I.hdr = b''.join(b'\x00\x00\x00\x01' + x for x in ps_list)
    def tbl(name):
        r = _find(b, sps_, spe_, name); return None if not r else b[r[0]:r[1]]
    t = tbl('stts'); n = struct.unpack('>I', t[4:8])[0]
    I.stts = [struct.unpack('>II', t[8 + 8 * i:16 + 8 * i]) for i in range(n)]
    I.nsamp = sum(c for c, _ in I.stts)
    z = tbl('stsz'); ss, cnt = struct.unpack('>II', z[4:12])
    I.sizes = [ss] * cnt if ss else list(struct.unpack('>%dI' % cnt, z[12:12 + 4 * cnt]))
    z = tbl('stss')
    if z is None: raise Unsupported('no stss')
    n = struct.unpack('>I', z[4:8])[0]; I.sync = list(struct.unpack('>%dI' % n, z[8:8 + 4 * n]))
    z = tbl('stsc'); n = struct.unpack('>I', z[4:8])[0]
    runs = [struct.unpack('>III', z[8 + 12 * i:20 + 12 * i]) for i in range(n)]
    z = tbl('stco')
    if z is not None:
        n = struct.unpack('>I', z[4:8])[0]; I.chunks = list(struct.unpack('>%dI' % n, z[8:8 + 4 * n]))
    else:
        z = tbl('co64'); n = struct.unpack('>I', z[4:8])[0]; I.chunks = list(struct.unpack('>%dQ' % n, z[8:8 + 8 * n]))
    I.run_first_sample = []; I.runs = runs; fs = 0
    for i, (fc, spc, _) in enumerate(runs):
        I.run_first_sample.append(fs)
        nxt = runs[i + 1][0] if i + 1 < len(runs) else len(I.chunks) + 1
        fs += (nxt - fc) * spc
    I.duration_s = round(dur / I.ts, 1)
    tot = sum(c * dl for c, dl in I.stts)
    I.fps = round(I.nsamp * I.ts / tot, 2) if tot else None
    return I

def _sample_at_time(I, t):
    target = int(t * I.ts); s = 0; acc = 0
    for c, dl in I.stts:
        if target < acc + c * dl: return min(s + (target - acc) // dl, I.nsamp - 1)
        s += c; acc += c * dl
    return I.nsamp - 1

def _offset(I, s):
    r = bisect.bisect_right(I.run_first_sample, s) - 1
    fc, spc, _ = I.runs[r]; k = (s - I.run_first_sample[r]) // spc
    chunk = fc - 1 + k; first = I.run_first_sample[r] + k * spc
    return I.chunks[chunk] + sum(I.sizes[first:s])

def plan(I, t):
    s = _sample_at_time(I, t); j = bisect.bisect_right(I.sync, s + 1) - 1
    k = I.sync[max(j, 0)] - 1
    return k, _offset(I, k), I.sizes[k]

def _annexb(I, data):
    out = bytearray(I.hdr); o = 0; L = I.lensz
    while o + L <= len(data):
        n = int.from_bytes(data[o:o + L], 'big'); o += L
        if n <= 0 or o + n > len(data): break
        out += b'\x00\x00\x00\x01' + data[o:o + n]; o += n
    return bytes(out)

def _decode(annexb, codec='h264'):
    p = subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-f', codec, '-i', 'pipe:0', '-frames:v', '1', '-vf', 'scale=640:-2', '-an',
                        '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '4', '-'], input=annexb, capture_output=True, timeout=60)
    return p.stdout if p.stdout[:3] == b'\xff\xd8\xff' else None

def frames(I, times):
    """Returns [(t, jpeg bytes or None, error or '')] in the order of times. One ssh call for all ranges."""
    pl = [plan(I, t) for t in times]
    out, err = _mini(MINI_RANGES, {'url': I.url, 'ranges': [[off, n] for _, off, n in pl]}, 300)
    res = []; o = 0
    for t, (k, off, n) in zip(times, pl):
        if o + 8 > len(out): res.append((t, None, 'short reply ' + err[-80:])); continue
        ln = struct.unpack('>q', out[o:o + 8])[0]; o += 8; d = out[o:o + ln]; o += ln
        if ln != n: res.append((t, None, 'range %d of %d bytes %s' % (ln, n, err[-60:]))); continue
        j = _decode(_annexb(I, d), getattr(I, 'codec', 'h264'))
        res.append((t, j, '' if j else 'decode failed'))
    return res
