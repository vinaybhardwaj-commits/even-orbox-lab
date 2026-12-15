> **Superseded as product truth** by [`prd-gemini-cc-draft-note-timeline.md`](./prd-gemini-cc-draft-note-timeline.md) (locked 2026-09-14). Keep this file as **Phase 1 CC ship history** and early Note Agent reconcile notes; do not treat it as the living product lock.

# PRD slice — Film captions + Note Agent reconcile (v0)

**Status:** Locked 2026-09-13 · Demo target: ship Phase 1 visibly; Phase 2 UI on precomputed artefacts; Phase 3 when OR audio exists  
**Case for v0 artefacts:** 370124 lap chole (ExamFile masters; demo clips on Blob)  
**Owner:** OR Box Designer (product) · MiniBot (offline Gemini pipeline) · cloud agent (`or-box-demo` app)

## Intent

Two product rails, both first-class:

1. **Film caption track** — movie-style closed captions on the field film while anyone watches.
2. **OR Box draft OT note** — Gemini video (+ later intraoperative audio STT) produces a proxy note; the Note Agent diffs that against the surgeon’s note/recording and asks gap questions; **surgeon ratification** is the only final note.

Neither rail auto-signs. Hybrid A/B methodology (OT-note truth + procedure-typical lookouts) must be developed **per surgery type**; lap chole is v0.

## Non-goals (this slice)

- Live Vertex calls on every scrub from Vercel serverless.
- Uploading ExamFile MOVs (~8 GB) through the demo app.
- Replacing ElevenLabs ear/mouth for live elicit on Surgeon.
- Inventing CVS or other facts absent from film and note.

## Phase 1 — Film CC (demo)

### Artefact (offline, Mini + Vertex `gemini-3.8-flash` @ `locations/global`)

- Input: demo field clips (and later full-tape windows from **original ExamFile MOVs**, not `field-proxy-720p`).
- Condition: surgery type + scrubbed OT-note operative body (no staff/patient identifiers in prompts).
- Output (off git / Blob or case pack):
  - `captions.json` — `{ caseId, source, clips:[{ id, file, captions:[{ t_start_s, t_end_s, text }] }] }`
  - optional `.vtt` for players that speak WebVTT
- Lines are **visual** narration (masters often silent). Short, movie-CC length.

### App (`or-box-demo`)

- Shared film player gains a **CC** toggle.
- Same caption track on **Surgeon, PACU, Night** (any role that shows field film).
- Captions follow playhead `t_rel` (clip-local mapped to case time when clips are spliced).
- No Note Agent changes required for Phase 1 ship.

### Success

- Toggle CC on any role → captions appear in sync with film.
- Turning CC off clears them.
- Copy never claims “surgeon said …” unless OR audio track is present.

## Phase 2 — Note Agent reconcile (major overhaul, demable on precompute)

### Artefact

- Gemini full visual transcription / hybrid draft:
  - (A) OT-note affirmed items → `in_film` + `t_rel` or `not_in_film`
  - (B) procedure-typical lookouts → `seen` / `not_seen` / `unsure` (prior only; never auto-merge into signed note)
- OR Box draft note JSON derived from film (and Phase 3 audio).

### App

- Keep: ElevenLabs STT/TTS + gap chips for live elicit; procedure JSON beat sheet; Neon draft/sign state.
- Add: **Reconcile mode** — chips/questions only where OR Box draft ≠ surgeon speech / current draft / KX.
  - Example: bleed/pack on film, unsaid → one ask.
  - Example: Endobag in note, `not_in_film` → confirm or amend.
- Ratify / sign remains surgeon-only.

### Success

- Surgeon can see film-vs-speech deltas as questions, answer once, and sign a note that reflects settlements.
- Film proposals never appear as signed facts without affirmation.

## Phase 3 — Intraoperative audio STT

- Align room / Plaud / tower audio to `t_rel`.
- STT stream merges with Gemini video into the OR Box draft.
- **370124 ExamFile masters are near-silent** — need a case with real OR audio (or explicit synthetic demo audio) before Phase 3 is honest in the investor demo.

## Architecture split

| Layer | Runs where | Does |
|-------|------------|------|
| Caption + draft pipeline | Mini / Vertex | Gemini 3.8 on clips/windows; writes JSON/VTT |
| Demo app | `or-box-demo` (Vercel) | Plays precomputed captions; reconcile UI; live ear/mouth |
| Note Agent brain | Vercel AI Gateway | Elicit + reconcile questions; never blocks on live vision |
| PeskaVLP | Mini GPU (optional parallel) | Vision clock proposer alongside Gemini |

**Do not** stream raw masters through Hospital Product serverless. Prefer Blob URLs for demo clips already in use.

## Per-procedure artefact family

Same pattern for every surgery type:

1. Note Agent procedure JSON (slots, spoken lines, gap policy).
2. Typical lookouts prior (public checklist + Even corpus).
3. Caption pack + hybrid draft generators parameterized by (1)+(2).

Lap chole = v0 of that family.

## Demo honesty

- Banner stays honest (PSEUDONYMIZED / SIMULATED as already locked for tracks).
- Captions and drafts labeled as **film-derived** / **not for signature** until surgeon ratifies.
- “Not in this film” remains a first-class answer.

## Open follow-ups

- [ ] Commit first `370124-captions-demo-clips.json` + wire CC UI.
- [ ] Map clip offsets → absolute case `t_rel` for continuous CC across splices.
- [ ] Reconcile UI wireframes on Surgeon (chips from hybrid JSON).
- [ ] Pick next case with OR audio for Phase 3.
- [ ] Vertex SA only via secure form; never chat paste.

## References

- Hybrid draft (ExamFile MOVs): Mini `~/dev/surgvlp-lab/out/370124-gemini-hybrid-note-prior.md`
- De-id OT note body: Mini `~/dev/surgvlp-lab/out/ot-note-370124-deid.md` (scrub staff names before prompts)
- Drive ExamFile `video_files` for 370124 (originals on Mini under `~/dev/or-box-media/lap-field/000001-00{1,2,3}.mov`)
