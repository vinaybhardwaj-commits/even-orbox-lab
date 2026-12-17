#!/usr/bin/env python3
"""Final catalogue: index.html (best family column, family table, filters, good candidates, differs section), survey.tsv, CATALOGUE.md.
Run from the work folder: ~/.venvs/captions-qwen/bin/python -I scripts/finish.py [--test]"""
import json, os, re, sys, html, collections, importlib.util, datetime
ROOT = os.getcwd(); OUT = ROOT + '/out'; FD = ROOT + '/work/files'
TEST = '--test' in sys.argv
sys.argv = sys.argv[:1]
spec = importlib.util.spec_from_file_location('survey', ROOT + '/scripts/survey.py'); S = importlib.util.module_from_spec(spec); spec.loader.exec_module(S)
S.load_book()
inv = [c for c in json.load(open(OUT + '/inventory.json'))['cases'] if any(f['scope'] == 'surgical_candidate' for f in c['files'])]
recs = {x[:-5]: json.load(open(FD + '/' + x)) for x in os.listdir(FD) if x.endswith('.json')}
last = {}; final = {}
for l in open(OUT + '/survey.jsonl'):
    r = json.loads(l); last[r['case']] = r
    if r['stage'] == 'final': final[r['case']] = r
NOTES = json.load(open(ROOT + '/work/differs_notes.json')) if os.path.exists(ROOT + '/work/differs_notes.json') else {}

def film_family(a):
    if not a or a.get('no_picture'): return 'no surgical picture found' if a else 'not sampled'
    kind = str(a.get('procedure_kind') or '').lower(); ap = str(a.get('approach') or '').lower()
    op = str(a.get('likely_operation') or '').lower(); txt = kind + ' ' + op
    if re.search(r'chole|gallbladder', txt): return 'lap cholecystectomy'
    if re.search(r'hernia|inguinal', txt): return 'lap hernia'
    if re.search(r'append', txt): return 'lap appendix'
    if 'hysterosc' in txt: return 'hysteroscopy'
    if re.search(r'arthrosc.*knee|knee', txt): return 'arthroscopy knee'
    if re.search(r'arthrosc.*shoulder|shoulder', txt): return 'arthroscopy shoulder'
    if 'arthrosc' in txt: return 'arthroscopy other'
    if re.search(r'cystosc|ureterosc|bladder|ureter', txt): return 'cystoscopy or ureteroscopy'
    if re.search(r'turp|prostat', txt): return 'TURP'
    if re.search(r'nasal|sinus|laryng|ear endosc|ear canal|\bent\b', txt): return 'ENT endoscopic'
    if re.search(r'gynae|ovar|uter|pelvi', txt) and 'lapar' in txt + ap: return 'gynae laparoscopy'
    if 'laparoscop' in kind or ap == 'laparoscopic': return 'laparoscopy (kind unclear)'
    if 'open' in kind or ap == 'open': return 'open surgery'
    if 'spine' in txt: return 'spine endoscopy'
    if ap == 'endoscopic' or 'endosc' in txt: return 'endoscopy (kind unclear)'
    return 'cannot tell'

def fam_norm(f):
    f = (f or '').strip()
    if f.startswith('other ('): return 'other (see recorded operation)'
    if f.startswith('lap other'): return 'lap other'
    if f.startswith('cystoscopy'): return 'cystoscopy or ureteroscopy'
    if f.startswith('ENT'): return 'ENT endoscopic'
    return f

