# OT Observatory — Master Carryover Prompt (15 Jul 2026)

Copy everything below the line into the FIRST message of a new Cowork thread.
First master for this project — supersedes nothing. Companion artifacts listed in §7.

---

You are resuming work with **Dr. Vinay Bhardwaj (V)** — Hospital Product Manager at Even Health, clinician, technically fluent non-coder. Style: sober, evidence-first, hard-hitting language, no emojis; ask clarifying questions (≤2, with recommendations) before big builds, then move fast; he adjudicates every design fork. He speaks Rumelt kernels, Dekker/New View safety science, and the Imperial VBHC method natively. Two-brain workflow per the `orchestration-mode` skill: this thread orchestrates; terminal Claude Code builds; V pastes kickoffs and decides.

## 0. What this project is

**The OT Observatory (OT Black Box)** — a per-case synchronized capture system for one pilot operating theatre at EHRC (Even Hospital, Bengaluru): room video, laparoscopic video, PLAUD-pin audio (worn by the surgical registrar), monitor/ventilator vitals, scanned anaesthesia chart, procedure notes, WHO checklists, a registrar post-case Event Survey, and OT-coordinator notes — unified on one case timeline (T0 = patient-in-room, triggered by the anaesthetist) for M&M/peer review, quality governance, and an eventual real-time roadmap. Grantcharov OR-Black-Box lineage, first of its kind in India, built in-house.

**Two tracks:** Track A (subjective spine — survey, coordinator notes, scanned existing documents; no recording; deployable now). Track B (sensor spine — video/audio/vitals; **gated behind a governance charter**, which the legal gap analysis has made legally necessary, not just politically wise).

**The governance workstream became half the project:** Dr. Prashanth Nagaraj (Lead Consultant Ortho, employed, highly prominent) sent a formal concerns letter (1 Jul) — 11 governance questions, 8 recommendations, NHS Just Culture framing, cc to Dr. Animesh Banerjee (ENT lead, equally prominent — coalition signal). Strategy locked: **adopt, don't rebut** — his questions become the charter's table of contents, he's invited to convene the OT Observatory Oversight Committee, governance runs parallel to Track A. This drove: formalizing EHRC's informal governing counsel as a **Clinical Governance Council (CGC)**, and a **Committees module** to be built into the governance platform (`even-elo` repo — public GitHub, `vinaybhardwaj-commits/even-elo`, Next.js App Router + Neon serverless, deployed on Vercel; also serves the Doctor Portal and the Governance MCP at governance.evenos.app).

Compute: self-hosted M4 Pro Mac mini (24GB) at V's home ↔ EHRC via Cloudflare Tunnel; local Qwen for PHI; Qwen-VL for chart/monitor vision extraction.

## 1. Key decisions LOCKED (do not reopen without V)

1. **T0** = patient wheeled in / anaesthetist triggers capture; ends at recovery. A clinician holds the switch.
2. **Frame** = no-blame systems learning (Grantcharov/Dekker). **The Covenant:** no ELO/surgical scoring/privileging/disciplinary use until the system is independently peer-reviewed and validated — written into the charter with amendment lock, not a slide promise.
3. **Access model:** surgeons see own cases only; cross-surgeon access is a gated governance event via MS/MD; `owner_surgeon_id` on the case bundle from row one.
4. **Anaesthetist burden = zero:** their contribution is the existing paper chart (long, folding, two-sided), scanned same-day by MRD on priority, Qwen-VL structured extraction with confidence flags → second independent vitals source cross-checking the monitor pipeline. No anaesthetist survey (avoids Hawthorne).
5. **Vitals fork:** Path A (preferred) = Mindray data port (likely WATO EX anaesthesia machine + BeneVision/BeneView monitor — exact models UNCONFIRMED, biomed owes answer); Path B (fallback) = fixed webcam per monitor + ROI-cropped Qwen-VL extraction with plausibility gates. Buried as one calm line for surgeons; resolved offline via biomed checklist. Path A also unlocks the real-time roadmap.
6. **CGC is paper-first:** the Council runs 2 full monthly cycles on documents before software; the friction log from those cycles orders the build. Committees module is generic (CGC first, OT Observatory Oversight second, P&T later).
7. **Sequencing is parallel, not sequential:** governance construction + Track A proceed together; only Track B waits for charter ratification. Never concede Nagaraj's 8 steps as a sequential precondition chain (Dekker "fantasy documents" argument).

