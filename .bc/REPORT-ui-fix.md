# REPORT demo-ui-fix (Builder). Commit: see `git log -1` on demo/ui-fix (not pushed)
Model that served me: Sonnet 5.5 (global.anthropic.claude-sonnet-5-5).
**INCOMPLETE: TKR and open packs were not tested.** The classifier denied `cp -a ~/eta-data/orbox-private-cases ...` (Sensitive-Source Provenance), so I did not retry or work around it. No .env* files exist in or-box-demo, so nothing to copy there. Everything below ran on the public lap, track-a and my new role-fixture pack only.

## A
1 assistant.ts: notInRecord guard now runs before pack answers.
2 or-box.tsx: Scribe line and timeline get min-w-0 + overflow-hidden; transcript grid uses minmax(0,1fr). 390 scrollWidth == 390 on lap, track-a, fixture x 3 views.
3 physio.ts: two consecutive spacings within 2x are a lasting cadence and replace the basis (10 s then 60 s: 0 dots, line; one lone hole still lifts).
4 assistant.ts: every named topic answered; a topic with no pack answer gives "<Topic>: Not in this record."
5 read-case.ts parseAlarms: FIFO pairing per key; end with no onset starts at first row; onset with no end runs to last row, `still_active`, chat says "still active at the end of the record"; malformed lines skipped.
10 Speech choice lifted to the top component (survives role switch, resets on case change); pack with 0 clinical lines opens on All.
## B
Flag words removed (dot "Capture note" stays); Watch subline removed; Reduction subline "Select a sentence to seek."; film-card subline removed (the "Open a span on the case timeline" empty state stays); lap patient "73 M", track-a banner "Mindray" in JSON and generate-cases.mjs (not run). Baseline fixture lap-role-text.json updated for exactly those strings.
Wide regex (lap, track-a, role-fixture x 3 views x 1440/390): only hit left is "draft" on lap Surgeon (note-agent.tsx, other lane, not edited). TKR/open not scanned.
## C
transcript.ts speakerLabel/speakerPrefix: 7 theatre roles mapped; speaker_N, unknown, empty, other = no label. Used in lane marks, NOW line (shows "NOW" alone), transcript rows (label column dropped when no visible line has a label), chat answers and citations. Case select no longer capped at 320px (sizes to content, title attribute set).
## Checks
check-packs: new A1 A3 A4 A5 C B/A10 checks pass (public-only run: 38 PASS; the 9 FAIL are checks that need TKR/open, not run for real). Full check-packs NOT run.
check-ui: all pass, 0 console errors, run against http://100.86.4.104:43711 (HOST env added to check-ui). New: A2, C roles + select, A10, B flags, B wide regex. F4 and F10 updated for the intended text change.
New checks were shown to fail on old code only for check-packs (compile error: no speakerLabel); not shown separately for check-ui.
typecheck pass; lint 0 problems; build pass (after `npm ci`; the symlinked node_modules is rejected by Turbopack).
Screenshots: 18 of 24 in .bc/shots-ui-fix/ (3 cases x 3 views x 2 widths; not committed). TKR set missing.
## Decisions
- Commit trailers copied from .bc/ATTRIB.txt as instructed (names Fable 5.2); I am Sonnet 5.5.
- Speech lane mark titles drop the label when there is no role (just the time).
- Two spacings, not three, define a lasting cadence.
- Servers on 43711/43712 were killed by PID.
## Needs owner
Allow the private-pack copy (or run it yourself) so I can run check-packs, check-ui with TKR and the 6 missing screenshots.