rows = []
for c in inv:
    sf = [f for f in c['files'] if f['scope'] == 'surgical_candidate']
    rr = [recs[f['id']] for f in sf if f['id'] in recs]
    row = last.get(c['case']); fin = final.get(c['case'])
    a = (fin or row or {}).get('answer')
    first = next((r for r in rr if r.get('answer')), None)
    if not a and first: a = first['answer']
    hours = sum(r.get('probe', {}).get('duration_s', 0) for r in rr) / 3600
    nread = sum(1 for r in rr if r.get('answer')); nns = [r for r in rr if r.get('not_sampled')]
    kept = any((r.get('inbody') or {}).get('kept') for r in rr)
    if not a: pic = 'no'; why = '; '.join(sorted({r['not_sampled'][:70] for r in nns})) or 'not read yet'
    elif a.get('no_picture') or str(a.get('is_surgical_field')).lower() == 'no' and not kept: pic = 'no'; why = a.get('notes', '')
    else: pic = 'yes'; why = ''
    bk = S.BOOK.get(c['case'], {}); vd = S.verdict(c['case'], a) if a else ('no record' if S.verdict(c['case'], {'approach': 'x'}) == 'no record' else '')
    has_rec = vd != 'no record' and bool(bk.get('operation')) and bk.get('family') not in ('', 'unknown', None)
    ff = film_family(a)
    if has_rec: bestfam = fam_norm(bk['family']); src = 'record'; bestop = bk['operation']
    else:
        bestfam = ff; src = 'film'
        bestop = ('%s: %s' % (a.get('procedure_kind') or a.get('approach'), a.get('likely_operation'))) if a else 'not read'
        bestop += ' (%s confidence)' % (a.get('confidence') if a else 'n/a')
        if bestfam == 'ENT endoscopic': bestop += ' [unverified: the reader often mistakes joint arthroscopy for nasal or sinus endoscopy]'
    names = sorted(f['name'] for f in sf)
    nums = [int(m.group(1)) for n in names for m in [re.search(r'-(\d{3})\.', n) or re.search(r'Section(\d+)', n)] if m]
    cont = True if len(sf) == 1 else (len(nums) == len(sf) and nums == list(range(nums[0], nums[0] + len(nums))))
    fr = []
    for r in rr:
        fr += [x['frame'] for x in (r.get('inbody') or {}).get('kept', [])]
    for r in rr: fr += [x['frame'] for x in r.get('singles', [])]
    rows.append(dict(c=c, case=c['case'], date=c['date_time'] or '', film=c['film'], parts=len(sf), nread=nread, hours=hours, pic=pic, why=why, a=a or {}, vd=vd,
                     bk=bk, ff=ff, bestfam=bestfam, src=src, bestop=bestop, cont=cont, frames=fr[:8], conf=str((a or {}).get('confidence', '')).lower(), not_sampled=bool(nns)))

# ---------- in-body measures and record completeness (other agents' / earlier files; empty when absent)
import csv
def readtsv(p):
    return {r['case'] if 'case' in r else r['case_key']: r for r in csv.DictReader(open(p), delimiter='\t')} if os.path.exists(p) else {}
INB = readtsv(OUT + '/inbody.tsv'); RC = readtsv(OUT + '/record-completeness.tsv')
HAVE_INB = bool(INB); HAVE_RC = bool(RC)
def fnum(x, d=None):
    try: return float(x)
    except Exception: return d
for r in rows:
    i_ = INB.get(r['case']); k_ = RC.get(r['case'])
    r['inb'] = i_; r['rc'] = k_
    r['inb_min'] = fnum(i_['inbody_minutes']) if i_ else None; r['inb_samp'] = fnum(i_['minutes_sampled']) if i_ else None
    r['inb_share'] = fnum(i_['inbody_share']) if i_ else None; r['inb_run'] = fnum(i_['longest_run_min']) if i_ else None; r['inb_gaps'] = int(i_['gaps_2min_plus']) if i_ else None
    r['parts_sampled'] = int(i_['parts_sampled']) if i_ else 0
    r['corr_min'] = fnum(i_.get('corrected_inbody_minutes')) if i_ else None; r['test'] = i_.get('test') if i_ else None
    r['score'] = fnum(k_['score']) if k_ and k_.get('score', '') != '' else None
    r['docs'] = (k_ or {}).get('documents', '') if k_ else None
    r['note_known'] = (r['bk'].get('source') == 'ot_note')
def words(r):
    n = r['inb_gaps']; g = 'no gap' if n == 0 else 'one gap' if n == 1 else '%d gaps' % n
    rec = ('record: ' + (r['docs'] if r['docs'] else 'no document counted') if r['score'] is not None else 'record completeness not available')
    if r['score'] is not None: rec += ' (score %g)' % r['score']
    return '%s; %.0f in-body minutes of %.0f (share %.2f, longest run %.0f min); %s' % (rec, r['inb_min'], r['inb_samp'], r['inb_share'], r['inb_run'], g)
