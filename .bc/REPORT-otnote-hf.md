# REPORT otnote hotfix (19 Nov 2026). Served by Claude Sonnet 5.5 (global.anthropic.claude-sonnet-5-5), branch demo/otnote-hf on 12c5762.
- W43: src/lib/note-agent/extras.ts editLine and src/lib/risk.ts savedEbl, the two hunks of cb8da14 only (no wanderer.ts).
- W47: risk.ts savedEblWords, eblStatement, resolveInputs (new input eblSaid; the score still takes the next source with a figure); case-history/facts.ts (ebl row, risk-sas row names the source);
  handover/facts.ts (z5 blood loss, z7 part, scores.eblUsed), handover/given.ts (bloodFactsAt, mark line), handover-surface.tsx (score block line "Blood loss for the score: ... (source)", only when the words state it).
- Checks: rankChecks gains 10 checks (W43 unsigned, signed, old note; W47 signed with and without a hospital figure, unsigned words, unsigned with hospital figure). Pack copies and stores under /tmp, built by the view's own requests.
- HISTORY_ONLY=opnote: 304 passed, 0 failed. Whole HISTORY_STUB=1: 1140 passed, 22 failed (the same stand-in ids G3 2, R39 2, R43 6, R66 9, R78 3; none new).
- check-packs (staging): 216 passed, 3 failed (RS7, RR1, R28-1, the allowed stale ones). next build --webpack exit 0, tsc --noEmit exit 0.
- Empty store: the new code is inert (eblSaid only with saved words), figures, rows and scores are unchanged; the six-case score table was not re-driven by hand, only covered by the suites above.
