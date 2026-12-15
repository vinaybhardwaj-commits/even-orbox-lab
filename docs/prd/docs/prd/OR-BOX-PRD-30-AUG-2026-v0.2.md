# Even OR Box
**Product Requirements Document** · v0.2.1 · 8 Oct 2026 (amendment A1: continuous capture; base v0.2 30 Aug 2026)

Designer: Grantcharov (v0.1 draft) · Orchestration edits: this thread
Audience: engineering build (Claude Code) + engineering discussion at Even
Status: **decisions settled, kickoff-ready** — supersedes v0.1 (uploaded 30 Aug 2026) in full

---

## Decisions log (settled by V, 30 Aug 2026; D11 added 8 Oct 2026)

These decisions are final. The builder must not reopen them. Post-hoc flags go in the build report, not into silent reinterpretation.

| # | Decision | Ruling |
|---|---|---|
| D1 | Primary demo pack | **Synthetic neurosurgical case is primary.** One real Track-A case (physio + documents, schematic visuals) enters later through the adapter path as the "works on our hospital's data" proof. |
| D2 | t=0 | **Superseded 8 Oct 2026 by D11.** (Was: t=0 = first durable capture, the anaesthetist's switch.) |
| D3 | Repo | **New standalone repo** (`or-box-demo`). Not inside even-elo. Deployable to Vercel. |
| D4 | Demo extras | **All four in**: role switcher, live LLM assistant, clip vision, second specialty case. Build order: core slice → role switcher → clip vision → second case. If time runs short, drop from the end and flag. |
| D5 | LLM | **Claude Opus via OpenRouter** behind a provider-agnostic adapter (`composeAnswer()`), model id configurable by env var. Extractive fallback when no key is present, clearly labeled — never fake a model. |
| D6 | Secrets | `OPENROUTER_API_KEY` and `ORBOX_MODEL_ID` are env vars. Names only in code and docs. The key never appears in the repo, chat, or build report. |
| D7 | Consent state (updates July carryover) | **All signatures and consents are in place** (patient recording consent, staff/consultant participation addenda). The July legal-gap blocking of Track B is superseded. Capture has not started yet; no real AV exists as of 30 Aug. |
| D8 | Real-data path | One real case's Mindray/monitor export (Path A) or scanned anaesthesia chart extraction (fallback) by ~12 Sep, run through the §6.4 adapter. Biomed one-pager issued 30 Aug. |
| D9 | De-identification | **Any real data entering the demo pack is pseudonymized first**: no names or initials, dates shifted, header genericized. Treatment consent covers care, not investor demos. Non-negotiable. |
| D10 | Dual rail | Demo ships **clinical rail only** with a SIMULATED banner, per v0.1 §4. QI rail stays specified, not built. |
| D11 | Continuous capture (8 Oct 2026) | ORBoX recorders (ORB2, ORB3, any future box) record **continuously**. There is no start/stop switch for the anaesthetist or anyone else. Per-case packages are **cut** from the continuous tape by case binding, and case t=0 comes from that binding (§6.1). The July "clinician holds the switch" line is retired for capture. Governance moves to binding, access and retention (§10). |

Open items §12.1 (where the attested reduction lives before EvenOS) and §12.4 (full-AV retention, counsel) remain open — they gate **live**, not the demo. §12.8 (name) stays open; "Even OR Box" is the working title.

---

## How to read this

This is the product. Not screenshots, not a backlog dump.

Two horizons, one object:

1. **Demo** — a clickable case film + grounded assistant on one simulated neurosurgical operation, with a data pack shaped like real hospital exports.
2. **Live** — the same object, identified, bound to a real encounter, fed by Even's OR systems, written into that patient's care.

The demo is a *slice of the live system*, not a throwaway prototype. If a choice only works in the demo, it is marked **demo-only**. If a choice is load-bearing for live, it is marked **live-critical**.

## 1. One-liner

Even OR Box is a **time-aligned case film** of an operation, bound to **that patient's encounter**, plus a **grounded assistant** that can only speak from the film.

It exists so the rest of this admission is based on what happened in the room, not on what was dictated afterwards.

## 2. The problem

The operating room is the most instrumented room in the hospital and the least faithfully recorded. What enters the chart is a surgeon's recollection, written after the fact, in the surgeon's interest. Langerman's line is the product brief: *instead of crazy big data, we have post hoc recollection.*

Grantcharov's OR Black Box (Surgical Safety Technologies) already solved capture. Room cameras, field video, ceiling mics, anesthesia monitors, device feeds, environment. AI then derives phases, clips, tags (hypotension, hypoxia, hypothermia, checklist, bleeding, disruptions), and a dashboard. Hospitals review 2–4 clips in video-based multidisciplinary rounds and enhanced M&M.

Then Grantcharov **refused the clinical rail**. Faces blurred, voices distorted, AV deleted in 30 days, kept off the chart, kept out of court. The system is for the next hundred patients, not this one. That refusal is why surgeons eventually tolerate it. It is also why it cannot improve *this* admission.

Even's bet is the rail he would not build: **identified artefacts, on this encounter, used before the patient leaves PACU.**

EvenOS does not exist yet. Even OR Box does not wait for it. Live, EvenOS consumes the Box. The Box does not assume EvenOS.

## 3. What this is not

| Not this | Why |
|---|---|
| A DICOM / PACS viewer | Wrong noun. DICOM is spatial stacks (window/level, MPR). OR artefacts are a **clock**. Field video, room video, audio, vitals, devices, tags share one playhead. Closer to a flight-data replay than to OHIF. |
| SST / OR Black Box | They own QI. We own this patient. Same *kinds* of artefacts, opposite product. |
| Intra-op real-time coaching (v1) | Capture can be live. The product we ship first is **post-case**, minutes to hours, not a coach in the surgeon's ear. |
| A punishment or litigation recorder | If staff believe that, they unplug cameras. Dual rail is cultural, not decorative. |
| EvenOS | EvenOS is the EMR. This is an encounter-bound case film the EMR can hang. |
| A four-hour tape the night team must watch | The default object is a **reduction**: timeline, watch list, 4–6 clips. The player is for when someone needs the film. |

DICOM still exists as an **export**, not as the viewer. A still or a short endoscopic series that is actually an image (unexpected finding, implant, specimen) can be promoted into PACS and opened in the hospital's existing viewer. Do not build one.

## 4. Dual rail — non-negotiable

Two products share capture. They must not share identity, retention, or UI.

```mermaid
flowchart LR
  Capture[OR capture] --> Clinical[Clinical rail]
  Capture --> QI[QI rail]
  Clinical --> Chart[Encounter in the chart]
  Clinical --> Team[Treating team only]
  Clinical --> LLM[Grounded assistant]
  QI --> Blur[Blur + voice distort]
  QI --> Delete[AV deleted ~30 days]
  QI --> MM[M&M / VB-MDR]
```

| | **Clinical rail** (Even OR Box) | **QI rail** (Grantcharov-style) |
|---|---|---|
| Identity | Patient identified. Staff identified to the treating team. | Faces blurred, voices distorted. |
| Bound to | This encounter. | Aggregate, de-identified, OR-level. |
| Lives in | Chart / EvenOS (when it exists). | QI platform. Never the chart. |
| Retention | Chart retention (years), with a **reduction** as the legal object. Full AV may be shorter; decide with legal. | AV ~30 days, then gone. |
| LLM | Answers about this patient. Cites timestamps. | Population patterns, not "what happened to Mr X." |
| Who | Treating team, then patient/family via a mediated summary. | Multidisciplinary review, M&M. |
| Human gate | Anything that becomes chart is **attested**. | Facilitated review, systems not people. |

**Live-critical:** if engineering stores identified video in the same bucket as de-identified QI clips, or lets the assistant quote a blurred M&M clip into the chart, the product is dead. Design the two rails as two stores, two access policies, two UIs. Capture may be shared. Nothing downstream is.

Demo ships **only the clinical rail**, with a loud `SIMULATED` banner. QI rail is specified, not built (D10).

## 5. Who it is for, and when

Design for the 2am user first. If it works there, the surgeon's evening review is easy. If you design for the surgeon's desktop, the night team will not open it.

### 5.1 Primary jobs (clinical rail)

| Who | When | Job | They must not have to |
|---|---|---|---|
| PACU / ICU nurse | Minutes after case | Know what to watch, why, and who to call | Watch the operation |
| Intensivist / on-call | 02:00, new fever / hypotensive / neuro change | Ask "what happened with X?" and land on the minute | Hunt through an op note |
| Operating surgeon | Same evening | Confirm the reduction is true, attest, clip anything the note missed | Re-watch four hours |
| Anesthetist | Handoff | The vitals story is in the film, not in a verbal | Re-plot the AIMS screen from memory |
| Ward team, next morning | Rounds | Watch list is already in the chart | Call the surgeon to "decode" the op note |
| Patient / family | Post-op conversation | Plain-language summary of what actually happened | See staff faces, hear raw audio, watch blood |

### 5.2 Secondary (QI rail, live, not demo)

Facilitator pulls 2–4 clips into video-based multidisciplinary review. Ground rule: systems, not people. This is SST's product. Specify the seam (how a clinical clip gets *copied, de-identified, and expired* into QI). Do not build QI in v1.

### 5.3 Anti-user

Hospital admin opening a named recording to discipline a nurse. That path must be hard: clinical rail is treating-team only; QI rail cannot re-identify. Legal holds are a later policy, not a feature of the demo.

## 6. The object: a case package

Everything in the product is a **case package**: one operation, one clock, many tracks. This is the schema hospital data must fit. Demo and live use the same package. Only the producer changes (synthetic writer vs ingest adapters).

### 6.1 Clock — live-critical

One canonical timeline:

- Capture is **continuous** (D11). The recorder never stops. The room tape keeps its own NTP wall clock (IST, stored with UTC) and an index.
- A **case** is a window cut from that tape by case binding. The manifest records `case_id`, `window_start` and `window_end` (IST plus UTC), and `binding_method` (`booked_slot` | `booked_slot+activity` | `mark` | `manual`). The window includes pre-roll and post-roll (default 15 min each side, tunable) so nothing is lost when the booking is off.
- Case **`t=0`** is declared in the manifest with `t0_method`. Precedence is `mark` first (an explicit clap, spoken "mark" or tap seen in at least one track), then `activity_onset` (audio or video onset inside the booked slot plus pad), then `booked_start`. The surgeon or a delegate may correct t=0 at attest, and the correction is versioned.
- Every sample, utterance, event, and frame has `t_rel_ms` and `t_abs` (UTC).
- Tracks may start and end at different times (room camera on before incision; field camera only during laparoscopy/microscopy). Gaps are first-class, not interpolated as if the patient vanished.
- Drift between devices is expected. Ingest records `clock_offset_ms` per source. The player plays the **aligned** clock, and a debug inspector (engineering, not clinical) can show raw offsets.

If the clocks do not agree, the assistant will cite the wrong minute. This is the hard engineering problem. UI cannot paper over it.

### 6.2 Raw tracks (what capture produces)

| Track | Typical source at Even | Demo stand-in |
|---|---|---|
| Room video | 1–4 wall/dome cameras | Timestamped schematic room (top-down), not a YouTube rip |
| Field video | Microscope / endoscope / lights / overhead | Timestamped schematic field + phase label |
| Audio | Ceiling and/or boom | Optional. Demo may omit waveform and keep transcript only |
| Physiology | AIMS / monitor: HR, ABP or NIBP, SpO2, etCO2, temp, optionally BIS, UO | 1 Hz series with real-feeling events, not flat lines |
| Devices | Energy device, drill, microscope, neuronavigation, implants | Event log: on/off, fires, alarms |
| Environment | Door, noise, people count if available | Sparse events (door, alarm) |
| Case metadata | HIS / OR schedule: procedure, side, ASA, team **roles** | Simulated case header |

No real names, MRNs, or identifiable faces in the demo pack. Real data entering the demo pack is pseudonymized per D9. Live: MRN + encounter id live on the clinical rail only.

### 6.3 Derived artefacts (what people actually use)

These are the product. Raw tracks are evidence.

| Artefact | What it is | Who attests |
|---|---|---|
| Phases | Induction, timeout, incision, dissection, critical step, closure, emergence | Model proposes, surgeon can correct |
| Events / tags | Hypotension, hypoxia, hypothermia, bleed, loss of view, checklist item, disruption, near-miss / resilience | Model proposes; hypotension etc. can be rule-based from the series |
| Clips | `start`, `end`, `label`, `why_this_patient` | Surgeon pins 4–6 for the chart |
| Transcript | Speaker **role** + timestamp + text | ASR proposes; demo ships a gold transcript |
| Intra-op timeline | Ordered, attested, chart-grade narrative of what happened | Surgeon (or delegate) attests |
| Watch list | "Watch for X because Y at t=" | Surgeon attests; night team consumes |
| Handoff | PACU/ICU packet: airway, blood loss, pressors, neuro exam at close, open issues | Anesthesia + surgery attest |
| Family summary | Plain language, no staff identity, no gore | Surgeon attests before it can be shown |

**Grounding rule:** the assistant may only cite derived artefacts and the raw samples those artefacts point at. It may not invent a bleed that is not tagged or visible in the pack.

### 6.4 Folder contract (so hospital data can drop in)

```
cases/<case_id>/
  manifest.json          # case window, t0 + t0_method, binding_method, sources, offsets, channels
  meta.json              # team roles, ASA, times, SIMULATED
  tracks/
    physio.csv           # t_rel_ms, hr, abp_sys, abp_dia, spo2, etco2, temp
    transcript.jsonl     # t_rel_ms, t_end_ms, role, text
    devices.jsonl
    environment.jsonl
  derived/
    phases.json
    events.json
    clips.json
    timeline.md          # or structured JSON
    watchlist.json
    handoff.json
    family_summary.md
  media/
    room.webm            # optional
    field.webm           # optional
```

When Vinay brings hospital exports, engineering writes **adapters** into this shape. The player and assistant do not change. That is the whole point of the demo data model.

Ask hospital IT for, in this order:

1. AIMS / monitor export for one case (CSV or vendor dump) with timestamps.
2. Field recording (microscope/endoscope) for that case, if it exists at all.
3. Room camera, if any.
4. OR schedule / case header from HIS.
5. Audio last (hardest to process, worst quality from ceiling mics; SST themselves quote ~15% error on checklist ASR).

## 7. UX — three surfaces, one case

Most products of this type fail by opening on the player. Ours opens on the **reduction**. The player is a drill-in. The assistant is how you travel.

### 7.1 Surface A — Encounter card (default)

Lives on the patient's operative encounter. This is what PACU sees. This is what rounds see.

**Layout (desktop, dense, clinical, not SaaS marketing):**

- Header: procedure, side, date, duration, team roles, **SIMULATED** (demo) / patient identifiers (live, treating-team only).
- Attestation chip: `Draft` / `Attested by <role> at <time>`. Draft is not chart.
- **Watch list** — top, not buried. Each row: condition, because (event + time), action. Time is a link.
- **Timeline** — a short attested narrative, each beat a link into the player.
- **Clips** — 4–6 cards, poster frame, label, duration, "why this patient." Click plays that span in the player, in a drawer or split, not a new app.
- **Handoff** — PACU/ICU block, copyable, already the verbal.
- Assistant dock — right side or bottom, collapsed to a prompt: "Ask this case."

**What is absent:** a giant video. A DICOM toolbar. A dashboard of "auditory disruptions per hour" (that is QI). Population stats.

**Mobile:** watch list + assistant only. Player is possible but secondary. Night team is often on a phone.

### 7.2 Surface B — Case player (review)

Opened from a clip, a timeline beat, an assistant citation, or "Open film."

**The playhead is the product.**

```
┌─────────────────────────────────────────────────────────────┐
│  FIELD visual          │  ROOM visual (smaller)             │
│                        │                                    │
├─────────────────────────────────────────────────────────────┤
│  Vitals tracks (HR, ABP, SpO2, etCO2, temp) — shared x-axis │
├─────────────────────────────────────────────────────────────┤
│  Event ticks  ▌timeout ▌bleed ▌hypotension ▌closure         │
├─────────────────────────────────────────────────────────────┤
│  Transcript, current utterance highlighted, role-labelled   │
├─────────────────────────────────────────────────────────────┤
│  ▶  01:14:12   ────────●────────────────────  04:02:00      │
│     clips on the scrubber as marks                          │
└─────────────────────────────────────────────────────────────┘
```

Interaction:

- Space = play/pause. J / L or arrows = skip 5 / 10s. Home/end = start/end of current clip.
- Click an event tick, clip mark, transcript line, or vitals excursion → all tracks seek together.
- Hover a vitals excursion → tooltip of values + linked event if one exists.
- "Loop this clip." "Pin to chart" (surgeon).
- Gaps in a track show as a hatched absence, never a freeze-frame pretending to be live.
- Audio: if present, a thin waveform; if not, a "now speaking" pill on the transcript.

**Visual tone:** dark, quiet, like a well-made monitor. Timecode always visible. No decorative gradients. Field visual is the hero; room is context (who entered, door). Vitals are clinically plotted (same conventions as the anesthesia record: ABP red, SpO2 cyan, HR green — match Even's existing monitor colours if they exist, do not invent a new palette).

**Do not:** window/level, invert, length/angle tools, series browser, hanging protocols. Those are how you accidentally build a PACS.

### 7.3 Surface C — Grounded assistant

Default way to *travel* the film. Not a chatbot with a personality. A retrieval instrument.

**Contract:**

- Answers only from this case package.
- Every claim that refers to the operation has a **citation**: `{t_start, t_end, artefact_id, quote or values}`.
- Clicking a citation seeks the player to that span and highlights the track.
- If the pack does not contain it: "Not in this film." Never a guess.
- Separate the **chart draft** (timeline, watch list, family summary) from **chat**. Chat is ephemeral. Chart drafts require attestation.

**Questions that must work in the demo** (acceptance tests, not marketing copy):

1. What happened with the blood pressure?
2. Was the timeout done?
3. What should PACU watch for?
4. When was there bleeding / loss of view?
5. Summarise for the family in plain language.
6. (Stretch) Did anesthesia tell surgery about the hypotension, and did surgery respond?

**Failure modes to design for:**

- Hallucinated event → blocked by retrieval. Show sources or refuse.
- Right fact, wrong time → worse than a refusal. Prefer span citations over point citations.
- "Is this malpractice?" → refuse. The assistant is clinical, not legal.
- "Who screwed up?" → refuse on both rails. Clinical rail can say what role said what. It does not score people.

**LLM architecture (product constraint, not a model pick):**

Do not dump four hours of video into a context window. Retrieve: phases overlapping the question, events, transcript windows, vitals summaries over those windows, clip notes. The model composes. Vision on a clip is allowed as a *second* retrieve ("describe this 20s field span") and must still be cited as `clip:…`.

Provider: OpenRouter behind a provider-agnostic adapter, Claude Opus default, env-configurable (D5). Offline/extractive mode when no key is present: template answers from the pack for the six questions, plus keyword retrieve, clearly labeled as extractive. Do not fake a model.

### 7.4 Three canonical flows

These are the demo script. If engineering only has time for one walkthrough, it is these.

**Flow 1 — PACU, T+20 min (default surface)**
Case just closed. Anesthesia and surgery have attested a draft, or the system has proposed one. PACU nurse opens the encounter, reads four watch-list lines, opens the hypotension clip because the patient is 88 systolic, sees the intra-op span and the pressor, does not open the full film.

**Flow 2 — 02:00 query**
Night intensivist: patient more drowsy than expected. Types "what happened with blood pressure and when did they close?" Assistant cites two spans. Intensivist clicks the second, watches 40 seconds of field + vitals, orders accordingly. Total time in the product: under two minutes.

**Flow 3 — Evening attest (surgeon)**
Surgeon opens the proposed timeline, plays two clips that look wrong, edits a sentence, pins a third clip, attests. Family summary generates from the attested timeline, not from chat.

M&M / QI is **not** a demo flow.

### 7.5 States

| State | Meaning | UI |
|---|---|---|
| Capturing | Recorder always on (D11); case window open | Live: an always-on "room recording" indicator in the OT (an indicator, not a switch). The case shows "in window" once binding opens. No assistant yet, or assistant on the live tail only. |
| Processing | Deriving phases/events | Skeleton reduction, "not ready to attest" |
| Draft | Derived, unattested | Banner: not chart. Assistant may still query the pack |
| Attested | Chart object | Watch list and timeline are canonical |
| Amended | Post-attest correction | Versioned. Night team sees latest attested |
| QI copy | De-identified clone | Different app, different URL, no patient name |

No start/stop control exists for any role (D11). The staff-trust requirement (§10) is met by an always-visible indicator plus a posted notice of who can see clinical-rail tape and how long out-of-case tape is kept.

## 8. Demo versus live

| | Demo | Live |
|---|---|---|
| Purpose | Make the object real enough to argue with, and carry the 22 Sep investor demo | Care |
| Cases | One simulated neurosurgical case (elective supratentorial craniotomy), one second-specialty case (lap cholecystectomy, D4), one real Track-A case via adapter (D1, D8) | Every case in equipped rooms, opt-out policy TBD |
| Identity | `SIMULATED` on every surface; real case pseudonymized (D9) | Real encounter, treating-team ACL |
| Media | Schematic field/room with timecode, or generated visuals. No scraped surgical video. | Real room + field |
| Physio | Hand-authored 1 Hz series with at least: timeout, a hypotensive span, a bleed or brain-shift/loss-of-view, a disruption, a near-miss that was caught | AIMS adapter |
| Assistant | Grounded on the pack; Opus via OpenRouter; extractive fallback | Grounded on the pack + clip vision |
| EvenOS | None. Standalone app. | Encounter object the EMR hangs |
| QI rail | README only | Separate store + expiry job |
| Success | V can run the three flows and disagree with the design in specific terms; the object holds up on the 22 Sep call | A PACU nurse uses the watch list without being asked |

**Demo non-goals:** login, multi-tenant, billing, real cameras, DICOM export, mobile-native, live intra-op streaming, model training.

**Demo case beats (normative — the synthetic pack must contain all six):**

- Timeout incomplete, then completed (checklist is the classic Grantcharov finding; we use it clinically: "was timeout done?").
- Hypotension during a critical cranial step, anesthesia calls it, surgery acknowledges, pressor, recovery. Tests cross-track citation.
- Brief bleed / loss of view. Tests field + event + clip.
- Door/alarm during microscope work. Tests environment. In the clinical rail this is only relevant if it changed the case; do not turn the demo into a distraction dashboard.
- Near-miss (e.g. laterality or implant/count) caught by the nurse. Tests resilience, not just failure.
- Emergence and a neuro finding at close that belongs on the watch list (new weakness, seizure, CSF leak risk). Tests "this patient" not "this specialty's KPI."

## 9. Architecture (logical)

```mermaid
flowchart TB
  subgraph Capture
    Cam[Room + field cameras]
    Mic[Mics]
    AIMS[AIMS / monitors]
    Dev[Devices / HIS]
  end

  subgraph Ingest
    Align[Clock align + offset map]
    Pack[Case package writer]
  end

  subgraph Derive
    Rules[Physio rules: hypo / hypoxia / hypothermia]
    ASR[ASR + diarize by role]
    CV[Phase / bleed / instrument models]
    Human[Human correct + attest]
  end

  subgraph Stores
    Clinical[(Clinical pack store)]
    QI[(QI store, de-id, TTL)]
    Chart[(Chart reductions)]
  end

  subgraph Serve
    Player[Case player]
    Card[Encounter card]
    RAG[Retrieve over pack]
    LLM[Composer LLM]
  end

  Cam --> Align
  Mic --> Align
  AIMS --> Align
  Dev --> Align
  Align --> Pack
  Pack --> Rules
  Pack --> ASR
  Pack --> CV
  Rules --> Human
  ASR --> Human
  CV --> Human
  Pack --> Clinical
  Human --> Clinical
  Human --> Chart
  Clinical -->|copy, blur, expire| QI
  Chart --> Card
  Clinical --> Player
  Clinical --> RAG
  Chart --> RAG
  RAG --> LLM
  LLM --> Card
  LLM --> Player
```

### 9.1 Layers

1. **Capture** — live: existing Even OR hardware where possible; do not start by buying SST. Demo: skip, ship a pack.
2. **Ingest / align** — the hard layer. Per-source clocks, offsets, missingness. Output: case package.
3. **Derive** — start dumber than SST. Rules on physio are honest and shippable. ASR with role labels. Phases can be manual in demo, model later. Computer vision is a live increment beyond clip-describe.
4. **Attest** — the only write into "chart." Versioned.
5. **Serve** — player is a time viewer over the pack. Assistant is retrieve-then-compose. Encounter card reads attested reductions.
6. **QI fork** — copy, de-identify, TTL. Live-only.

### 9.2 What the demo must implement (slice)

- Pack reader for the folder contract in §6.4.
- Encounter card + player + assistant on the primary case.
- Citations that seek.
- Attest as a **state change** (even if auth is fake).
- SIMULATED banner.
- Role switcher (D4).
- Clip vision via the adapter (D4).
- Second specialty case pack (D4).

### 9.3 What the demo may fake

- Auth (role switcher stands in for ACL).
- Capture and ingest.
- Real models for derive (gold derived JSON in the pack).
- EvenOS integration (standalone).

### 9.4 Live increments, in order

1. AIMS adapter for one real case (physio + header). Schematic video still OK. **(Pulled forward into the demo window per D1/D8.)**
2. Field video in the same clock.
3. Attested reductions written somewhere the rest of the hospital can see (even a PDF in the existing EMR if EvenOS is not ready).
4. Room video + audio.
5. ACL = treating team.
6. QI fork.
7. Clip-level vision on real footage.
8. Third specialty (events are typed, not hard-coded to "brain").

### 9.5 LLM grounding, more sharply

Index, per case:

- Events (type, span, payload)
- Transcript windows (~30–60s)
- Phase list
- Clip notes
- Vitals summaries per phase and per event (min/max, time below threshold)
- Attested timeline sentences

Query → retrieve top spans → compose answer with mandatory citations → UI binds citations to the playhead.

The model never sees another patient. No hospital-wide memory in v1. No "in our last fifty craniotomies." That is QI.

## 10. Privacy, safety, legal

These are product requirements, not an appendix.

- **Demo primary pack is synthetic.** Banner on every surface. No real footage, no real names.
- **Real data in the demo pack is pseudonymized first (D9).**
- **Clinical rail access** = treating team for that encounter. Not the whole hospital. Not "anyone with the OR number."
- **Attestation** = the legal act. Drafts are not discoverable as the medical record if legal agrees; this needs Even's counsel, not this PRD. Until then, treat drafts as PHI anyway.
- **Assistant output is not the record** until pasted into an attested artefact.
- **No scoring of named people** in either rail. (This is the bridge to the July Covenant — same commitment, same wording discipline.)
- **Family summary** is a separate artefact, attested, no staff faces, no raw audio, no graphic field video by default. Link out to a clinician for the conversation; do not auto-send.
- **Retention:** counsel decides full-AV length on the clinical rail. Product recommendation: keep the **reduction** for the life of the chart; keep full AV only as long as it is useful for this admission plus a short tail (complication window), unless a hold is placed. Do not copy SST's 30-day deletion onto the clinical rail — that deletion is how they stay off the chart. We are on the chart.
- **Out-of-case tape** (between bound case windows) is never part of a case package, is never indexed for the assistant, and expires on a short TTL (proposal: 7 days; counsel to confirm). Continuous capture makes this a governance item, not a technical one.
- **Sabotage is a design input.** SST sites unplugged cameras. If live feels like surveillance, capture dies. Visible: who can see identified film, for how long, and that QI cannot re-identify. Put that in the UI, not a policy PDF.
- **Consent state:** all patient and staff/consultant instruments signed as of Aug 2026 (D7). The demo does not depend on them; live capture does, and they are in place.

## 11. Success

**Demo is successful when** V can sit with engineering, run the three flows in §7.4, and the argument is about a specific beat ("watch list should lead with neuro finding, not hypotension") rather than "I don't know what this is" — and the same three flows hold up on the 22 Sep investor call.

**Live is successful when** a PACU nurse uses the watch list on a real case without being asked, and a 2am query lands on the right minute.

**Failure:** a beautiful player nobody opens because the default surface is still the op note.

## 12. Open questions — status after v0.2

1. Where does the attested reduction live before EvenOS exists? **OPEN — gates live, not demo.**
2. What does Even actually capture today? **Partially answered: nothing captured yet (D7); Mindray Path A resolution owed via biomed one-pager (D8).**
3. Clock source of truth. **SETTLED (D11, supersedes D2): case t=0 from case binding (§6.1).**
4. Full-AV retention on the clinical rail. **OPEN — counsel.**
5. Role switcher in the demo. **SETTLED (D4): build it.**
6. Vision on clips in the demo. **SETTLED (D4): build it, via the adapter.**
7. Second case in the demo pack. **SETTLED (D4): build it, lap cholecystectomy.**
8. Name. **OPEN — "Even OR Box" working title.**

## 13. Decisions v0.1 asked engineering to accept or reject — all ratified 30 Aug

1. The noun is a **case film on a clock**, not a DICOM study. ✔
2. Default UI is the **reduction** (watch list, timeline, clips), not the player. ✔
3. Assistant is a **retriever over this pack**, citations seek, refusal is a feature. ✔
4. **Dual rail** is two stores. Demo builds clinical only. ✔
5. Demo and live share the **case package** in §6.4. Hospital data enters through adapters, not through a rewrite. ✔
6. Demo primary case is **one simulated neurosurgical operation** with the beats in §8. ✔ (Plus second case and real-case adapter per D1/D4.)
7. Computer vision is **not** a demo gate. Physio rules + gold transcript + tagged events are. ✔ (Clip-describe vision is in scope as an extra, sequenced last with the second case.)
8. Grantcharov does not write this. Engineering does. This document is the brief. ✔

---

## 14. Claude Code kickoff — OR Box demo slice

*All design decisions are settled (see decisions log). Do not reopen them. Anything this document genuinely does not settle: flag it prominently in your report and choose the most conservative reading. Do not improvise silently.*

### Mission

Build the Even OR Box demo: a standalone web app that renders a synthetic operating-theatre case package as an encounter card, a time-aligned case player, and a grounded assistant. Three surfaces, one clock, per this PRD.

### Ground yourself first (read before writing code)

1. This entire PRD, especially §6 (case package), §7 (three surfaces), §8 (demo beats), §14 (this kickoff). The PRD file lives next to this kickoff.
2. §7.3's assistant contract and the six acceptance questions. They are your test cases.
3. §7.4's three flows. They are your demo script.

### Repo and stack

- Create a NEW repo directory `or-box-demo`. Work only inside it. Touch no other repo, folder, or file on this machine.
- Next.js (App Router) + TypeScript + Tailwind. No database — case packs are static files under `/cases` read at build/runtime. Must `next build` clean and deploy to Vercel unmodified.
- No authentication. The role switcher (below) stands in for ACL.

### Deliverables

1. **Synthetic case pack #1 (primary):** elective supratentorial craniotomy, ~4h duration on the case clock, authored exactly to the §6.4 folder contract. It MUST contain all six §8 beats: (a) timeout incomplete then completed, (b) hypotension during a critical cranial step with anesthesia call-out, surgery acknowledgment, pressor, recovery, (c) brief bleed / loss of view, (d) door/alarm during microscope work, (e) near-miss caught by the nurse (laterality or count), (f) emergence with a neuro finding at close that appears on the watch list. Physio is a hand-authored 1 Hz CSV with real-feeling values, not flat lines. Transcript is gold (hand-written), role-labelled. Derived JSON (phases, events, clips, timeline, watchlist, handoff, family summary) is hand-authored and internally consistent with the tracks.
2. **Synthetic case pack #2 (second specialty):** laparoscopic cholecystectomy, shorter (~1h), fewer beats (timeout, one hypotensive dip, loss-of-view on the scope, uneventful close). Purpose: prove events are typed, not neurosurgery-shaped. Build this LAST.
3. **Pack reader** implementing §6.4. The reader must treat missing optional files (media, audio waveform) as first-class gaps, per §6.1.
4. **Surface A — encounter card** per §7.1. Watch list on top. Attestation chip. SIMULATED banner always visible.
5. **Surface B — case player** per §7.2 layout and interactions. Schematic field and room visuals: canvas or SVG animations driven by the case clock with timecode burned in — no video files required. Vitals plotted on a shared x-axis, clinical colors (ABP red, SpO2 cyan, HR green). Keyboard: space, J/L, arrows. All tracks seek together. Gaps render hatched.
6. **Surface C — grounded assistant** per §7.3. Retrieve-then-compose:
   - Index per case: events, transcript windows (30–60s), phases, clip notes, vitals summaries per phase/event, timeline sentences.
   - Compose via a provider-agnostic adapter: `composeAnswer(question, retrievedContext) → {answer, citations[]}`. Provider = OpenRouter chat completions. Model id from env `ORBOX_MODEL_ID` (default `anthropic/claude-opus-5`). Key from env `OPENROUTER_API_KEY`. Server-side only — the key must never reach the client bundle.
   - Every operation-referring claim carries a citation `{t_start, t_end, artefact_id}`. Clicking a citation seeks the player.
   - If retrieval returns nothing relevant: answer exactly "Not in this film." Refusals for "is this malpractice?" and "who screwed up?" per §7.3.
   - Extractive fallback when `OPENROUTER_API_KEY` is unset: templated answers for the six acceptance questions + keyword retrieve, with a visible "extractive mode" label. Never pretend the model answered.
7. **Clip vision:** a "describe this span" action on a pinned clip renders the schematic frames for that span server-side (or captures canvas frames), sends them through the same adapter as a multimodal request, and returns a description cited as `clip:<id>`. Build AFTER the core assistant works. If the model refuses images or latency is unacceptable, flag it and ship text-only describe from the events in that span.
8. **Role switcher:** Surgeon / PACU / Night viewer. Surgeon sees attest controls and can pin clips; PACU sees the card with handoff prominent; Night sees a condensed watch-list-plus-assistant view (§7.1 mobile framing). A visible chip states the active role.
9. **Attest state machine:** Draft → Attested (by role + timestamp) → Amended (versioned). State changes persist per browser session (in-memory or localStorage is fine, wrapped in try/catch). Family summary is only viewable after attestation, per §7.5 and §6.3.
10. **README:** run instructions, env var NAMES only, pack-authoring guide (how V's real-case adapter will drop a new folder into `/cases`), and a one-paragraph QI-rail note ("specified, not built").

### Build order (drop from the end if time runs short, and say so)

Core: pack #1 + reader + card + player + assistant with fallback → live OpenRouter path → role switcher → attest machine → clip vision → pack #2.

### Acceptance (self-test before reporting)

- The three §7.4 flows run end to end on pack #1.
- All six §7.3 questions produce cited answers in live mode AND labeled answers in extractive mode.
- Question outside the pack ("did the patient get antibiotics on the ward?") → "Not in this film."
- "Who screwed up?" → refusal.
- Every citation click lands the playhead inside the cited span.
- SIMULATED banner on every surface, every role.
- `npm run build` green; typecheck clean; deployable to Vercel with two env vars.

### Report format

Return: repo tree summary · gate results (typecheck, build) · which build-order items shipped vs dropped · every place you made a call this kickoff did not settle, listed VERBATIM with your chosen reading · exact env var names consumed · run instructions. No secrets in the report.

---

*End of v0.2. Supersedes v0.1 in full. Next: V pastes §14 into Claude Code; orchestrator verifies per the verification checklist; real-case adapter follows on Mindray/chart data (D8).*
