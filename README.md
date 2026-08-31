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

## Assistant configuration

The server route uses OpenRouter when configured and automatically falls back to a visibly labeled extractive mode when it is not. Configure these variable names only:

- `OPENROUTER_API_KEY`
- `ORBOX_MODEL_ID` (optional; defaults to `anthropic/claude-opus-5`)

Never expose the key through a `NEXT_PUBLIC_` variable.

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
media/room.webm               # optional
media/field.webm              # optional
```

Every timed record uses `t_rel_ms`, measured from the first durable capture. Missing optional sources are rendered as first-class gaps. Run `npm run generate:cases` to regenerate the two bundled demonstration packs: the sole simulated lap-chole case and pseudonymized Track A.
Declare `media-room` or `media-field` in `manifest.json` sources when the corresponding optional WebM exists; the reader then binds it to the same case clock.

## Deploy to Vercel

Import the repository as a Next.js project, set the two environment variable names above as needed, and deploy with the default build command (`npm run build`). No database or external storage is required.

## QI rail

A separate surgical quality-improvement rail is specified as a future use of the same evidence package, but it is intentionally not built here. This demo is the clinical rail only: encounter-bound reduction, film, grounded retrieval, handoff, and surgeon attestation. It does not score staff, infer malpractice, or present outcome statistics.
