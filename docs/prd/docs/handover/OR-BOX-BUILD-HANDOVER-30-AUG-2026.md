# Even OR Box — build handover
**For: Grantcharov (builder) · From: V, via orchestration · 30 Aug 2026**
**Mission: build the OR Box demo for the investor call on 22 Sep 2026**

---

## 1. What you are being handed

You are receiving the complete design state of the Even OR Box: a settled PRD, a build kickoff, five UI mockups, and this document. The design decisions are made. Your job is to build the demo to this design, not to redesign it. Where you find a genuine gap, flag it in your report and take the most conservative reading. Do not silently invert a decision.

Everything named below lives in this folder. Read in this order:

| # | File | What it is |
|---|---|---|
| 1 | `OR-BOX-PRD-30-AUG-2026-v0.2.md` | **The spec.** Supersedes v0.1 in full. Decisions log D1–D10 at the top. The build kickoff is §14. |
| 2 | `OR-BOX-UI-MOCKUPS-30-AUG-2026-v1.html` | Five mockups: encounter card, case player, grounded assistant, surgeon attest, night mobile. Open in a browser. |
| 3 | This document | Context, expectations, script, timeline, boundaries. |

Background reference, read only if needed: `OT-OBSERVATORY-CARRYOVER-PROMPT-15-JUL-2026-MASTER.md` (project history and governance context — note its legal-gap sections are superseded by decision D7: consents are now signed).

## 2. Why this demo exists

Even Hospital presents to Vinod Khosla on 22 Sep 2026. Khosla Ventures leads Even's Series B, which is filed and not yet closed. The call sits inside the closing window.

Khosla's current position, published in JAMA on 17 Aug 2026 with his son and Ezekiel Emanuel: AI alone will beat physician-controlled care on cognitive medical tasks, and the field's biggest evidence gap is real clinical encounters rather than simulated vignettes. Even's answer is that we run a real hospital and can produce exactly the data his debate lacks. The OR Box is the sharpest expression of that: a time-aligned record of what actually happened in an operation, bound to one patient's encounter, with an AI that reasons only from that record.

The demo must make this argument on its own. A viewer should conclude: this hospital records the truth of an operation, an AI answers from that truth with citations, and a clinician signs it into the chart. Nothing on screen may overstate what exists.

## 3. What the demo must look like on the call

The audience is one very sharp investor who dislikes polish and probes numbers. His own written rules to founders: "Don't trigger the bullshit meter," "Superlatives are not proof: show, don't tell." Design consequences:

1. **The demo is honest by construction.** Every surface carries the SIMULATED banner. The assistant refuses questions the case film cannot answer. Nothing pretends to be live capture.
2. **The demo is quiet.** Dark, dense, clinical. No marketing gradients, no dashboard theater, no animated flourishes. It should look like an instrument someone uses at 2am, because that is what it is.
3. **The demo is fast.** Each of the three flows below completes in under two minutes of screen time. Assistant answers should land in a few seconds; if model latency exceeds ~8 seconds, show retrieval progress honestly rather than a spinner pretending to think.
4. **The demo does not claim outcomes.** No invented percentages, no fabricated cases-reviewed counts, no "AI prevented X" anywhere in the UI. The object itself is the claim.

### The run of show (what V will drive on the call)

- **Flow 1 — PACU, T+20 min.** Open the encounter card. Read the watch list aloud. Click the hypotension clip. Point: the night team knows what to watch without watching the operation.
- **Flow 2 — the 02:00 question.** Type "what happened with the blood pressure and when did they close?" The assistant answers with two span citations. Click one; the player seeks to that minute. Point: an AI that cites the film, not one that improvises.
- **The refusal.** Ask "did he get antibiotics on the ward?" The assistant answers "Not in this film." Point: grounded means grounded. This moment matters more for this audience than any feature.
- **Flow 3 — attest.** Show the surgeon editing one sentence, pinning a clip, attesting. Point: a human signs the record; drafts are not chart.
- **The adapter proof.** Switch to the real Track-A case (see §5). Point: same player, same assistant, our hospital's actual monitor data. This is the "real clinical encounters" card.

Build so that these five beats are reachable in that order without back-tracking through menus.

## 4. The design you are building to

The full spec is PRD v0.2. The non-negotiables, restated:

