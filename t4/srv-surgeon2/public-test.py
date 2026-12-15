#!/usr/bin/env python3
"""Public-route test on a scratch copy (ports 43141/43142, proxy 43150). Never touches ~/.secrets or the live answers. Run with ~/venvs/mindray/bin/python."""
import json, os, shutil, subprocess, sys, time, urllib.request, urllib.error, http.client
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__)); NP = os.path.expanduser('~/eta-data/orbox-staging/film/note-pilot/surgeon2'); T = '/tmp/s2pub'
shutil.rmtree(T, ignore_errors=True); os.makedirs(T); os.symlink(NP + '/clips', T + '/clips'); shutil.copy(NP + '/data.json', T)
GF = T + '/gate.env'; PW = 'test-pass-1234'
env = {**os.environ, 'S2_DIR': T, 'PORT': '43141', 'HOST': '127.0.0.1', 'PUBLIC_PORT': '43142', 'GATE_FILE': GF}
logs = open(T + '/server.log', 'w'); procs = []
procs.append(subprocess.Popen(['node', HERE + '/server.mjs'], env=env, stdout=logs, stderr=logs)); procs.append(subprocess.Popen(['node', HERE + '/proxy.mjs', '43150', '43142'], stdout=logs, stderr=logs)); time.sleep(1.5)
res = []
def ok(n, c, x=''): res.append(bool(c)); print('PASS' if c else 'FAIL', n, x, flush=True)
def req(method, path, body=None, headers=None, port=43142):
    c = http.client.HTTPConnection('127.0.0.1', port, timeout=20); h = dict(headers or {}); 
    if body is not None: body = json.dumps(body).encode(); h['content-type'] = 'application/json'
    c.request(method, path, body, h); r = c.getresponse(); d = r.read(); out = (r.status, dict((k.lower(), v) for k, v in r.getheaders()), d); c.close(); return out
def raw(port, data, wait=0.4):
    import socket
    k = socket.create_connection(('127.0.0.1', port), timeout=5); k.sendall(data); time.sleep(wait)
    try: out = k.recv(4096)
    except Exception: out = b''
    k.close(); return out