# Demo candidates: operation known from the hospital record; record completeness high (score >= 4 of the record-completeness file; when that file is absent the
# condition is dropped); in-body minutes >= 20 and share >= 0.5; all parts sampled and continuous. Rank: completeness, then in-body minutes; up to 5 per family.
RC_HIGH = 4
bf = collections.defaultdict(list)
for r in rows: bf[r['bestfam']].append(r)
for r in rows: r['demo'] = False; r['pipe'] = False; r['why_list'] = ''
for fam, rs in bf.items():
    ok = [r for r in rs if r['inb_min'] is not None and r['src'] == 'record' and r['cont'] and r['parts_sampled'] == r['parts'] and r['inb_min'] >= 20 and r['inb_share'] >= 0.5
          and (not HAVE_RC or (r['score'] is not None and r['score'] >= RC_HIGH))]
    for r in sorted(ok, key=lambda r: (-(r['score'] or 0), -r['inb_min']))[:5]: r['demo'] = True
for r in rows:
    if r['inb_min'] is not None and r['note_known'] and r['inb_min'] >= 20: r['pipe'] = True
    if r['demo'] or r['pipe']: r['why_list'] = words(r)
rows.sort(key=lambda r: r['date'], reverse=True)

# ---------- survey.tsv
H = ['case', 'set', 'date_time', 'parts', 'parts_read', 'hours', 'surgical_picture_found', 'best_family', 'source', 'operation_best', 'model_kind', 'model_likely_operation', 'model_confidence', 'recorded_operation', 'record_family', 'read_against_record', 'inbody_minutes', 'minutes_sampled', 'inbody_share', 'longest_run_min', 'gaps_2min_plus', 'record_score', 'record_documents', 'demo_candidate', 'pipeline_test_set', 'notes']
T = ['\t'.join(H)]
for r in rows:
    a = r['a']; T.append('\t'.join(str(x).replace('\t', ' ').replace('\n', ' ') for x in [r['case'], 'laparoscopy tower' if r['film'] == 'lap' else 'operation light (open)', r['date'], r['parts'], r['nread'], '%.2f' % r['hours'], r['pic'], r['bestfam'], r['src'], r['bestop'], a.get('procedure_kind', ''), a.get('likely_operation', ''), a.get('confidence', ''), r['bk'].get('operation', ''), r['bk'].get('family', ''), r['vd'], '' if r['inb'] is None else r['inb']['inbody_minutes'], '' if r['inb'] is None else r['inb']['minutes_sampled'], '' if r['inb'] is None else r['inb']['inbody_share'], '' if r['inb'] is None else r['inb']['longest_run_min'], '' if r['inb'] is None else r['inb']['gaps_2min_plus'], '' if r['score'] is None else '%g' % r['score'], r['docs'] or '', 'yes' if r['demo'] else '', 'yes' if r['pipe'] else '', a.get('notes', '') if r['pic'] == 'yes' else r['why']]))
S.atomic(OUT + '/survey.tsv', '\n'.join(T) + '\n')

# ---------- family table
ft = []
for fam, rs in sorted(bf.items(), key=lambda x: -len(x[1])):
    ft.append((fam, len(rs), sum(r['hours'] for r in rs), sum(r['src'] == 'record' for r in rs), sum(r['src'] == 'film' for r in rs), sum(r['demo'] for r in rs), sum(r['pipe'] for r in rs)))
tot = (len(rows), sum(r['hours'] for r in rows), sum(r['src'] == 'record' for r in rows), sum(r['src'] == 'film' for r in rows), sum(r['demo'] for r in rows), sum(r['pipe'] for r in rows))
vc = collections.Counter(r['vd'] for r in rows if r['vd'])
E = html.escape
fam_rows = ''.join('<tr><td>%s</td><td>%d</td><td>%.1f</td><td>%d</td><td>%d</td><td>%d</td><td>%d</td></tr>' % (E(f), n, h, a, b, d, pp) for f, n, h, a, b, d, pp in ft) + '<tr><th>all</th><th>%d</th><th>%.1f</th><th>%d</th><th>%d</th><th>%d</th><th>%d</th></tr>' % tot

def badge(r):
    return {'agrees': '#cfe8cf', 'partly': '#f5ecc0', 'differs': '#f2c9c9', 'no record': '#e4e4e4', 'cannot read': '#dcdcf0'}.get(r['vd'], '#fff')
body = []
def inb_cell(r):
    if r['inb'] is None: return '<small>not sampled</small>'
    if r['inb_samp'] is None or r['inb_samp'] == 0: return '<small>no still read</small>'
    return '<b>%.0f</b> min in the body of %.0f sampled<br>share %.2f<br>longest run %.0f min<br>%d gap(s) of 2 min or more%s%s<br><small>test: %s</small>' % (r['inb_min'], r['inb_samp'], r['inb_share'], r['inb_run'], r['inb_gaps'],
        '' if r['test'] != 'code' or r['corr_min'] is None else '<br><small>with the model re-checking rejected stills: %.0f min</small>' % r['corr_min'],
        '' if r['parts_sampled'] == r['parts'] else '<br><small>%d of %d parts sampled</small>' % (r['parts_sampled'], r['parts']), r['test'] or '')