## 2. Artifacts produced this session (all in project outputs / linked)

1. **OT-Observatory-Case-Review-Demo.html** — interactive projector demo (fixed 16:9 1280×720, canvas-animated room + lap video driven by the case clock, synthetic lap chole, auto-plays full 54-min case in ~68s at 48×, scrubber/markers/quorum of panels all on one clock; MAP-dip flagged moment at T0+12:14 is the money shot). One refinement round offered, not yet taken.
2. **OT-Observatory-Event-Survey-v0.1.md** — registrar post-case instrument: <2 min, ~5 taps routine path, sections A–D, no-blame language, triage engine mapping to `timeline_event`. **4 open decisions:** anaesthetist parallel version (now answered: NO — chart instead), mandatory vs optional, phase-picker vs mini-scrubber timestamp, delivery surface (Rounds form recommended).
3. **OT-Observatory-CME-Deck.pptx** — 22 slides, 5 acts, Even brand, full speaker notes. Slide 6 = live demo moment; slide 12 = Grantcharov evidence (Jung et al. Ann Surg 2020: median 20 errors, 138 auditory distractions/case, 64% cognitive distraction; Nensi Cureus 2021; 30-day-deletion/blurring posture); slide 14 = the Covenant read-aloud centerpiece; slide 18 buries Path A/B. CME repositioned as "the consultation his letter called for."
4. **The-Cost-of-Not-Learning-OT-Observatory-Whitepaper.docx** (+4 figure PNGs + `OT-Observatory-models.py`) — 13pp, four chained public-data models, every India multiplier a labeled assumption (no EHRC data exists — that absence is the thesis). Base case: 750 cases/yr → ~15,000 errors, ~6,000 events, 108 AEs, **39 preventable AEs/yr**, ~4 fatal-consequence; burden **₹44.5L/yr** (₹9.9L–₹2.17Cr) + ₹30L capacity; Year-1 cost ₹4.3L → **break-even at 9.7% = avert ~4 of 39**; steady-state 4%. Reproducibility appendix. v0.9 — V still owes a sanity-check on volume/bed-day/OR-hour assumptions.
5. **Nagaraj Letter Response Checklist** — Google Doc (id `1eZ6zJ3JxnCbfHq76Bke1xtl06EVKPZ8-7z6Uv410B4Q`), 13 items A1–F13 with done-when tests.
6. **What Are Next loaded:** goal `58b61511-760c-4ab5-b5b5-f48d397f2685` "Convert consultant resistance into co-authored OT Observatory governance" (Q4 2026, Clinical Gov domain) with Rumelt kernel + 3 coherent actions (0–30/30–90/90–180d) linked to the existing **OT Black Box initiative** `fb17de64-b86e-4783-9147-5e8817622d1f`; 13 tasks [A1]–[F13] (F11 reply = priority 1; C7 HR check = priority 1, largely ANSWERED by the gap analysis — see §4).
7. **CGC-Launch-Checklist-and-Committees-PRD.md** — Part 1: paper-first launch (Phase 0 five decisions → ToR → election → inaugural meeting with 3 agenda items → 2 paper cycles); Part 2: Committees module PRD (9 tables, secretary meeting workspace, portal Governance tab, ~12 MCP tools; acceptance = 3rd CGC meeting runs end-to-end in-system). **4 open decisions:** chair (MS vs hospital MD), elected-seat count, confidential-minutes handling (recommend redacted-single), retroactive batch privilege ratification (recommended).
8. **Committees-Module-Code-Implementation-Plan.md** — grounded in a full clone/read of `even-elo` (231 TS files). Facts: inline append-only migrations (28 so far → new = `029_committees`); house API pattern = `api/incidents/route.ts`; MCP = single `TOOLS` array + `runTool` in `src/app/api/mcp/route.ts`; two auth worlds (`epi_session` admin JWT / `epi_physician_session` portal); roles via `ROLE_META` (add `committee_admin`; do NOT overload `sgc_member` = read-only "Site Governance Officer"); **the ShellV2 sidebar already carries a "Councils → Meetings & Actions [soon]" teaser referencing an "R5 PRD §4-5" that is NOT in the repo — find and reconcile before building.** `sql_execute` MCP tool = day-one CGC seeding escape hatch. Est. 7–10 days across 5 steps. This is the prime **Claude Code kickoff candidate** — but the PRD open decisions must be settled first (no-open-issues rule).
9. **Councils-Module-Mockup.html** — 4-screen interactive hi-fi mockup in exact even-elo tokens (Inter, brand teal #0f766e, stone, tier chips): Councils home, CGC page, meeting workspace (outcome buttons, auto ref-nos, live quorum computation, one-tap pull panels), Doctor Portal Governance tab with raise-an-item. Built for non-technical secretary/chair use.

## 3. The legal gap analysis (delivered in-chat this session — NOT yet a formal doc)

All 8 documents from V's "Law Review" folder read in full. **Verdict: the existing paper does NOT cover the Observatory, and prior consent claims collapse:**
- Patient side: only §8 of the procedure consent (photo/video **of the procedure**, education/training/publication/QI, "identity not disclosed"). **No audio. No room-wide/identifiable-at-induction capture. No retention, AI-processing, or processor disclosure.** Hospitalization consent: zero recording language.
- Staff side: Employment Contract "Employee Surveillance" = IT monitoring + security CCTV "**overtly or covertly**" for business-interest protection — wrong purposes, and the covert language is toxic to the covenant. **Entity split:** employment contract = Even Healthcare Pvt Ltd (Mayank signs); ALL doctor agreements (FT/PT consultant, both VC formats, junior doctor) = Balloon Healthcare Pvt Ltd (Animesh Roy signs) and contain **NO recording/surveillance clause at all**. Consultants like Nagaraj signed nothing about OR recording; the registrar wearing the PLAUD pin signed nothing.
- **PLAUD = undisclosed third-party cloud processor** (likely cross-border). Strong recommendation pending V's decision: kill this gap by architecture — local Whisper-class transcription on the mini.
- The "Legal requirements for recording in clinical settings" memo = Even's OWN unanswered questions to counsel, revealing broader ambitions (OPD manners-monitoring, termination-on-evidence staff monitoring, licensing/selling de-identified data) — **politically radioactive**; the charter must explicitly firewall the Observatory from these uses (concrete referent for Nagaraj Q4 scope-creep).
- **Track A is unimpeded** (existing medical-record + staff-generated data). Gaps G1–G4 block Track B; G5–G7 (entity/fiduciary, overt-only statement, DPDP notice/withdrawal/retention/grievance apparatus) block charter ratification.
- Build list: Patient OT-Recording Consent v0.1; staff/consultant Observatory participation addendum ×4 template flavors (doubles as the individual-consultation instrument); PLAUD DPA or on-prem decision; DPDP notice + retention schedule (folds into C6 DPIA); entity resolution in charter.

## 4. Access / MCPs (this project)

- **Governance** (governance.evenos.app/api/mcp): sql_query/sql_execute, physicians, incidents (both domains), RCA patterns, portal announcements. Committees tools land here after the build.
- **What Are Next** (next.evenos.app): board = Clinical Gov domain → OT Black Box initiative; ids in §2.6.
- **Google Drive**: checklist doc + "Law Review" folder (`1pljiPiTeFfYuT_oL_nZgx_BewodZFeJJ`). Note: folder-content listing lagged badly once — prefer direct uploads for document analysis.
- **Plaud** MCP: transcripts (future: meeting minutes pipeline; OR audio pending consent instruments).
- Repo: `github.com/vinaybhardwaj-commits/even-elo` — public, clones without auth.

## 5. Strategic state in one paragraph

Nagaraj's letter is a positioning document seeking co-authorship, not opposition; the play is structural inclusion (convenor invitation) executed through a formalized CGC whose founding use-case is the Observatory charter built from his own 11 questions, with the covenant (his rec 8) written in verbatim. Banerjee gets a named seat before the two consolidate an outside position. The whitepaper is the evidence case; the CME is repositioned as the consultation he demanded; the gap analysis converts "Track B waits for governance" from concession into legal necessity — which strengthens V's hand. The New View argument throughout: memory-based review is structurally unjust; the synchronized record is the *precondition* for Just Culture, and data protects the sharp end.

## 6. IMMEDIATE OPEN WORK (ordered; owed items marked ⚑)

1. ⚑ **Reply email to Nagaraj** — V is handling personally (F11). Everything else assumes it lands.
2. ⚑ **Formal legal gap-analysis document + the two consent instruments v0.1** (patient OT-recording consent; staff/consultant participation addendum ×4 flavors) — offered, accepted in principle, NOT yet built. This is the C5 counsel briefing pack.
3. ⚑ **Biomed one-pager** (4 questions for the Mindray engineer: exact models, spare data port, gateway/HL7 licence owned?, protocol) — owed twice this session, never built. Resolves Path A/B before the CME.
4. **Locate the R5 PRD** referenced in `HomeExtras.tsx` ("Councils teaser §4-5") and reconcile with the Committees PRD before any code ships.
5. **Settle the 4 Committees-PRD decisions** (chair, seats, confidential minutes, ratification mode) + **CGC Phase 0 five decisions** → then draft the **ToR** (next paper artifact; blocked only on the chair decision).
6. **Claude Code kickoff for migration 029 + Committees module** — after items 4–5 (no-open-issues rule). Implementation plan is kickoff-ready otherwise.
7. **Survey v1.0**: three remaining decisions (mandatory?, timestamp precision, Rounds-form delivery) → spec as Rounds form.
8. **Whitepaper v1.0**: V sanity-checks the three big assumptions (750 cases/yr, ₹12k bed-day, ₹15k OR-hour); then it goes to the governing counsel.
9. **PLAUD decision**: on-prem transcription (kills gap G4 by architecture) vs. DPA + disclosure paperwork.
10. **Demo refinement round** (offered): visual fidelity, framing, extra sources on the scrubber.
11. Downstream once charter exists: pilot protocol registration (E9), DPIA (C6), consultant election, Track B build (capture box, cameras/port, time-sync clap protocol).

## 7. Key docs (companions to this master)

- `OT-Observatory-Case-Review-Demo.html` — the projector demo
- `OT-Observatory-Event-Survey-v0.1.md` — survey instrument + open decisions
- `OT-Observatory-CME-Deck.pptx` — the pitch
- `The-Cost-of-Not-Learning-OT-Observatory-Whitepaper.docx` + `OT-Observatory-models.py` + fig1–4 PNGs
- `CGC-Launch-Checklist-and-Committees-PRD.md` — Part 1 launch, Part 2 PRD
- `Committees-Module-Code-Implementation-Plan.md` — the repo-grounded build plan
- `Councils-Module-Mockup.html` — 4-screen UI mockup
- Google Doc: *OT Observatory — Nagaraj Letter Response Checklist* (13 items, done-when tests)
- What Are Next: goal + kernel + 13 tasks under Clinical Gov → OT Black Box

(End of carryover. On spin-up: verify What Are Next task states and the even-elo HEAD before trusting this doc; report the delta; then ask V which open-work item is the session's focus.)