def login(pw, xff='1.1.1.1'): return req('POST', '/login', {'password': pw}, {'x-forwarded-for': xff})
try:
    # 1 no hash file
    for m, pth, b in (('GET', '/', None), ('GET', '/app.js', None), ('GET', '/clip/1.mp4', None), ('GET', '/api/config', None), ('POST', '/answer', {'reviewer': 'x', 'clip_no': 1, 'step_choice': 'Cannot tell from this clip', 'ts': 't'})):
        s, h, d = req(m, pth, b); ok('no hash file: %s %s -> 503 not-open page' % (m, pth), s == 503 and b'This page is not open yet.' in d and b'"ops"' not in d and h.get('cache-control') == 'private, no-store')
    open(GF, 'w').write('')
    ok('empty hash file -> 503', req('GET', '/')[0] == 503)
    # 2 set password with the CLI
    r = subprocess.run(['node', HERE + '/set-password.mjs'], input=PW, text=True, capture_output=True, env=env)
    ok('set-password writes the file, mode 600, prints no password', r.returncode == 0 and PW not in r.stdout + r.stderr and oct(os.stat(GF).st_mode & 0o777) == '0o600' and PW not in open(GF).read(), r.stdout.strip())
    s, h, d = req('GET', '/'); ok('no cookie: / is the login page, 401', s == 401 and b'type="password"' in d and b'Type the password that you got from Dr Vinay Bhardwaj.' in d)
    for pth in ('/app.js', '/copy.json', '/api/config', '/progress?reviewer=a', '/clip/1.mp4', '/style.css'):
        ok('no cookie: %s -> 401' % pth, req('GET', pth)[0] == 401)
    ok('no cookie: POST /answer -> 401', req('POST', '/answer', {'reviewer': 'x', 'clip_no': 1, 'step_choice': 'Cannot tell from this clip', 'ts': 't'})[0] == 401)
    ok('forged cookie -> 401', req('GET', '/api/config', headers={'cookie': 's2gate=%d.%s' % (time.time() * 1000 + 1e9, 'A' * 43)})[0] == 401)
    # throttle on its own client address
    codes = [login('wrong', '2.2.2.2')[0] for _ in range(5)]; s6 = login('wrong', '2.2.2.2'); s7 = login(PW, '2.2.2.2')
    ok('5 wrong tries 401, 6th refused 429 with wait text, then even the right password refused', codes == [401] * 5 and s6[0] == 429 and b'Wait 10 minutes.' in s6[2] and b'The password is not correct. Try again.' in s6[2] and s7[0] == 429, '%s %s %s' % (codes, s6[0], s7[0]))
    s, h, d = login('wrong', '3.3.3.3'); ok('wrong password 401 with the error text', s == 401 and b'The password is not correct. Try again.' in d)
    s, h, d = login(PW, '4.4.4.4'); ck = h.get('set-cookie', ''); ok('right password -> 200 and cookie with HttpOnly, Secure, SameSite=Lax, Path=/, 30 days', s == 200 and all(x in ck for x in ('HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=2592000')), ck.split(';', 1)[1] if ';' in ck else ck)
    cookie = ck.split(';')[0]; H = {'cookie': cookie}
    s, h, d = req('GET', '/', headers=H); ok('cookie: page 200, no-store', s == 200 and b'<style>' in d and h['cache-control'] == 'private, no-store' and b'/app.js' not in d)
    cfg = json.loads(req('GET', '/api/config', headers=H)[2]); ok('cookie: api/config', len(cfg['clips']) == 60)
    s, h, d = req('GET', '/clip/1.mp4', headers={**H, 'range': 'bytes=0-1023'}); ok('cookie: clip range -> 206 with Content-Range', s == 206 and h['content-range'].startswith('bytes 0-1023/') and len(d) == 1024 and h['cache-control'] == 'private, no-store', h.get('content-range'))
    step = cfg['ops']['op1']['steps'][1]
    ok('cookie: answer saved', req('POST', '/answer', {'reviewer': 'Dr Pub', 'clip_no': 1, 'step_choice': step, 'comment': '', 'ts': 't'}, H)[0] == 200)
    ok('cookie: progress', json.loads(req('GET', '/progress?reviewer=Dr%20Pub', headers=H)[2])['answered'] == 1)
    ok('forged step still rejected behind the gate', req('POST', '/answer', {'reviewer': 'Dr Pub', 'clip_no': 1, 'step_choice': 'x', 'ts': 't'}, H)[0] == 400)
    ok('tailnet listener (43141) needs no cookie', req('GET', '/api/config', port=43141)[0] == 200 and req('GET', '/', port=43141)[0] == 200)
    ok('header does not open the gate (X-Forwarded-For / Host tricks)', req('GET', '/api/config', headers={'x-forwarded-for': '100.64.0.1', 'host': '100.86.4.104:43131'})[0] == 401)
    # 3 three address forms through the prefix-stripping proxy, with a real browser
    with sync_playwright() as p:
        b = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
        for form in ('/research/Surgery/', '/research/Surgery', 'ROOT'):
            origin = 'http://localhost:43150' if form != 'ROOT' else 'http://localhost:43141'; url = origin + (form if form != 'ROOT' else '/')
            ctx = b.new_context(viewport={'width': 1440, 'height': 900}); pg = ctx.new_page(); seen = []; pg.on('request', lambda r: seen.append(r.url)); pg.on('pageerror', lambda e: print('PAGEERROR', e))
            pg.goto(url)
            if form != 'ROOT':
                ok('%s: login page first' % form, pg.locator('input[type=password]').count() == 1)
                pg.fill('#pw', 'wrong-one'); pg.click('button[type=submit]'); pg.wait_for_selector('#err:not(:empty)'); ok('%s: wrong password shows error' % form, 'not correct' in pg.inner_text('#err'))
                pg.fill('#pw', PW); pg.click('button[type=submit]')
            pg.wait_for_selector('#name'); who = 'Dr ' + ('A' if form.endswith('/') else 'B' if form != 'ROOT' else 'C'); pg.fill('#name', who); pg.click('#b-start-name'); pg.wait_for_selector('#work:not([hidden])')
            pg.wait_for_function('document.getElementById("vid").readyState>=2', timeout=20000); ok('%s: clip plays' % form, pg.evaluate('vid.duration') > 90)
            pg.click('#b-play'); pg.wait_for_timeout(1500); t = pg.evaluate('vid.currentTime'); ok('%s: video advances' % form, t > 30.5, t)
            pg.locator('#steps label').nth(2).click(); pg.wait_for_function('document.getElementById("save-msg").textContent=="Saved."', timeout=10000)
            pg.reload(); pg.wait_for_selector('#work:not([hidden])'); pg.wait_for_timeout(700)
            ok('%s: resumes at clip 2 with 1 answered' % form, 'Clip 2 of 60' in pg.inner_text('#clip-line') and '1 of 60 answered' in pg.inner_text('#progress-line'), pg.inner_text('#clip-line'))
            pref = '/research/Surgery' if form != 'ROOT' else ''
            bad = [u for u in seen if not (u.startswith(origin + pref + '/') or u == origin + pref) and not u.startswith('data:') and not u.startswith('blob:')]
            ok('%s: every request stays under the prefix (%d requests)' % (form, len(seen)), not bad, bad[:3])
            ctx.close()
        b.close()
    rows = [json.loads(l) for l in open(T + '/answers.jsonl')]; ok('scratch answers written, window ids resolved', len(rows) >= 4 and all(r['window_id'].startswith('C') for r in rows))
    # bad requests to BOTH listeners: the process must stay up and both listeners must still answer
    bad = [b'GET //[ HTTP/1.1\r\nHost: x\r\n\r\n', b'GET /% HTTP/1.1\r\nHost: x\r\n\r\n', b'GET /%zz HTTP/1.1\r\nHost: x\r\n\r\n', b'GET /' + b'a' * 10000 + b' HTTP/1.1\r\nHost: x\r\n\r\n',
           b'GET / HTTP/1.1\r\nHost: [::bad\r\n\r\n', b'GARBAGE\r\n\r\n', b'\x00\xff\xfe\r\n\r\n', b'GET http://[ HTTP/1.1\r\nHost: x\r\n\r\n', b'GET * HTTP/1.1\r\nHost: x\r\n\r\n', b'POST /answer HTTP/1.1\r\nHost: x\r\nContent-Length: 5\r\n\r\n{bad']
    alive = True; first = []
    for port in (43141, 43142):
        for d in bad:
            o = raw(port, d); first.append((port, o.split(b'\r\n')[0][:20]))
            if procs[0].poll() is not None: alive = False
    ok('bad targets (//[ /% /%zz 10 kB path, bad Host, garbage, nul bytes, bad absolute form, short body) to both listeners: process still running', alive and procs[0].poll() is None)
    ok('//[ gets 400 on both listeners', raw(43141, bad[0]).startswith(b'HTTP/1.1 400') and raw(43142, bad[0]).startswith(b'HTTP/1.1 400'))
    ok('both listeners still answer after the bad requests (tailnet 200, gate 401)', req('GET', '/api/config', port=43141)[0] == 200 and req('GET', '/api/config')[0] == 401 and login(PW, '7.7.7.7')[0] == 200, str((req('GET', '/api/config', port=43141)[0], req('GET', '/api/config')[0], login(PW, '7.7.7.7')[0])))
    ok('416 reply carries Cache-Control private, no-store', req('GET', '/clip/1.mp4', headers={**H, 'range': 'bytes=999999999-'})[1].get('cache-control') == 'private, no-store')
    ok('cookie followed by junk is refused (anchored match)', req('GET', '/api/config', headers={'cookie': cookie + 'XYZ'})[0] == 401 and req('GET', '/api/config', headers={'cookie': cookie + '; other=1'})[0] == 200, str((req('GET', '/api/config', headers={'cookie': cookie + 'XYZ'})[0], req('GET', '/api/config', headers={'cookie': cookie + '; other=1'})[0])))
    # cookie dies when the hash changes
    subprocess.run(['node', HERE + '/set-password.mjs'], input='another-pass-5678', text=True, capture_output=True, env=env)
    ok('old cookie dies after the hash file changes', req('GET', '/api/config', headers=H)[0] == 401 and login(PW, '5.5.5.5')[0] == 401 and login('another-pass-5678', '6.6.6.6')[0] == 200)
    # global limit (fresh server so the count starts at zero); no header is trusted for it
    T2 = '/tmp/s2pub2'; shutil.rmtree(T2, ignore_errors=True); os.makedirs(T2); os.symlink(NP + '/clips', T2 + '/clips'); shutil.copy(NP + '/data.json', T2); env2 = {**env, 'S2_DIR': T2, 'PORT': '43144', 'PUBLIC_PORT': '43143'}; srv2 = subprocess.Popen(['node', HERE + '/server.mjs'], env=env2, stdout=logs, stderr=logs); procs.append(srv2); time.sleep(1.2)
    subprocess.run(['node', HERE + '/set-password.mjs'], input=PW, text=True, capture_output=True, env=env2)
    codes = [req('POST', '/login', {'password': 'wrong%d' % i}, {'x-forwarded-for': '10.1.%d.%d' % (i // 200, i % 200)}, port=43143)[0] for i in range(30)]
    ok('30 wrong passwords from 30 different clients are all answered 401', codes == [401] * 30, set(codes))
    s31 = req('POST', '/login', {'password': 'wrong'}, {'x-forwarded-for': '10.2.0.1'}, port=43143)
    ok('31st wrong from a new client: 429 with the wait text', s31[0] == 429 and b'The password is not correct. Try again. Wait 10 minutes.' in s31[2], s31[0])
    sr = req('POST', '/login', {'password': PW}, {'x-forwarded-for': '10.3.0.1'}, port=43143); ok('right password during the global wait is refused (429, no cookie)', sr[0] == 429 and 'set-cookie' not in sr[1])
    sn = req('POST', '/login', {'password': PW}, port=43143); ok('right password with no header is refused too', sn[0] == 429)
    ok('tailnet listener unaffected by the global wait', req('GET', '/api/config', port=43144)[0] == 200)
    srv2.terminate(); srv2.wait(); time.sleep(0.5); srv2 = subprocess.Popen(['node', HERE + '/server.mjs'], env=env2, stdout=logs, stderr=logs); procs.append(srv2); time.sleep(1.5)
    sr2 = req('POST', '/login', {'password': PW}, {'x-forwarded-for': '10.9.0.1'}, port=43143)
    ok('global lock survives a restart: right password still 429 after the service restarted', sr2[0] == 429 and 'set-cookie' not in sr2[1], sr2[0])
    tj = T2 + '/throttle.json'; ok('throttle.json is mode 600 and holds no password or hash', oct(os.stat(tj).st_mode & 0o777) == '0o600' and PW not in open(tj).read() and open(GF).read().split('GATE_HASH=')[1].strip() not in open(tj).read())
    ok('per-client lock survives a restart too', req('POST', '/login', {'password': PW}, {'x-forwarded-for': '10.1.0.5'}, port=43143)[0] == 429)
    # throttle module with a fake clock: expiry, old entries dropped, table bounded
    js = """import { createThrottle } from './throttle.mjs'; let t = 1e9; const now = () => t; let bad = [];
    const a = createThrottle({ now }); for (let i = 0; i < 5; i++) a.failed('x'); if (!a.locked('x')) bad.push('client lock'); if (a.locked('y')) bad.push('other client locked'); t += 599000; if (!a.locked('x')) bad.push('lock ended early'); t += 2000; if (a.locked('x')) bad.push('lock did not end');
    const b = createThrottle({ now }); for (let i = 0; i < 30; i++) b.failed('c' + i); if (!b.locked('new')) bad.push('global lock'); t += 601000; if (b.locked('new')) bad.push('global lock did not end');
    const c = createThrottle({ now, maxGlobal: 1e9, maxClients: 100 }); for (let i = 0; i < 5000; i++) { c.failed('k' + i); if (c.size() > 100) { bad.push('table over cap ' + c.size()); break; } }
    const d = createThrottle({ now, maxGlobal: 1e9 }); for (let i = 0; i < 3000; i++) { d.failed('o' + i); t += 1; } t += 700000; d.failed('z'); if (d.size() > 5) bad.push('old entries kept ' + d.size());
    console.log(JSON.stringify(bad));"""
    r = subprocess.run(['node', '--input-type=module', '-e', js], cwd=HERE, capture_output=True, text=True); ok('throttle: locks end after 10 min, old entries dropped, table capped at 100 of 5000 clients', r.stdout.strip() == '[]', r.stdout.strip() + r.stderr[-200:])
    log = open(T + '/server.log').read(); ok('server log holds no password, hash or cookie', PW not in log and 'another-pass' not in log and 's2gate' not in log and open(GF).read().split('GATE_HASH=')[1].strip() not in log)
finally:
    for p_ in procs: p_.terminate()
    os.remove(GF) if os.path.exists(GF) else None
print('SUMMARY', sum(res), 'of', len(res), 'pass'); sys.exit(0 if all(res) else 1)
