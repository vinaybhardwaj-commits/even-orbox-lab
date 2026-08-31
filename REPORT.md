# OR Box demo delivery report

## Repository tree summary

```text
public/cases/
  sim-lap-chole/        primary 75 min simulated lap chole case; full tracks and reduction
  track-a/              pseudonymized Mindray physio-only adapter pack
public/media/
  simulated-lap-field.png   generated synthetic laparoscopic still
  simulated-roof-room.png  generated synthetic ceiling-camera still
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
- API smoke test: `sim-lap-chole` returns the complete watch list, downsampled physiology, S1/S2 transcript, structure/CVS tags, and countable room events
- Invalid-ID browser test: an injected `not-a-case` selection left loading and rendered `Case package unavailable` with the server error

## Shipped versus dropped

Shipped:

- Full laparoscopic cholecystectomy case with hand-authored 1 Hz physiology
- PACU encounter card, ordered watch list, reduced timeline, clips, handoff facts, and split player
- Night desktop 02:00 player/assistant composite and mobile watch-list/assistant surface
- Grounded room-traffic, CVS/structure, blood-pressure, timeout, PACU and closure questions; exact out-of-pack and no-person-scoring refusals
- Server-only OpenRouter adapter plus deterministic no-key fallback
- Surgeon timeline editing, clip pinning, localStorage persistence, attestation, amendment label, and family-summary gate
- Track A physio-only pack with rule-derived watch list and hatched source gaps
- Text-derived “describe span” statement for pinned clips
- Two synchronized visual panes: a 16:9 laparoscopic hero and a secondary roof camera
- Full-width blended timeline for Mindray-style physiology, Even Scribe/Plaud speaker turns, door ticks, cap swaps, structure IDs and CVS tags

Dropped:

- Audio, which was optional
- Multimodal clip description. The shipped clip description is explicitly event-text-derived.
- Video files. No scraped or copyrighted surgical footage was introduced; generated synthetic stills are driven by the case clock and overlays.

## Unsettled judgment calls

Each source phrase is reproduced verbatim, followed by the reading used.

> “A short clause that the record ends at PACU handover is OK.”

Reading: no clause was appended. The exact sentence `Not in this film.` is used to make automated and live demonstration behavior unambiguous.

> “If `media/field.webm` or `media/room.webm` exists, play those on the same clock instead of schematic.”

Reading at first delivery: no media files were supplied, so clock-driven schematics were used. This was explicitly superseded by the later lap-chole pivot: the rejected schematics are removed and replaced by generated, clearly simulated stills; no WebM or scraped footage was added.

> “Audio optional.”

Reading: audio was omitted. Transcript windows remain synchronized to the case clock.

> “If multimodal is painful, ship text-only describe from events in that span and flag it.”

Reading: pinned-span description is text-only and labeled in the player footer as event text. No unsupported multimodal claim is made.

> “Draft → Attested (role + timestamp) → Amended (versioned). Persist in localStorage (try/catch).”

Reading: the standalone demo stores a draft, an attested state with Surgeon and timestamp, then an amended Version 2 marker while stating that the prior attestation is retained. It does not attempt a tamper-evident chart ledger.

> “Role switcher stands in for ACL”

Reading: role selection changes capabilities and surfaces but is not authentication. The surgeon card states this directly.

> “30 Aug 09:04–13:06”

Reading at first delivery: the exact clock was used. This requirement was superseded by “No craniotomy”; the craniotomy pack and its clock are now removed.

> “Lap cholecystectomy (~1h) ... Build LAST. Drop first if time is short.”

Reading at first delivery: it was built last. The later pivot promotes a newly authored 75-minute lap-chole pack to the sole simulated primary case.

> “Rebuild the demo around laparoscopic cholecystectomy as the ONLY simulated case (keep Track A physio-only as the adapter proof).”

Reading: the case switcher, default route, package index, generator and committed case folders now contain only `sim-lap-chole` and `track-a`; the craniotomy package is deleted.

> “Overlay identification of major structures: cystic duct, cystic artery, CBD, Calot’s triangle, critical view of safety. Visual language of SciAlytics Cholecystectomy Assistant”

Initial pivot reading: thin contours and labels. This was superseded by the attached-reference correction below.

> “Do NOT draw thin contour labels or SVG ellipses. The lap overlay is FILLED translucent anatomy MASKS on tissue, plus a CVS checklist and a 7-phase strip.”

Final reading: the hero uses five irregular filled anatomy regions, two filled instrument masks with blue dot labels, the exact seven-phase vertical strip, and a progressive green `CVS · C1 C2 C3` box. There are no anatomy callout lines or SVG ellipses. A compact color key identifies the filled regions. The pane states `SIMULATED / SciAlytics-class` and `No model inference`; no SciAlytics model, weights, output or commercial relationship is claimed.

> “What NOT to copy: their 3-pane chrome (raw feed + wide team shot).”

Reading: none of the reference chrome, title treatment, logos, team shot or pane composition is reproduced. Even retains a distinct lap hero, separate roof camera and full-width multimodal timeline.

> “No scraped copyrighted surgical video (clock-driven photoreal-ish stills or a clearly simulated lap texture with overlays is OK; YouTube rips are not).”

Reading: two original generated still assets are committed, one laparoscopic and one ceiling-camera. Case-clock events drive labels, counts and positions over those stills. No video file or third-party footage is present.

> “Two cameras, one playhead. Do not mash them.”

Reading: the laparoscopic field remains a dominant 16:9 pane and the roof camera remains a smaller, separate pane. They share only the playhead and full-width blended timeline; their pixels and overlays are not composited together.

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
