#!/usr/bin/env python3
"""Cut the 60 one-minute clips. Usage: cut-clips.py <worker 0|1> (each worker takes every second source part, so at most 2 Drive fetches run at once).
Fetch: whole-part sequential GET via the Mini rclone server, piped to t4. Temp copy deleted after the cuts. Keeps 30 GB free."""
import json, os, shutil, subprocess, sys, time, urllib.parse
NP = os.path.expanduser('~/eta-data/orbox-staging/film/note-pilot'); S2 = NP + '/surgeon2'; KEEP = 30 * 2**30
plan = json.load(open(S2 + '/plan.json')); w = int(sys.argv[1])
parts = sorted({(x['c'], x['part']) for x in plan})[w::2]
os.makedirs(S2 + '/clips', exist_ok=True); os.makedirs(S2 + '/tmp%d' % w, exist_ok=True)
def log(s): open(S2 + '/cut.log', 'a').write(time.strftime('%H:%M ') + s + '\n'); print(s, flush=True)
for c, p in parts:
    ws = [x for x in plan if x['c'] == c and x['part'] == p]
    if all(os.path.exists('%s/clips/%s.mp4' % (S2, x['id'])) for x in ws): continue
    size = ws[0]['size']; free = shutil.disk_usage(NP).free
    if free < KEEP + size: log('STOP %s p%d: free %.1f GB too low' % (c, p, free / 2**30)); sys.exit(6)
    local = '%s/tmp%d/%s_p%d.mov' % (S2, w, c, p)
    url = 'http://127.0.0.1:18765/' + urllib.parse.quote(ws[0]['path']).replace("'", '%27'); t0 = time.time()
    with open(local, 'wb') as fh:
        r = subprocess.run(['ssh', '-n', '-o', 'BatchMode=yes', 'mini', "curl -sS -f '%s'" % url], stdout=fh, stderr=subprocess.PIPE)
    got = os.path.getsize(local)
    if r.returncode != 0 or got != size:
        log('FAIL %s p%d rc=%d got %d of %d %s' % (c, p, r.returncode, got, size, r.stderr[-120:])); os.remove(local); sys.exit(7)
    log('%s p%d fetched %.2f GB %.1f MB/s' % (c, p, got / 2**30, got / (time.time() - t0) / 1e6))
    pd = float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', local], capture_output=True, text=True).stdout)
    for x in ws:
        out = '%s/clips/%s.mp4' % (S2, x['id'])
        lead_in = min(30, x['t_from']); lead_out = max(0, min(30, int(pd - (x['t_from'] + x['dur']))))
        subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-y', '-ss', str(x['t_from'] - lead_in), '-i', local, '-t', str(lead_in + x['dur'] + lead_out),
            '-vf', "scale=-2:'min(720,ih)'", '-c:v', 'libx264', '-preset', 'medium', '-crf', '27', '-maxrate', '800k', '-bufsize', '1600k', '-g', '25',
            '-pix_fmt', 'yuv420p', '-an', '-movflags', '+faststart', out + '.part.mp4'], check=True)
        os.rename(out + '.part.mp4', out)
        pr = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=avg_frame_rate:format=duration', '-of', 'json', out], capture_output=True, text=True)
        j = json.loads(pr.stdout); a, b = j['streams'][0]['avg_frame_rate'].split('/')
        json.dump({'id': x['id'], 'lead_in': lead_in, 'target': x['dur'], 'lead_out': lead_out, 'duration': float(j['format']['duration']), 'fps': float(a) / float(b)}, open(out[:-4] + '.meta.json', 'w'))
        log('  %s %.1f MB lead %d/%d' % (x['id'], os.path.getsize(out) / 1e6, lead_in, lead_out))
    os.remove(local); log('%s p%d temp deleted, free %.0f GB' % (c, p, shutil.disk_usage(NP).free / 2**30))
log('worker %d done' % w)
