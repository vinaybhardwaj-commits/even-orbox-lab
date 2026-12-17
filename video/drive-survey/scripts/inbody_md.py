#!/usr/bin/env python3
"""Write out/INBODY.md (30 lines at most) from work/inbody_rows.json, referee answers and ledgers. Run from the work folder."""
import json, os, collections
OUT = 'out'; R = json.load(open('work/inbody_rows.json'))
A = [json.loads(l) for l in open(OUT + '/inbody/referee/answers.jsonl')]
sp = json.load(open(OUT + '/inbody/referee/spend.json'))['usd']
mp = sum(json.loads(l)['tin'] * 0.62 / 1e6 + json.loads(l)['tout'] * 3.13 / 1e6 for l in open('work/model_answers.jsonl'))
def tab(g):
    t = collections.Counter((a['in_body'], a['answer']) for a in A if a['group'] == g); n = sum(t.values())
    return 'code in-body: model yes %d / no %d; code not: model yes %d / no %d; agreement %.0f%% of %d' % (t[(True, 'yes')], t[(True, 'no')], t[(False, 'yes')], t[(False, 'no')], 100 * (t[(True, 'yes')] + t[(False, 'no')]) / n, n)
fams = collections.OrderedDict()
for r in R: fams.setdefault(r['fam'], [0, 0, 0]); fams[r['fam']][0] += 1; fams[r['fam']][1] += r['demo']; fams[r['fam']][2] += r['pipe']
main = [('lap cholecystectomy', lambda r: r['fam'] == 'lap cholecystectomy'), ('lap hernia', lambda r: r['fam'] == 'lap hernia'), ('knee arthroscopy', lambda r: r['fam'] == 'arthroscopy knee'),
        ('shoulder arthroscopy', lambda r: r['fam'] == 'arthroscopy shoulder'), ('gynae laparoscopy', lambda r: r['fam'] == 'gynae laparoscopy'), ('open (operation light)', lambda r: r['film'] == 'open')]
L = ['# In-body measure (17 Nov 2026)']
L.append('Method: one still (320 px) per 60 s over the whole of every video file (at least 10 per file; 545 of 552 files, 6 unfinished recordings have no index and cannot be read; 1 case has no readable file); a colour-and-texture code test says in the body or not. Open (operation-light) tapes use the model (Qwen3-VL, yes/no per still, one still per 2 min) because the code test was not usable there. Stills not kept except referee stills and one 24-still strip per case (out/inbody/strips).')
L.append('Referee, tower film (30 + 30 stills): ' + tab('tower') + '. Open tapes (20 + 20): ' + tab('open') + ' (below 85%, so the model is the test there).')
L.append('The code test under-counts: about half of the tower stills it rejects are operative field (pale joint and scope views, mostly arthroscopy). The page and out/inbody.tsv therefore also give "corrected" minutes (code accepts, or the model says yes on a rejected still). The shortlists use the code figure as the brief specified, so they are conservative, most of all for arthroscopy. The model also errs sometimes (drape or instruments outside the body called yes).')
L.append('Lists: demo candidates = operation from the hospital record, record completeness score 4 or more (out/record-completeness.tsv), 20+ in-body minutes, share 0.5+, all parts sampled and continuous, up to 5 per family. Pipeline test set = operation from the operative note (not billing), 20+ in-body minutes, any share.')
L.append('Counts per family (cases / demo candidates / pipeline test set): ' + '; '.join('%s %d/%d/%d' % (f, *v) for f, v in sorted(fams.items(), key=lambda x: -x[1][0])) + '. Total demo %d, pipeline %d.' % (sum(r['demo'] for r in R), sum(r['pipe'] for r in R)))
L.append('Ten cases with most in-body minutes per main family (case: code minutes, corrected minutes in brackets):')
for name, f in main:
    top = sorted([r for r in R if f(r) and r['inb'] is not None], key=lambda r: -r['inb'])[:10]
    L.append('- %s: ' % name + ', '.join('%s %.0f (%.0f)' % (r['case'], r['inb'], r['corr'] if r['corr'] is not None else r['inb']) for r in top))
L.append('What the measure cannot say: it does not know which surgical steps are visible, nor how steady the picture is; one still a minute misses short events; a short out-of-body gap between stills is invisible; "gaps" counts only gaps of 2+ minutes between in-body stills.')
L.append('Cost: dense sample no model calls; referee USD %.2f; model pass (open tapes and rejected tower stills) USD %.2f; total USD %.2f of the USD 5 cap. Mini ran only rclone serve and byte-range reads; no file written on the Mini or the Drive.' % (sp, mp, sp + mp))
assert len(L) <= 30
open(OUT + '/INBODY.md', 'w').write('\n'.join(L) + '\n'); print(len(L), 'lines')
