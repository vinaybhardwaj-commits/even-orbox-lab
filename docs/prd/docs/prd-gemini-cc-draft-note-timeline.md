# PRD lock — Gemini film path: CC, Draft OT note, Note Agent, timeline (2026-09-14)

**Status:** Locked 2026-09-14 (Vinay)  
**Owner:** OR Box Designer  
**Supersedes / extends:** `docs/prd-film-captions-and-note-reconcile.md` (2026-09-13) — that slice remains historical for Phase 1 CC ship notes; **this doc is the product truth** going forward.  
**Evidence:** film-only / hybrid Gemini 3.8 proven on lap chole (370124), endoscopic L4–L5 laminectomy (379371), open maxillofacial field tape (`V_20220815_143713`). Prompting evolves per surgery family; no new vision stack required for the default path.

---

## One-sentence product lock

**All OR Box video** is understood by **Gemini 3.8** with a **simple generic prompt** plus case context (surgery, location, booking). That same film read feeds **closed captions everywhere**, a **Surgeon Draft OT note** (NABH shape), and (with room/Scribe audio) the **surgery segmentation / event timeline**. The **OT Note taker** then takes the surgeon’s **oral** note, diffs it against the film draft, and settles concordance with **yes/no** questions. **Nothing auto-signs.**

---

## Rail 1 — Closed captions (every view)

| Rule | Detail |
|------|--------|
| Where | **Every** role that plays field (or other) film: Surgeon, PACU, Night, future roles — identical track |
| Model | Gemini 3.8 (`gemini-3.8-flash` / equivalent product model) |
| Prompt | **Simple and generic** — not a per-procedure caption model |
| Context injected | Surgery being done; location / site; whatever **surgical booking** data exists on the patient/case |
| Form | Timed movie-style CC while watching (`t_rel`); precomputed for demo; live/batch TBD for production |
| Honesty | Visual narration; do not claim “surgeon said …” unless OR audio is actually in the artefact |

---

## Rail 2 — Surgeon View: Draft OT note

| Rule | Detail |
|------|--------|
| Surface | **Surgeon View** first-class action (draft authorship is surgeon-facing) |
| Input | **Entire** video feed for the case (original masters when available) |
| Output | Condensed **NABH-appropriate OT note** draft for **that** surgery |
| Status | **Draft / film-derived / not for signature** until surgeon ratifies |
| Non-goal | Auto-signing or silently merging lookouts into the signed note |

Prompting for the draft evolves per surgery family (lap chole, spine endoscopy, open maxillofacial, …) while keeping one machinery.

---

## Rail 3 — OT Note taker (concordance)

| Step | Detail |
|------|--------|
| 1. Collect | Surgeon’s version of the OT note **orally** (ElevenLabs ear / Note Agent mouth) |
| 2. Compare | Diff **surgeon oral** vs **OR Box film draft** (Rail 2) |
| 3. Concordance | Ask **yes/no** questions to settle mismatches |
| 4. Final | **Surgeon ratification** produces the signed KX-shaped OT note |

Film proposes; doctor decides. Questions exist only where draft and speech disagree (or a critical prior requires a check).

**Separate:** post-op dictation ear remains distinct from intraoperative room audio.

---

## Rail 4 — Surgery segmentation and event timeline

| Rule | Detail |
|------|--------|
| Sources | **Blend** of (A) Gemini 3.8 video read and (B) **Scribe / room audio** (intraoperative STT) |
| Not | Vision-only clock, and not audio-only |
| Relationship | Same Gemini film path that feeds CC + Draft OT note; timeline is where **audio + video fuse** |
| Optional parallel | PeskaVLP / Mini GPU may remain a parallel proposer; default product path is Gemini + STT |

---

## What we proved (do not re-litigate)

| Case | Modality | Result |
|------|----------|--------|
| 370124 lap chole | Laparoscopic field ExamFile | Captions + hybrid A/B |
| 379371 L4–L5 endoscopic laminectomy | Endoscopic tower | Hybrid works; tower often starts after access → honest `not_in_film` for access steps |
| `V_20220815_143713` | Open maxillofacial / perioral | Film-only Gemini narrates true **open** surgery |

**Implication:** evolve **prompting + booking context + per-family lookouts**, not a new default vision product.

---

## Cost / metering (ops)

- Bill is driven by **duration + media resolution**, not file GB.
- Log **`usageMetadata`** on every Gemini surgery call (prompt / candidates / thoughts tokens) and estimate USD at current Flash rates; persist `*-usage.json` beside outs.
- Intro Vertex global Flash rates (through 2026-12-31): about `$0.75` / 1M input, `$3.75` / 1M output; batch ~half. Order of magnitude for one 2–3h full pass: about **$0.50–$2.50** input plus small output (see chat estimate 2026-09-14).

---

## Architecture (product view)

```
Booking + surgery + location
        │
        ▼
┌───────────────────┐     ┌────────────────────┐
│ Gemini 3.8 video  │◄───►│ Room / Scribe STT  │
└─────────┬─────────┘     └─────────┬──────────┘
          │                           │
          ├─────────────┬─────────────┤
          ▼             ▼             ▼
     Timed CC     Draft OT note   Segmentation /
     (all views)  (Surgeon)       event timeline
                        │
                        ▼
              Note taker (oral)
                        │
                        ▼
              Yes/no concordance
                        │
                        ▼
              Surgeon-ratified OT note
```

| Layer | Runs where (current intent) | Does |
|-------|----------------------------|------|
| Gemini batch / windows | Mini / Vertex (`locations/global` as proven) | CC packs, open reads, draft note artefacts |
| Demo / product app | `or-box-demo` (Hospital Product Vercel only) | Plays CC; Surgeon draft + Note taker UI |
| Note Agent brain | Vercel AI Gateway | Oral elicit + yes/no reconcile; does not block on live Vertex |
| Room audio | Even Scribe / Plaud / OR mic → STT | Timeline fusion; Phase 3 draft enrichment |

**Do not** stream raw multi-GB masters through serverless. Prefer offline / Blob / case-pack artefacts for demos.

---

## Demo honesty (unchanged)

- PSEUDONYMIZED / SIMULATED banners as already locked.
- Captions and drafts labeled **film-derived** until ratification.
- “Not in this film” remains a first-class answer.
- No fake outcome stats.

---

## Mobile-first

All of the above inherits `docs/prd-mobile-first.md`: phone/tablet primary; desktop is the same flows enriched.

---

## Open follow-ups

- [ ] Generic CC prompt template + booking field schema.
- [ ] NABH OT-note draft prompt template + per-family deltas.
- [ ] Note taker yes/no concordance UX on Surgeon (mobile-first).
- [ ] Timeline fusion spec: align STT to `t_rel` with Gemini segments.
- [ ] Find a **2026+** open case with KX OT note for full hybrid A-rail on open.
- [ ] Vertex SA only via secure form; never chat paste.
- [x] Log `usageMetadata` on Gemini surgery runs (ops lock 2026-09-14).

---

## References (Mini paths)

- Lap chole hybrid: `~/dev/surgvlp-lab/out/370124-gemini-hybrid-note-prior.md`
- Spine endoscopy hybrid: `~/dev/surgvlp-lab/out/379371-gemini-hybrid-note-prior.md`
- Open film-only read: `~/dev/surgvlp-lab/out/V_20220815_143713-gemini-open-read.md`
- Prior slice (Phase 1 CC ship): `docs/prd-film-captions-and-note-reconcile.md`
- Mobile-first: `docs/prd-mobile-first.md`
