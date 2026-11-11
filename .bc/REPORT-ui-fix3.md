# REPORT demo-ui-fix3 (Builder). Model that served me: Sonnet 5.5 (global.anthropic.claude-sonnet-5-5)
Branch demo/ui-fix3 from demo/ui-merged. Packs: staging cases, TKR and open both seeded with scripts/build-note-seed.mjs (manifest.note_agent set). EMR file read only.
Verify: typecheck pass; lint 0; build pass; check-packs 67 PASS, 0 FAIL; check-ui (100.86.4.104:43896) PASS 49 / FAIL 0 / SKIP 0, 0 console errors; 24 screenshots in .bc/shots-ui-fix3/ (scripts/shots.mjs, 0 console errors; not committed, they show pack text). Servers killed by PID.
Each fix has a check that FAILED on 0fa60d4 (base built and run, same checks) and passes now. Names: R3-n in check-packs / check-ui.
1. build-note-seed reads room_record topic/value; fallback = quantity with a unit near "loss". TKR blood-loss reconcile row back; N9 and "tkr seed" pass. (R3-7, R3-9; base N9, tkr seed FAIL)
2. citeOf: event's own lines first, inside the span, then the largest overlap; an edge touch never wins; item words break ties. All 5 TKR Heard cites are among the event's own lines. (R3-7, R3-9)
3. /api/note-agent and /api/assistant: bad JSON, empty, null, wrong types give 400; text 4000, sessionId 100, 200 commits give 413. (R3-3 x2)
4. Signed session: commit and pick give 409, state unchanged. (R3-4)
5. Process events that echo a milestone (same kind, 60 s) are not drawn on PROCESS or listed in the room record; src/lib/milestones.ts. (R3-5 x2)
6. Chat: two-topic answers the held topic plus "Pathology: Not in this record."; after-op antibiotic questions use orders_now only. (R3-1, R3-2)
7. Answers carry no line ids or "Based on ..." text; chips stay. D2 check updated to match. (R3-3 assistant)
8. Weak overlap floor (two content words, noise/social/teaching lines never answer); blame questions answer the record with no judgement. (R3-4 assistant)
9. Sessions keyed case::sessionId; commit count stored in extra. (R3-9 ui)
10. Heard item with no matching line or time outside the case: dropped at build and at read. (R3-6, R3-7)
11. Open seed: no two Film items at the same second (timeline sentence kept); film items file under the narrowest film event's slot. (R3-8)
12. check-ui prints SKIP lines, counts PASS / FAIL / SKIP, exits 1 on a SKIP where the pack declares note_agent but has no seed. Seeded-only checks N9/N10/N11. Tested with an unseeded copy: 3 SKIP, exit 1.
13. Note header reads "OT note" only. (R3-13)
Notes: seeded-note fixture in check-ui now gets a transcript with its cited lines (needed by item 10). The staged role.json has no topic/value yet; the fallback was used. Not done / denied: nothing denied. No push, deploy, restart, port 43127, private-cases or ~/srv writes.
