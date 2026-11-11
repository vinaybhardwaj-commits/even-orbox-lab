# REPORT fix3-three
Model that served me: Sonnet 5.5 (global.anthropic.claude-sonnet-5-5).
Branch three-examples on top of 2fa508c, one commit, not pushed. No status labels or hedges added anywhere.

## Fixes
- O1 (physio.ts, or-box.tsx): tracePath now takes no global gap. It joins only samples that carry the vital, lifts the pen when the gap exceeds max(30 s, 3x median of the 5 spacings before), and draws an isolated sample as a dot (M x,y h0.01, round caps). gapLimitMs is removed. O5: a cuff-only row no longer lifts the other pens.
- O2 (or-box.tsx): FilmPlayer owns failedUrl; captions use playableFilmAt (filmAt minus the failed clip), so CC is disabled and no "Captions" line shows.
- O3 (new src/lib/transcript.ts, used by or-box.tsx and assistant.ts): empty or whitespace text_en is absent in the transcript, the original line, the Even Scribe line, citations and search.
- O4: hidden-flag dot title is "Capture note".
- Night heading: "Case timeline and case record chat" when video.kind is none; otherwise unchanged.
- Night quick questions: GENERIC_QUESTIONS (assistant.ts) replace "Not in this pack" when a pack has none. The assistant answers each from events (process/device/capture_gap), transcript (text_en and original) with citations, else "Not in this record." Time Out matches "time out" too. Also fixed: a medications list holding only "Not in this pack" no longer counts as an antibiotic answer.

## Checks (each fails before, passes after)
- check-packs: O1 x4 (local gap, mixed cadence, dot and cuff-only row, real packs), O2/O4 source, O3 assistant, generic questions on a synthetic pack, then on the TKR pack and the monitor pack (an answer with citations or the exact miss string; no text printed). The monitor pack is test-monitor-20261110 from ~/eta-data/ot3-casepack, linked into a temp private dir by the script; skipped if absent.
- check-ui: O1 mixed cadence and a lone dot in the browser, O2 undecodable clip, O3 whitespace text_en, O4 title, Night heading, six generic buttons answered.
- Confirmed against the pre-fix src: 12 failures with it stashed.
- Lap baselines unchanged (heading stays, lap has film kind).

## Verification
typecheck OK, lint OK, build OK, check-packs all pass, check-ui all pass (0 console errors).
12 screenshots refreshed in .bc/shots/ (3 cases x 3 roles @1440x900, 3 Night @390x844). Own ports 43391, 43395; 43127 untouched.
Not done: no on-device check; no real pack carries text_en.
