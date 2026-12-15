"""LISTEN-1 step 4: local diarizer (127.0.0.1:8001) speaker count per B segment -> key/B-DIAR.tsv. Counts only. Usage: diarize_b.py OUTROOT KEYDIR"""
import json, os, sys, urllib.request, uuid, glob
O, K = sys.argv[1], sys.argv[2]
def post(path):
    b = uuid.uuid4().hex; parts = []
    for k, v in (("encounter_id", "listen1-" + os.path.basename(path)), ("clinician_centroids", "[]"), ("manual_relabels", "[]")):
        parts.append(f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    parts.append(f'--{b}\r\nContent-Disposition: form-data; name="audio"; filename="audio.wav"\r\nContent-Type: audio/wav\r\n\r\n'.encode() + open(path, "rb").read() + b"\r\n")
    parts.append(f"--{b}--\r\n".encode())
    rq = urllib.request.Request("http://127.0.0.1:8001/diarize", b"".join(parts), {"Content-Type": f"multipart/form-data; boundary={b}"})
    return json.load(urllib.request.urlopen(rq, timeout=900))
out = open(f'{K}/B-DIAR.tsv', 'w'); out.write('label\tn_speakers\tn_turns\terr\n')
for p in sorted(glob.glob(f'{O}/wavs/B*.wav')):
    l = os.path.basename(p)[:-4]
    try: j = post(p); out.write(f"{l}\t{len(j['speakers'])}\t{len(j['transcript_segments'])}\t\n")
    except Exception as e: out.write(f"{l}\t\t\t{type(e).__name__}\n")
    out.flush()
out.close(); os.chmod(f'{K}/B-DIAR.tsv', 0o600)