def rec_cell(r):
    if not HAVE_RC or r['rc'] is None: return '<small>not available</small>' if not HAVE_RC else '<small>no record row</small>'
    sc = 'score %g' % r['score'] if r['score'] is not None else 'score n/a'
    return '%s<br><small>%s</small>' % (sc, E(r['docs'] or 'no document counted'))
for r in rows:
    a = r['a']
    th = ''.join('<a href="%s"><img src="%s" width="76" loading="lazy"></a>' % (fp, fp) for fp in r['frames'])
    sp = 'inbody/strips/%s.jpg' % r['case']
    strip = '<br><a href="%s"><img src="%s" width="456" loading="lazy" title="24 stills spread over the whole film; green frame = the code test says in the body"></a>' % (sp, sp) if os.path.exists(OUT + '/' + sp) else ''
    badges = (' <b style="color:#06c">&#9733; demo candidate</b>' if r['demo'] else '') + (' <b style="color:#a50">&#9733; pipeline test set</b>' if r['pipe'] else '')
    why = '<br><small>%s</small>' % E(r['why_list']) if r['why_list'] else ''
    body.append('<tr data-fam="%s" data-src="%s" data-pic="%s" data-demo="%d" data-pipe="%d" data-inb="%s" data-score="%s" data-hours="%.3f" data-date="%s" data-text="%s"><td>%s<br>%s%s%s</td><td>%.2f h<br>%d part(s)%s</td><td><b>%s</b><br>%s<br><small>source: %s</small></td><td>%s</td><td>%s</td><td>%s<br>%s<br>%s</td><td style="background:%s">%s</td><td>%s</td><td class=t>%s%s</td></tr>' % (
        E(r['bestfam']), r['src'], r['pic'], 1 if r['demo'] else 0, 1 if r['pipe'] else 0, '' if r['inb_min'] is None else '%.0f' % r['inb_min'], '' if r['score'] is None else '%g' % r['score'], r['hours'], r['date'],
        E((r['bestfam'] + ' ' + r['bestop'] + ' ' + r['case'] + ' ' + str(a.get('notes', '')) + ' ' + r['bk'].get('operation', '')).lower()),
        r['case'], 'open (operation light)' if r['film'] == 'open' else 'laparoscopy tower', badges, why,
        r['hours'], r['parts'], '' if r['nread'] == r['parts'] else '<br><small>%d read</small>' % r['nread'],
        E(r['bestfam']), E(r['bestop']), r['src'], inb_cell(r), rec_cell(r),
        E(str(a.get('procedure_kind', ''))), E(str(a.get('approach', ''))), E('picture found: ' + r['pic'] + ('' if r['pic'] == 'yes' else ' (' + r['why'][:90] + ')')),
        badge(r), E(r['vd'] or '...'), E(str(a.get('notes', ''))[:140]), th, strip))
fams = sorted(bf)
diff = [r for r in rows if r['vd'] == 'differs']
drows = ''.join('<tr><td>%s</td><td>%s</td><td>%s / %s</td><td>%s</td><td>%s</td></tr>' % (
    r['case'], E(r['bk'].get('operation', '')[:80] + ' [' + r['bk'].get('family', '') + ']'), E(str(r['a'].get('procedure_kind', ''))), E(str(r['a'].get('likely_operation', ''))[:60]), E(r['ff']), E(NOTES.get(r['case'], '(not yet judged)'))) for r in diff)