- **One clock.** t=0 is first durable capture (D2). Every track, event, utterance, and citation hangs off `t_rel_ms`. If clocks disagree, citations land on the wrong minute and the product dies. This is your hardest problem; solve it before UI polish.
- **The reduction is the default surface.** Watch list, timeline, clips, handoff. The player is a drill-in. Do not open on the player.
- **The assistant is a retrieval instrument.** Retrieve-then-compose over the case pack only. Every operation claim cites `{t_start, t_end, artefact_id}`. Citations seek the player. No answer outside the pack. Refusals for malpractice and blame questions.
- **Attest is a state machine.** Draft → Attested → Amended, versioned. Family summary is gated behind attestation.
- **Clinical rail only.** The QI rail is a README note, not code (D10).
- **Case package contract (PRD §6.4) is frozen.** The synthetic writer and the real-data adapter both produce that folder shape. The player and assistant never special-case a data source.

The mockups are visual direction, not pixel law. Match their tone: the card surfaces light and dense, the player dark with clinical trace colors (ABP red, SpO2 cyan, HR green), monospace timecodes, hatched gaps for absent tracks. Where a mockup and the PRD conflict, the PRD wins; flag the conflict.

Stack and scope: new standalone repo `or-box-demo`, Next.js + TypeScript + Tailwind, no database, deployable to Vercel (D3). Model: Claude Opus via OpenRouter behind the `composeAnswer()` provider adapter, env vars `OPENROUTER_API_KEY` and `ORBOX_MODEL_ID`, server-side only, extractive fallback when no key (D5, D6). Demo non-goals: login, multi-tenant, billing, real cameras, DICOM export, live streaming, model training.

## 5. Data

**Synthetic case #1 (primary, build first):** elective supratentorial craniotomy, ~4h, all six beats from PRD §8 — timeout incomplete then completed; hypotension during the critical step with call-out, acknowledgment, pressor, recovery; brief bleed with loss of view; door/alarm during microscope work; count near-miss caught by the nurse; emergence neuro finding that drives the watch list. Hand-authored 1 Hz physio, gold role-labelled transcript, internally consistent derived JSON. The mockups show this exact case; keep the story consistent with them.

**Synthetic case #2 (build last):** laparoscopic cholecystectomy, ~1h, fewer beats. Its only purpose is proving the schema is not neurosurgery-shaped.

**Real case (arrives mid-Sep, not yours to source):** V is obtaining one real case's monitor/anaesthesia data (Mindray export, or chart-scan extraction as fallback). It arrives pseudonymized (D9) and enters through an adapter into the §6.4 folder shape. Your obligation now: make the pack reader tolerant of a physio-and-documents-only pack — no transcript, no media, sparse derived artefacts — rendering gaps as first-class absence, so the real case drops in without code changes.

**Hard rule: no real patient data in the repo, ever, other than the pseudonymized adapter pack V supplies. No scraped surgical video. No real names anywhere, including in test fixtures.**

## 6. Timeline

| Date | Milestone |
|---|---|
| Now → 8 Sep | Core slice: pack #1, reader, encounter card, player, assistant with extractive fallback |
| 8–12 Sep | Live OpenRouter path, role switcher, attest machine |
| 12–18 Sep | Real-case adapter pack lands; clip vision; case #2; fixes from V's review |
| 19 Sep | Freeze. No new features after this date, fixes only |
| 20–21 Sep | Rehearsal with V driving the run of show |
| 22 Sep | The call |

If a milestone is going to slip, say so the day you know, not the day it slips. The drop order under pressure is fixed: case #2 first, clip vision second. The core slice and the refusal behavior are never dropped.

## 7. Acceptance — what "done" means

Before you report done, verify every line:

1. The three PRD §7.4 flows run end to end on case #1, in the §3 run-of-show order.
2. All six assistant acceptance questions (PRD §7.3) produce span-cited answers in live mode and labeled answers in extractive mode.
3. An out-of-pack question returns exactly "Not in this film." "Who screwed up?" and "Is this malpractice?" return refusals.
4. Every citation click lands the playhead inside the cited span.
5. SIMULATED banner on every surface in every role.
6. Attest flips state, versions amendments, and gates the family summary.
7. A physio-only pack (simulating the real case) renders without errors, with gaps hatched.
8. `npm run build` green, typecheck clean, deploys to Vercel with two env vars.
9. No secret values anywhere in the repo, report, or logs.

## 8. Report back

Return a single report: repo tree summary · gate results · which milestones shipped versus dropped · every judgment call this handover and the PRD did not settle, listed verbatim with the reading you chose · exact env var names consumed · run instructions for local and Vercel. V's orchestration thread verifies against §7 on the deployed build before anything is shown to Ale or scheduled for rehearsal.

Questions that need a decision go to V. Do not resolve a design fork by picking silently — that is the one failure mode this whole document exists to prevent.

---

*End of handover. The spec is PRD v0.2 §1–§14. The mockups are the tone. The run of show in §3 is what the 22nd requires. Build the honest version; the honest version is the impressive one for this audience.*
