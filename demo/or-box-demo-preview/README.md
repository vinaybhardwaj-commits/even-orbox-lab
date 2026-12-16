# Even OR Box demo

A standalone, time-aligned case film for one operation. The default PACU surface is a clinical reduction—watch list, timeline, clips, handoff—while the player remains a drill-in and the assistant travels only through evidence in the active case package.

All included cases are simulated or pseudonymized. There is no real PHI.

## Run locally
```bash
npm install
npm run dev
```

Open the URL printed by Next.js. To verify a production build:

```bash
npm run typecheck
npm run lint
npm run build
```

## Case Record Chat

Night chat is deterministic and local to the loaded case pack. Premade questions and typed questions use the same extractive answerer over events, clip notes, timeline, handoff, watch items, S1/S2 turns, physiology events and allowed metadata. It does not call a billed model and needs no model API key.

## Surgeon OT Note Agent

The Surgeon role has a live lap-chole operative-note collector for demo case `370124` (73M, no PAC document). Each committed speech pause is matched against `lib/note-agent/lap-chole-beat-sheet.json`, updates the beat chips and KX-shaped draft, and may produce one of no more than three sheet-approved gap questions. Signing freezes the note and compiles only explicitly stated visual beats.

Optional server environment:

```bash
AI_GATEWAY_API_KEY=...     # or VERCEL_OIDC_TOKEN on Vercel
ELEVENLABS_API_KEY=...     # realtime speech-to-text and gap-line speech
ELEVENLABS_VOICE_ID=...    # optional; defaults to a premade voice
DATABASE_URL=...           # optional Neon persistence
```

Without AI Gateway credentials, the route uses the sheet’s listen terms. Without ElevenLabs credentials, the talk control tries browser speech recognition and always retains the typed pause fallback; gap questions remain visible and are not spoken. Without `DATABASE_URL`, sessions use demo in-process state plus the browser session identifier.

## Add a case package

Drop a folder under `public/cases/<case_id>/` and add the ID to `public/cases/index.json`. The reader expects this frozen layout:

```text
manifest.json
meta.json
tracks/physio.csv
tracks/transcript.jsonl       # optional
tracks/devices.jsonl          # optional
tracks/environment.jsonl      # optional
derived/phases.json
derived/events.json
derived/clips.json
derived/timeline.json
derived/watchlist.json
derived/handoff.json
derived/family_summary.md
derived/370124-captions-demo-clips.json  # preferred CC track for demo 370124
captions.json                            # optional fallback CC track
media/field/                   # optional, gitignored lap clips
media/field-proxy-720p.mp4     # optional full proxy
```

Every timed record uses `t_rel_ms`, measured from the first durable capture. Missing optional sources are rendered as first-class gaps. Run `npm run generate:cases` to regenerate the two bundled demonstration packs: the sole simulated lap-chole case and pseudonymized Track A.

For demo case `370124`, production captions are loaded first from `public/cases/sim-lap-chole/derived/370124-captions-demo-clips.json`; the committed `captions.json` remains a small fallback until that Gemini-generated case-pack asset is present. The reader maps caption clips by derived clip ID, media filename, or filename stem. It accepts either case-absolute seconds already baked into the derived pack or clip-local seconds and normalizes both to the shared case clock. If both optional files are absent or invalid, the CC control remains visible but disabled and film playback is unchanged.

### Local lap-field drop

The real pseudonymized film is never committed. Copy the Mini drop into the gitignored folder to play it locally:

```bash
mkdir -p public/cases/sim-lap-chole/media/field
cp ~/dev/or-box-media/lap-field/demo-clips/*.mp4 \
  public/cases/sim-lap-chole/media/field/
```

The reader recognizes these scheduled files:

| File | Case time | Duration |
| --- | ---: | ---: |
| `00-early-field.mp4` | 0:00 | 2:30 |
| `01-gb-off-bed.mp4` | 28:00 | 4:00 |
| `02-stump-suture.mp4` | 39:00 | 7:00 |
| `03-empty-bed-out.mp4` | 54:00 | 7:30 |

An optional `public/cases/sim-lap-chole/media/field-proxy-720p.mp4` may supply the full 67:30 proxy, but it is not required. Missing media never blocks package loading: the clip chip remains and the lap pane renders `film not in this drop`. Refresh the app after adding files so the server can detect them.

### Hosted lap-field drop

Production can serve the same scheduled filenames from a public HTTPS directory without adding media to Git:

```bash
ORBOX_FIELD_MEDIA_BASE=https://<store>.public.blob.vercel-storage.com/or-box/sim-lap-chole
```

Do not add a trailing slash. A local file under `public/cases/sim-lap-chole/media/field/` always wins; otherwise each scheduled clip resolves to `${ORBOX_FIELD_MEDIA_BASE}/${filename}` and is presented as available. The browser plays that absolute URL directly. The variable is server-only and must not use a `NEXT_PUBLIC_` prefix.

## Deploy to Vercel

Deploy the existing linked Next.js project with the default build command (`npm run build`). Set `ORBOX_FIELD_MEDIA_BASE` in Production when the de-identified clips are hosted in the approved public Blob path. Without that variable, the deployed build intentionally shows honest media gaps.

## QI rail

A separate surgical quality-improvement rail is specified as a future use of the same evidence package, but it is intentionally not built here. This demo is the clinical rail only: encounter-bound reduction, film, grounded retrieval, handoff, and surgeon attestation. It does not score staff, infer malpractice, or present outcome statistics.