RULE_HTML = S.RULE_HTML
page = """<!doctype html><meta charset=utf-8><title>Drive surgical film catalogue</title>
<style>body{font:13px sans-serif;margin:12px}td,th{border-top:1px solid #ccc;vertical-align:top;padding:3px;text-align:left}.t{white-space:nowrap}table{border-collapse:collapse}#f select,#f input{margin-right:8px}</style>
<h2>Surgical film catalogue (the film reading is a guess by an image model; the recorded operation is used where a record exists)</h2>
<p>Updated %s IST. %d cases, %.1f film hours. Read against record: %s. Spend USD %.2f.</p>
<h3>By best family</h3><table><tr><th>best family</th><th>cases</th><th>film hours</th><th>from the record</th><th>from the film only</th><th>demo candidates</th><th>pipeline test set</th></tr>%s</table>
<h3>Filter</h3><div id=f>Family <select id=ffam><option value="">all</option>%s</select>
Source <select id=fsrc><option value="">all</option><option>record</option><option>film</option></select>
Surgical picture found <select id=fpic><option value="">all</option><option>yes</option><option>no</option></select>
List <select id=flist><option value="">all cases</option><option value="demo">demo candidates</option><option value="pipe">pipeline test set</option></select>
Text <input id=ftxt size=24 placeholder="word in operation or notes"> <span id=fcount></span></div>
<p><small>Sorted by case date, newest first. Choosing a list puts only that list on the page: <b>demo candidates</b> = operation known from the hospital record, record completeness high (score 4 or more of the record-completeness file), at least 20 in-body minutes and in-body share 0.5 or more, all parts sampled and continuous; ranked by completeness, then in-body minutes; up to 5 per family. <b>Pipeline test set</b> = operation known from the hospital operative note (not billing) and at least 20 in-body minutes, any share; all of them, ranked by in-body minutes. In-body minutes come from one still per 60 s read by a code test (colour and texture); the test does not know which surgical steps are visible nor how steady the picture is.</small></p>
<table id=tbl><tr><th>case</th><th>length</th><th>operation (best)</th><th>in the body</th><th>hospital record</th><th>film reading</th><th>read against record</th><th>notes</th><th>frames (click for large)</th></tr>%s</table>
<h3>The "differs" rows</h3><table><tr><th>case</th><th>record</th><th>model kind / operation</th><th>mapped model family</th><th>which is more likely right, from the frames</th></tr>%s</table>
%s
<script>
var rows=[].slice.call(document.querySelectorAll('#tbl tr[data-fam]'));var tb=document.getElementById('tbl').tBodies[0];
function apply(){var fa=ffam.value,sr=fsrc.value,pi=fpic.value,li=flist.value,tx=ftxt.value.toLowerCase().trim(),n=0;
 rows.forEach(function(r){var ok=(!fa||r.dataset.fam==fa)&&(!sr||r.dataset.src==sr)&&(!pi||r.dataset.pic==pi)&&(!li||r.dataset[li]==1)&&(!tx||r.dataset.text.indexOf(tx)>=0);r.style.display=ok?'':'none';if(ok)n++;});
 rows.sort(function(a,b){if(li=='demo'){var c=(b.dataset.score||0)-(a.dataset.score||0);if(c)return c;return (b.dataset.inb||0)-(a.dataset.inb||0);}if(li=='pipe'){return (b.dataset.inb||0)-(a.dataset.inb||0);}return a.dataset.date<b.dataset.date?1:a.dataset.date>b.dataset.date?-1:0;});
 rows.forEach(function(r){tb.appendChild(r);});fcount.textContent=n+' shown';}
['ffam','fsrc','fpic','flist'].forEach(function(i){document.getElementById(i).onchange=apply});ftxt.oninput=apply;apply();
</script>""" % (datetime.datetime.now().strftime('%H:%M'), len(rows), tot[1], dict(vc), S.spend(), fam_rows, ''.join('<option>%s</option>' % E(f) for f in fams), ''.join(body), drows, RULE_HTML)
S.atomic(OUT + ('/index_test.html' if TEST else '/index.html'), page)
json.dump({'rows': len(rows), 'diff': [r['case'] for r in diff], 'families': ft, 'verdicts': dict(vc), 'demo': sum(r['demo'] for r in rows), 'pipe': sum(r['pipe'] for r in rows)}, open(ROOT + '/work/finish_summary.json', 'w'), indent=1)
json.dump([dict(case=r['case'], film=r['film'], fam=r['bestfam'], src=r['src'], demo=r['demo'], pipe=r['pipe'], inb=r['inb_min'], samp=r['inb_samp'], share=r['inb_share'], corr=r['corr_min'], score=r['score'], parts=r['parts'], parts_sampled=r['parts_sampled'], cont=r['cont']) for r in rows], open(ROOT + '/work/inbody_rows.json', 'w'))
print(len(rows), dict(vc), len(diff), 'demo', sum(r['demo'] for r in rows), 'pipe', sum(r['pipe'] for r in rows))

