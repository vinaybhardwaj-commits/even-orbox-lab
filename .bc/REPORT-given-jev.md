# REPORT given-jev. Served by Sonnet 5.5 (claude-sonnet-5-5). Worktree demo-scores, branch demo/scores, from d404c6c. Not deployed, not pushed.
Checks: typecheck 0 errors; eslint 0 errors on the new and changed files; `next build --webpack` pass; check-packs (ORBOX_PACK_DIRS = staging copy) 222 PASS / 0 FAIL, incl. new GV1..GV8 (Jev stubbed, no network):
- GV1 policy truth table (rule yes/no x p 0.5, 0.74, 0.75, 0.89, 0.9); GV2 thresholds from env; GV3 count gate (0.8, not_stated, five_or_more, failed sentence); GV4 non-candidate never sent;
- GV5 cold sends only candidates, warm = 0 calls, cache dir 0700, no sentence text in the file; GV6 Jev yes/veto feed the Wanderer terms, record tier outranks speech;
- GV7 slow Jev (150 ms cap): rules decide, same figure, nothing cached, next request fills it; a Jev error likewise; GV8 GIVEN_CLASSIFIER=rules: no call, pack returned unchanged, craniotomy 47.4 %.
Bench (scripts/bench-given.mjs on combined.tsv, scores from the file): rules 1 wrong yes / 12 miss; Jev >= 0.9: 0 / 51; policy: 0 wrong yes / 24 miss (drug 5, blood 12, lab 7), as the orchestrator's number.
Craniotomy (staging case2): rules 47.4 %, inputs: pressors none, red cell units 2, labs yes. Jev policy: NOT RUN. The builder shell has no JEV_API_KEY, and I did not look for one. Orchestrator: run
  `node scripts/warm-given.mjs ~/eta-data/orbox-staging/demo-scores/cases/ot3-20261111-case2` where the unit's client has its key (ORBOX_NOTE_STORE_DIR set to the staging store). It prints rules and Jev inputs, percent, cold and warm time and call counts, per category candidates/sent/passed.
Jev call counts and time cold/warm: not measured live (same reason). By construction cold <= number of candidate (sentence, category) pairs in the case, in batches of 8, total wait <= 6 s; warm = 0.
Files: src/lib/given/{types,wording,config,rules,jev,classify,cache,case}.ts; wanderer.ts (givenDrug/givenBlood/labsSent take the map; countIn exported); case-types.ts (pack.given); case route and first page attach it; scripts/{bench,warm}-given.mjs; tsconfig.check.json; docs/RISK-SCORES.md.
Decisions:
- Jev is asked only for spoken ("heard") sentences; OT note, saved note, anaesthesia note keep the rules (they are written text, not in the bench). The map travels in the pack (pack.given) because the block and Night answers run in the browser.
- Only Jev's own answers are cached; a rules fallback is never cached, so a failure retries on the next request. Cache file holds p, decision and count, no sentence text.
- Jev answers given/not given only: the drug key still comes from the name rules; a pressor sentence with no drug name credits no term.
- Count: Jev one..four at choice p >= 0.8; "five_or_more" carries no number so the rules read it, else 1 unit.
- Prefilter lab words widened beyond the rules (gas, pH, electrolyte names, sample) because the bench has a positive ("the gas came back, pH ...", Jev 0.96) with no rule lab word; this is what keeps the policy at 24 misses rather than 25. Costs more candidate calls on lab-ish sentences.
- Without JEV_API_KEY the default "jev" classifier behaves as rules (no call, no map).
Contradictions: none with the brief. The bench table is the rules' own check table in part, so the bench numbers are not a fair rule benchmark (see REPORT-jev-given.md).
