#!/bin/bash
# Fetch every file the page loads from the live service and grep. Gate answers/questions are read from the private picks file here only.
B=http://100.86.4.104:43131; D=$(mktemp -d)
for p in / /app.js /style.css /copy.json /api/config; do curl -s $B$p -o $D/$(echo "$p" | tr / _); done
python3 - $D <<'P'
import json, sys, os, re, glob
D = sys.argv[1]; NP = os.path.expanduser('~/eta-data/orbox-staging/film/note-pilot')
txt = ''.join(open(f, errors='replace').read() for f in glob.glob(D + '/*')).lower()
picks = json.load(open(NP + '/round4/surgeon-picks.json'))
steps = {s for c in json.load(open(D + '/_api_config'))['ops'].values() for s in c['steps']}
strings = {p['gate'] for p in picks} | {q for p in picks for q in p['gate_questions']}
hits = [s for s in strings if s.lower() in txt and s not in steps]
print('gate strings checked', len(strings), '(', len(strings & steps), 'are step names, allowed as choices ); other hits:', hits)
for w in ['gate', 'decoy', 'named', 'c104', 'c118', 'c121', 'c224', 'window', 'segment', 'landmark']:
    n = len(re.findall(r'\b' + w + r'\b', txt)); print('word', w, n)
cfg = json.load(open(D + '/_api_config')); print('config keys per clip', sorted(cfg['clips'][0]))
P
rm -rf $D