# ---------- CATALOGUE.md (40 lines at most)
if not TEST:
    led = json.load(open(OUT + '/ledger.json'))
    ns = collections.Counter(); nsf = 0
    for r in recs.values():
        if r.get('not_sampled'):
            nsf += 1; m = r['not_sampled']
            ns['clip shorter than 8 s' if m.startswith('file too short') else 'fewer than 3 frames could be read' if m.startswith('frames not readable') else 'no readable video stream or length (unfinished recording without index)' if m.startswith('probe failed') else m[:60]] += 1
    nofilm = [r for r in rows if r['pic'] == 'no']
    allv = sum(len([f for f in c['files']]) for c in inv)
    lap = [r for r in rows if r['film'] == 'lap']; opn = [r for r in rows if r['film'] == 'open']
    L = []
    L.append('# Drive surgical film catalogue (16 Nov 2026)')
    L.append('Scope: folder "EHRC - OT Data" only. Page out/index.html (filters, newest first; in-body minutes and record completeness added 17 Nov, see out/INBODY.md); table out/survey.tsv; cases C001-C278 (folder names only in out/inventory.json).')
    L.append('Counts: %d cases (%d laparoscopy-tower folders, %d operation-light items), %d video files read of %d sampleable, %.0f film hours, %.0f GB.' % (
        len(rows), len(lap), len(opn), sum(r['nread'] for r in rows), sum(r['parts'] for r in rows), tot[1], sum(f['size'] for c in inv for f in c['files'] if f['scope'] == 'surgical_candidate') / 1e9))
    L.append('Best operation per case: the hospital record where one exists (%d cases), else the film reading (%d cases, a guess with a confidence word).' % (tot[2], tot[3]))
    L.append('| best family | cases | hours | record | film only | demo candidates | pipeline test set |'); L.append('|---|---|---|---|---|---|---|')
    for f, n, h, a, b, d, pp in ft: L.append('| %s | %d | %.1f | %d | %d | %d | %d |' % (f, n, h, a, b, d, pp))
    L.append('Read against record (cases with a record and a film reading): %s.' % dict(vc))
    L.append('Surgical picture found: yes %d, no %d (no = 24 tries found no in-body frame, or the file could not be read).' % (len(rows) - len(nofilm), len(nofilm)))
    L.append('Shortlists (see out/INBODY.md): demo candidates %d, pipeline test set %d. The old star rule (file length) was removed on 17 Nov.' % (tot[4], tot[5]))
    L.append('Known faults of the method:')
    L.append('- The reader (Qwen3-VL on stills) calls joint arthroscopy and some urology film "nasal or sinus endoscopy"; in the "differs" rows (foot of the page, each judged from the frames) the record is mostly right. The %d film-only ENT reads are unverified (checked case C229 is joint arthroscopy).' % sum(1 for r in rows if r['src'] == 'film' and r['bestfam'] == 'ENT endoscopic'))
    L.append('- Random stills miss the operation: a case can be mostly dead time; 8 frames in pass 1, 6 in-body frames in pass 2; the operation is often only "cannot tell" or a kind, not the exact operation.')
    L.append('- The in-body test is colour and texture only: it accepted 21 of 26 surgical frames and 0 of 14 others on 40 frames checked by eye; grey, hazy joint views are missed.')
    L.append('- Only the first part of a multi-part case had the full pass 2; other parts got 8 single frames; the case answer joins the parts by text.')
    L.append('- The list of kinds had no ear option at first; those cases were re-asked from their cached frames.')
    L.append('- The record join is by hospital number and date from the folder name; 57 folders had no number; a few records may belong to another operation (for example C089, C025).')
    L.append('Not sampled (%d files): %s.' % (nsf, '; '.join('%d x %s' % (n, k) for k, n in ns.most_common(5)) or 'none'))
    L.append('Also skipped: %d tiny or ._ files; everything outside "EHRC - OT Data" (meeting records, SOP videos, form uploads, loose files, Transcriptions) is not surgical film and was not read.' % (allv - sum(r['parts'] for r in rows)))
    L.append('Cost: USD %.2f of the USD 30 cap (%d model calls, %d model errors); model qwen.qwen3-vl-235b-a22b, ap-south-1, price USD 0.62 / 3.13 per million tokens in / out.' % (led['usd'], led['calls'], led['errors']))
    S.atomic(OUT + '/CATALOGUE.md', '\n'.join(L) + '\n')
    print('catalogue lines', len(L))
