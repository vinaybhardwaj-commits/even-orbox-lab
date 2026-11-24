#!/usr/bin/env python3
"""Headless test on a scratch copy of the service (port 43139, scratch answers dir, real clips by symlink). Run with ~/venvs/mindray/bin/python."""
import json, os, subprocess, sys, time, shutil, urllib.request
from playwright.sync_api import sync_playwright
NP = os.path.expanduser('~/eta-data/orbox-staging/film/note-pilot/surgeon2'); T = '/tmp/s2e2e'; SH = os.path.expanduser('~/wt/demo-surgeon2/.bc/shots')
shutil.rmtree(T, ignore_errors=True); os.makedirs(T); os.symlink(NP + '/clips', T + '/clips'); shutil.copy(NP + '/data.json', T)
srv = subprocess.Popen(['node', os.path.dirname(os.path.abspath(__file__)) + '/server.mjs'], env={**os.environ, 'S2_DIR': T, 'PORT': '43139', 'HOST': '127.0.0.1'})
time.sleep(1.5); B = 'http://127.0.0.1:43139'; res = []
def ok(name, cond, extra=''): res.append((name, bool(cond))); print('PASS' if cond else 'FAIL', name, extra, flush=True)
try:
  with sync_playwright() as p:
    br = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
    ctx = br.new_context(viewport={'width': 1440, 'height': 900}); pg = ctx.new_page(); pg.on('pageerror', lambda e: print('PAGEERROR', e))
    pg.goto(B); pg.screenshot(path=SH + '/01-start-1440x900.png')
    pg.fill('#name', 'Dr Test'); pg.click('#b-start-name'); pg.wait_for_selector('#work:not([hidden])')
    ok('starts at clip 1', 'Clip 1 of 60' in pg.inner_text('#clip-line'))
    pg.wait_for_function('document.getElementById("vid").readyState>=2', timeout=20000)
    d = pg.evaluate('vid.duration'); t0 = pg.evaluate('vid.currentTime'); meta = json.load(open(NP + '/clips/%s.meta.json' % json.load(open(NP + '/data.json'))['clips'][0]['id']))
    ok('opens paused at start of marked minute', pg.evaluate('vid.paused') and abs(t0 - meta['lead_in']) < 0.2, 't=%.2f lead=%s' % (t0, meta['lead_in']))
    pg.screenshot(path=SH + '/02-clip1-paused-1440x900.png', full_page=True)
    bb = pg.locator('#bar').bounding_box(); y = bb['y'] + bb['height'] / 2
    pg.mouse.move(bb['x'] + bb['width'] * .2, y); pg.mouse.down(); pg.mouse.move(bb['x'] + bb['width'] * .45, y, steps=6); pg.wait_for_timeout(400)
    mid = pg.evaluate('vid.currentTime'); pg.mouse.move(bb['x'] + bb['width'] * .7, y, steps=6); pg.mouse.up(); pg.wait_for_timeout(600)
    t1 = pg.evaluate('vid.currentTime'); ok('drag scrub follows the pointer', abs(mid - .45 * d) < 3 and abs(t1 - .7 * d) < 3, 'mid=%.1f end=%.1f dur=%.1f' % (mid, t1, d))
    pg.screenshot(path=SH + '/03-after-drag-1440x900.png', full_page=True)
    fps = meta['fps']; a = pg.evaluate('vid.currentTime'); pg.click('#b-fforw'); pg.wait_for_timeout(300); pg.click('#b-fforw'); pg.wait_for_timeout(300); b = pg.evaluate('vid.currentTime'); pg.click('#b-fback'); pg.wait_for_timeout(300); c = pg.evaluate('vid.currentTime')
    ok('frame step forward x2 then back x1', abs((b - a) - 2 / fps) < .02 and abs((b - c) - 1 / fps) < .02, 'fps=%.2f a=%.3f b=%.3f c=%.3f' % (fps, a, b, c))
    pg.keyboard.press('.'); pg.wait_for_timeout(300); e = pg.evaluate('vid.currentTime'); ok('full stop key steps a frame', abs((e - c) - 1 / fps) < .02)
    pg.click('#b-hold'); pg.keyboard.press('ArrowRight'); pg.wait_for_timeout(500); pg.click('#b-hold'); pg.wait_for_timeout(300)
    ok('two held frames', pg.locator('#held .hf').count() == 2)
    hb = pg.locator('#held .hf .hb').first.bounding_box(); pg.mouse.click(hb['x'] + hb['width'] * .5, hb['y'] + hb['height'] * .5); pg.wait_for_timeout(200)
    tr = pg.evaluate('document.querySelector("#held canvas").style.transform'); ok('held frame zoomed 2x', 'scale(2)' in tr, tr)
    pg.screenshot(path=SH + '/04-two-held-zoom2x-1440x900.png', full_page=True)
    pg.click('#b-zoom'); pg.wait_for_timeout(200); ok('main frame zoom button', 'scale(2)' in pg.evaluate('vid.style.transform')); pg.screenshot(path=SH + '/05-main-zoom-1440x900.png'); pg.click('#b-zreset'); ok('zoom reset', 'scale(1)' in pg.evaluate('vid.style.transform'))
    pg.click('#b-best'); pg.locator('#steps label').nth(2).click(); pg.fill('#comment', 'looks like step 3'); pg.press('#comment', 'Tab'); pg.wait_for_timeout(700)
    ok('best time shown', 'Chosen time' in pg.inner_text('#best-text')); pg.screenshot(path=SH + '/06-answered-1440x900.png', full_page=True)
    for n in (2, 3): pg.click('#b-next'); pg.wait_for_timeout(300); pg.locator('#steps label').nth(n).click(); pg.wait_for_timeout(300)
    ok('3 answered line', '3 of 60 answered' in pg.inner_text('#progress-line'))
    pg.reload(); pg.wait_for_selector('#work:not([hidden])'); pg.wait_for_timeout(500)
    ok('reload resumes at clip 4', 'Clip 4 of 60' in pg.inner_text('#clip-line') and '3 of 60 answered' in pg.inner_text('#progress-line'), pg.inner_text('#clip-line') + ' / ' + pg.inner_text('#progress-line'))
    pg.screenshot(path=SH + '/07-resumed-1440x900.png', full_page=True)
    ip = br.new_context(viewport={'width': 1024, 'height': 768}, has_touch=True, is_mobile=True, device_scale_factor=2); q = ip.new_page(); q.goto(B); q.fill('#name', 'Dr Pad'); q.tap('#b-start-name'); q.wait_for_selector('#work:not([hidden])'); q.wait_for_timeout(1500)
    q.screenshot(path=SH + '/08-ipad-landscape-1024x768.png', full_page=True)
    ip2 = br.new_context(viewport={'width': 820, 'height': 1180}, has_touch=True, is_mobile=True); r = ip2.new_page(); r.goto(B); r.fill('#name', 'Dr Pad'); r.tap('#b-start-name'); r.wait_for_selector('#work:not([hidden])'); r.wait_for_timeout(1500)
    r.screenshot(path=SH + '/09-ipad-portrait-820x1180.png', full_page=True); br.close()
  rows = [json.loads(l) for l in open(T + '/answers.jsonl') if 'Dr Test' in l]; plan = json.load(open(NP + '/plan.json'))
  ok('answers.jsonl has 3 rows with right window ids', [r['window_id'] for r in rows[-3:]] == [plan[i]['id'] for i in range(3)] and len(rows) >= 3, str([r['window_id'] for r in rows]))
  ok('best time saved as seconds', rows[0]['best_time_s'] is not None, str(rows[0]['best_time_s']))
  def post(o):
      try: return urllib.request.urlopen(urllib.request.Request(B + '/answer', json.dumps(o).encode(), {'content-type': 'application/json'})).status
      except urllib.error.HTTPError as e: return e.code
  ok('forged step rejected (400)', post({'reviewer': 'Dr Test', 'clip_no': 1, 'step_choice': 'Cut the cord', 'ts': 'x'}) == 400)
  ok('forged clip number rejected (400)', post({'reviewer': 'Dr Test', 'clip_no': 61, 'step_choice': 'Cannot tell from this clip', 'ts': 'x'}) == 400)
  ok('step from another operation rejected (400)', post({'reviewer': 'Dr Test', 'clip_no': 1, 'step_choice': 'Colpotomy', 'ts': 'x'}) == 400)
  ok('tsv written', os.path.exists(T + '/answers-dr-test.tsv'))
finally: srv.terminate()
print('SUMMARY', sum(v for _, v in res), 'of', len(res), 'pass'); sys.exit(0 if all(v for _, v in res) else 1)
