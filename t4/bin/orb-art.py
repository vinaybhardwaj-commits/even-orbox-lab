import sys
a=[];c=[]
for line in sys.stdin.buffer.read().replace(b"\r",b"\n").split(b"\n"):
    if not line.startswith(b"OBX"): continue
    f=line.split(b"|")
    if len(f)<6: continue
    try: v=[int(x) for x in f[5].split(b"^") if x.strip().lstrip(b"-").isdigit()]
    except Exception: continue
    v=[x for x in v if x<32000]
    if b"MDC_PRESS_BLD_ART" in f[3]: a+=v
    elif b"MDC_PRESS_BLD_VEN_CENT" in f[3]: c+=v
if a:
    b=sorted(a); n=len(b); print("ART p95~%.0f p50~%.0f p05~%.0f min %.0f max %.0f n=%d"%(b[int(n*0.95)]*0.1,b[n//2]*0.1,b[int(n*0.05)]*0.1,b[0]*0.1,b[-1]*0.1,n))
else: print("ART none")
if c:
    b=sorted(c); print("CVP median %d min %d max %d"%(b[len(b)//2],b[0],b[-1]))
