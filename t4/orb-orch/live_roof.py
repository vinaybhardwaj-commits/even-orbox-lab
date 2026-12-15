import sys,os,time,json,subprocess,datetime as dt,re
sys.path.insert(0,os.path.expanduser('~/wt/ot3-micq/tools/ot-micq'))
import numpy as np
from micq_audio import labcap_buffer, write_flac, SR
from micq_engines import Asr, gpu_lock
import io,wave
def wav_bytes(x,sr=16000):
    b=io.BytesIO(); w=wave.open(b,'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr); w.writeframes((np.clip(x,-1,1)*32767).astype('<i2').tobytes()); w.close(); return b.getvalue()
W=int(sys.argv[1]) if len(sys.argv)>1 else 600
H=os.path.expanduser('~'); LC=H+'/eta-data/ot3-labcap'
roles=['o3-mic2','pi-cond','pi-diag','pi-down']
import glob
def last(r):
    fs=sorted(glob.glob(f'{LC}/{r}/*/*.flac')); b=os.path.basename(fs[-1])[:-5]
    return dt.datetime.strptime(b,'%Y%m%dT%H%M%SZ').replace(tzinfo=dt.timezone.utc).timestamp()+60
t1=min(last(r) for r in roles); t1=min(t1,time.time()-30); t0=t1-W
if os.environ.get('T0'): t0=dt.datetime.fromisoformat(os.environ['T0']+'+05:30').timestamp(); t1=t0+W
now=time.time(); back=int((now-t0)*SR)*2
raw=subprocess.run(['ssh','-n','-o','BatchMode=yes','orbox3',f'sudo -n tail -c {back} /var/lib/room-recorder/tape/tape.pcm'],capture_output=True,stdin=subprocess.DEVNULL,timeout=120).stdout
roof=np.frombuffer(raw[:W*SR*2],dtype='<i2').astype(np.float32)/32768
out=f"{H}/eta-data/ot3-live/{dt.datetime.fromtimestamp(t0+19800,dt.timezone.utc).strftime('%Y%m%dT%H%M')}IST"
os.makedirs(out,exist_ok=True)
bufs={'roof':roof}
for r in roles: bufs[r]=labcap_buffer(LC,r,t0,t1)[0]
import torch
from silero_vad import load_silero_vad,get_speech_timestamps
vad=load_silero_vad()
asr=Asr(); res={'t0_ist':dt.datetime.fromtimestamp(t0+19800,dt.timezone.utc).strftime('%H:%M:%S'),'W':W,'mics':{}}
texts={}
for m,x in bufs.items():
    open(f'{out}/{m}.wav','wb').write(wav_bytes(x))
    rms=20*np.log10(np.sqrt(np.mean(x**2))+1e-9)
    fr=x[:len(x)//SR*SR].reshape(-1,SR); fdb=20*np.log10(np.sqrt((fr**2).mean(1))+1e-9)
    t=torch.from_numpy(x)
    s5=sum(d['end']-d['start'] for d in get_speech_timestamps(t,vad,threshold=0.5,sampling_rate=SR))/SR
    s2=sum(d['end']-d['start'] for d in get_speech_timestamps(t,vad,threshold=0.2,sampling_rate=SR))/SR
    tx=[]
    with gpu_lock(600):
        for i in range(0,len(x),30*SR):
            seg=x[i:i+30*SR]
            if len(seg)<5*SR: continue
            a=asr.whisper(wav_bytes(seg)); tx.append(a)
    texts[m]=[set(re.findall(r"[\w']+",(a.get('text') or '').lower())) for a in tx]
    wc=sum(len(re.findall(r"[\w']+",a.get('text') or '')) for a in tx)
    lp=[a['avg_logprob'] for a in tx if a.get('avg_logprob') is not None]
    res['mics'][m]=dict(rms_db=round(float(rms),1),floor_p10_db=round(float(np.percentile(fdb,10)),1),p90_db=round(float(np.percentile(fdb,90)),1),speech05_s=round(s5),speech02_s=round(s2),whisper_words=wc,avg_logprob=round(float(np.mean(lp)),2) if lp else None,sample=' | '.join((a.get('text') or '')[:90] for a in tx[:20] if a.get('text'))[:700])
for m in texts:
    c=0
    for i,ws in enumerate(texts[m]):
        oth=set().union(*[texts[o][i] for o in texts if o!=m and i<len(texts[o])])
        c+=len([w for w in ws if w in oth and len(w)>2])
    res['mics'][m]['confirmed_words']=c
json.dump(res,open(f'{out}/result.json','w'),indent=1,ensure_ascii=False)
print(out)
