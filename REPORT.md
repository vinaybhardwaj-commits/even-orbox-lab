# OR Box demo delivery report

## Repository tree summary

```text
public/cases/
  sim-craniotomy/       primary 4 h 02 min simulated case; full tracks and reduction
  track-a/              pseudonymized Mindray physio-only adapter pack
  sim-lap-chole/        one-hour simulated secondary case
scripts/
  generate-cases.mjs    deterministic 1 Hz case-pack generator
src/app/
  api/assistant/        server-only OpenRouter adapter with extractive fallback
  api/cases/[id]/       server-side case-package aggregation endpoint
  page.tsx              App Router entry
src/components/
  or-box.tsx            role surfaces, reduction, player, assistant, attestation
  ui/                   shadcn/ui primitives
src/lib/
  assistant.ts          pack-bound retrieval and six-question fallback
  case-types.ts         frozen package and UI contracts
  load-case.ts          generic sparse/full package reader
```

## Gate results

- `npm run typecheck`: pass
- `npm run lint`: pass
- `npm run build`: pass
- Default route: PACU reduction, not player
- Citation seek: citation start is clamped inside its cited span and opens the same player chrome
- Refusal: out-of-pack ward-antibiotic question returns exactly `Not in this film.`
- Sparse adapter: Track A loads from the same reader and exposes field, room, and transcript gaps
- Banner placement: persistent below the top bar for every case and role
- Assistant fallback: visibly labeled `Extractive`; provider response visibly labeled `Live model`
- Preview-tunnel loading regression: fixed by replacing client static-file fan-out with one bounded `/api/cases/<id>` request
- Unknown case ID: API returns a structured 404 and the UI leaves loading for an explicit error panel
- Exact Air Chrome URL `http://127.0.0.1:43127`: PACU reduction rendered with no chunk or HMR errors after the development-origin fix
- API smoke test: `sim-craniotomy` returned 4 watch-list items, 485 display samples, and 15 transcript lines
- Invalid-ID browser test: an injected `not-a-case` selection left loading and rendered `Case package unavailable` with the server error

## Shipped versus dropped

Shipped:

- Full craniotomy case with all six requested beats and hand-authored 1 Hz physiology
- PACU encounter card, ordered watch list, reduced timeline, clips, handoff facts, and split player
- Night desktop 02:00 player/assistant composite and mobile watch-list/assistant surface
- Six grounded assistant questions, combined blood-pressure/closure query, exact out-of-pack refusal, and no-person-scoring refusal
- Server-only OpenRouter adapter plus deterministic no-key fallback
- Surgeon timeline editing, clip pinning, localStorage persistence, attestation, amendment label, and family-summary gate
- Track A physio-only pack with rule-derived watch list and hatched source gaps
- Text-derived “describe span” statement for pinned clips
- Secondary laparoscopic cholecystectomy pack

Dropped:

- Audio, which was optional
- Multimodal clip description. The shipped clip description is explicitly event-text-derived.
- Real media files. No synthetic or scraped surgical video was introduced; the full simulated packs use clock-driven schematics.

## Unsettled judgment calls

Each source phrase is reproduced verbatim, followed by the reading used.

> “A short clause that the record ends at PACU handover is OK.”

Reading: no clause was appended. The exact sentence `Not in this film.` is used to make automated and live demonstration behavior unambiguous.

> “If `media/field.webm` or `media/room.webm` exists, play those on the same clock instead of schematic.”

Reading: no media files were supplied and creating plausible surgical footage would weaken provenance. Full simulated packs therefore declare and render clock-driven schematics; Track A declares neither source and renders hatched gaps.

> “Audio optional.”

Reading: audio was omitted. Transcript windows remain synchronized to the case clock.

> “If multimodal is painful, ship text-only describe from events in that span and flag it.”

Reading: pinned-span description is text-only and labeled in the player footer as event text. No unsupported multimodal claim is made.

> “Draft → Attested (role + timestamp) → Amended (versioned). Persist in localStorage (try/catch).”

Reading: the standalone demo stores a draft, an attested state with Surgeon and timestamp, then an amended Version 2 marker while stating that the prior attestation is retained. It does not attempt a tamper-evident chart ledger.

> “Role switcher stands in for ACL”

Reading: role selection changes capabilities and surfaces but is not authentication. The surgeon card states this directly.

> “30 Aug 09:04–13:06”

Reading: the exact requested clock was used, yielding 4 h 02 min, which satisfies “~4h.”

> “Lap cholecystectomy (~1h) ... Build LAST. Drop first if time is short.”

Reading: it was built last and shipped because the core, Track A, and verification gates were already in place.

> “Add `app/api/cases/[id]/route.ts` (or similar) that reads the existing `public/cases/<id>` folder from disk on the server (manifest, meta, derived JSON, physio.csv, optional transcript) and returns one JSON CasePack.”

Reading: `/api/cases/[id]` validates the ID against `public/cases/index.json`, reads and parses the package server-side, downsamples physiology there, and returns one complete `CasePack`. The browser no longer requests individual files from `/cases`.

> “a bad id shows an error, never infinite loading.”

Reading: non-existent IDs return structured HTTP 404 errors, package read failures return structured HTTP 500 errors, and the single client request is aborted after 15 seconds. All three paths replace loading with the existing error surface.

## Reported loading regression

Vinay’s Cursor Preview / Air Chrome report exposed deployment-boundary bugs that localhost testing did not: client-side requests to individual static case files could fail or hang through the preview tunnel, and Next.js 16 blocked some development chunks when Air Chrome opened the `0.0.0.0`-bound server through `127.0.0.1`. The UI had a catch path by the time of this fix, but it only used a generic message and could not terminate a hung fetch. Case loading now crosses the preview tunnel once through the Node.js API route, exposes the server’s error text, resets `pack` and `loadError` on every case selection, ignores stale request completions, and has a 15-second timeout. `allowedDevOrigins` narrowly includes `127.0.0.1` so the documented Cursor Preview URL can load all development chunks; this setting does not affect the production build.

## Environment variables

- `OPENROUTER_API_KEY`
- `ORBOX_MODEL_ID`

No values are stored in the repository or this report.

## Run instructions

Local:

```bash
npm install
npm run dev
```

Vercel: import the repository as a Next.js project, optionally add the two server-side environment variables above, and deploy with the default `npm run build` command. No database, authentication provider, or persistent service is required.
