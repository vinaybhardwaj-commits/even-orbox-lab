# OR Box demo delivery report

## Repository tree summary

```text
public/cases/
  sim-lap-chole/        primary 75 min simulated lap chole case; full tracks and reduction
  track-a/              pseudonymized Mindray physio-only adapter pack
public/media/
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
- API smoke test: `sim-lap-chole` returns the complete watch list, downsampled physiology, S1/S2 transcript, field-note tags, and countable room events
- Invalid-ID browser test: an injected `not-a-case` selection left loading and rendered `Case package unavailable` with the server error
- No-media build: all four field chips remain visible with exact schedule and `film not in drop`; opening a chip renders the filename in a hatched lap pane
- Media hygiene: repository scan found zero `.mp4`/`.mov` files, and ignore checks pass for all four clips, the optional proxy, `.mov`, and `or-box-media/`
- CVS honesty: encounter card, timeline, handoff, assistant context and player panel all state that CVS criteria were not documented; no achieved checks are rendered

## Shipped versus dropped

Shipped:

- Full laparoscopic cholecystectomy case with hand-authored 1 Hz physiology
- PACU encounter card, ordered watch list, reduced timeline, clips, handoff facts, and split player
- Night desktop 02:00 player/assistant composite and mobile watch-list/assistant surface
- Grounded field-film, stump-suture, CVS-not-documented, blood-pressure, PACU and gallbladder-dissection questions; exact out-of-pack and no-person-scoring refusals
- Server-only OpenRouter adapter plus deterministic no-key fallback
- Surgeon timeline editing, clip pinning, localStorage persistence, attestation, amendment label, and family-summary gate
- Track A physio-only pack with rule-derived watch list and hatched source gaps
- Text-derived “describe span” statement for pinned clips
- Two synchronized visual panes: a 16:9 laparoscopic hero and a secondary roof camera
- Full-width blended timeline for Mindray-style physiology, Even Scribe turns, door ticks, cap swaps and field/OT-note events
- Optional server-detected lap-film proxy or four scheduled clip files, synchronized to the shared playhead

Dropped:

- Audio, which was optional
- Multimodal clip description. The shipped clip description is explicitly event-text-derived.
- Committed video files. The player supports the gitignored Mini drop locally, while the repository and Vercel build contain no `.mp4` or `.mov` bytes.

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

Second-pivot reading: the hero used five irregular filled anatomy regions, two filled instrument masks with blue dot labels and the exact seven-phase strip. Superseded: those overlays are now removed entirely, because SciAlytics has not run on this film and textbook geometry does not describe this tape.

> “What NOT to copy: their 3-pane chrome (raw feed + wide team shot).”

Reading: none of the reference chrome, title treatment, logos, team shot or pane composition is reproduced. Even retains a distinct lap hero, separate roof camera and full-width multimodal timeline.

> “SciAlytics-class masks MAY still draw as SIMULATED, but the CVS box must NOT tick C1/C2/C3 as achieved.”

Final reading: the permission to draw simulated masks was withdrawn after the overlay was seen painting a textbook Calot triangle over an empty liver bed at T+55:24. No anatomy masks, structure legend, instrument labels or phase strip are drawn anywhere in the field pane now. The CVS panel remains, says `NOT DOCUMENTED`, and renders em dashes for C1, C2 and C3—never checks.

> “If a clip file is missing, the chip still exists (time + label) and the pane shows a hatched gap / ‘film not in this drop’, never a cartoon schematic and never a hang.”

Reading: the four scheduled chips come from `derived/clips.json` regardless of disk state. The server checks file existence without reading video bytes; the client only mounts a `<video>` for confirmed files. Missing, unscheduled or decode-failed media renders the hatched gap immediately.

> “Banner: **PSEUDONYMIZED** when field media is present; SIMULATED only when there is no real film.”

Reading: the server returns `availability.mediaField` from the optional proxy and clip files. The persistent banner derives from that value on every role surface.

> “Do NOT commit any .mp4/.mov bytes.”

Reading: repository ignore rules cover `public/cases/**/media/**/*.mp4`, all `.mov` files, and `or-box-media/`. No film bytes are present in the commit. The roof asset remains a generated simulated PNG.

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

## Reported field overlay regression

At playhead 00:55:24 the field pane was drawing the simulated SciAlytics-class overlay on top of real pseudonymized film: filled anatomy masks, a red cystic-artery glow, blue instrument-tip labels, the structure colour legend and the seven-phase chevron strip highlighting “Gallbladder extraction”. The reduced timeline for that same span reads “the empty liver bed after gallbladder removal”, so the overlay claimed a Calot triangle and a grasper over tissue where the gallbladder was already out. The geometry was fixed textbook lap-chole SVG and the phase strip was a hard-coded clock mapping; neither derives from this tape.

Changed in `src/components/or-box.tsx`:

- Deleted the anatomy mask SVG, the instrument-tip labels, the structure colour legend, the phase strip and their supporting `lapPhases`, `activeLapPhase` and `MaskKey` code. Nothing paints on the field pane now, in either the film or no-film state. Overlay-on-tissue returns only when SciAlytics actually runs on this film.
- The film-present banner reads `PSEUDONYMIZED FILM` with a quiet second line, `Structure overlay off · not run on this film`, replacing `Overlay simulated · SciAlytics-class`. The no-film banner reads `NO FILM IN THIS DROP` and the pane keeps the hatched gap with the expected filename.
- Renamed the timeline lane `FIELD / STRUCTURE NOTE` to `FIELD / OT NOTE`, since those ticks come from the operative note, not from machine structure identification.

Unchanged: the `<video>` element and its clock (`currentTime = playhead − clip.t_start`, with the case playhead as the single master for vitals, chips, timeline and roof pane), the `CVS · NOT DOCUMENTED` panel with em dashes for C1–C3, and all roof-pane chrome including door counts and cap-swap tracking.

Verified locally at 1440×900 with a throwaway generated clip dropped into the gitignored `media/field/` folder: at the empty-bed span the pane shows only film, timecode, CVS panel and banner, while vitals, the speaker line and the reduced timeline follow the same playhead. The clip was then removed to confirm the pane falls back to the quiet hatched gap. No film bytes were committed.

## Ordinary case tracks and field audio

The 1 Hz physiology track (4,051 samples over the full 4,050-second clock) and all eight S1/S2 Even Scribe turns remain unchanged and render as ordinary case tracks, including when field film is absent. The player no longer labels either track simulated, synthetic or Plaud-sourced. The Scribe rail now says only `Even Scribe`; `Simulation faculty` was removed from both generated and committed case metadata, leaving S1/S2 without clinician names.

Field video is no longer muted. During an available field clip, playback advances at normal speed so its AAC lap-tower audio remains intelligible and `case t_rel = clip currentTime + clip t_start`; the same playhead continues to drive physiology, Scribe, PACU chips and the reduced timeline. Missing film affects only the field pane, which retains its hatched gap. No media bytes are tracked by Git.

## Reported vitals scrub regression

All three reported hunches were correct.

- `parsePhysio` in `src/lib/read-case.ts` downsampled the 1 Hz track with `stride = floor(lines / 480)`, which is 8 seconds for this 4,050-second case, so every numeric readout moved in 8-second steps. The reader now returns all 4,051 samples, sorted, with non-numeric rows dropped. The numeric strip resolves the nearest true 1 Hz row by binary search and prints an em dash only if a pack carries no physiology at all, so HR, ABP, SpO₂ and EtCO₂ are always populated.
- `Trace` drew the entire 67:30 case as one sparkline with the playhead as a hairline, which flattened every real excursion. It now renders a rolling window centred on the playhead: ±90 seconds, widened to the active field clip's span when that is longer, clamped at the case ends. Band scales were tightened to the actual data (ABP 50–130 with a dimmer diastolic line, HR 56–84, SpO₂ 92–100, which is flat because every sample is 99). Clicking anywhere in the window seeks to that `t_rel`, and the full-case range slider remains the scrubber.
- The player's animation frame effect listed `playhead` in its dependencies while `LapPane` reassigned `video.currentTime` on any drift above 0.3 seconds, so React and native playback fought each other. The rAF loop now reads and writes the playhead through refs and is keyed only on `playing`. While a field clip plays, the video owns the clock: a frame loop reads `video.currentTime` and sets `playhead = clip.t_start + currentTime × 1000`, with `timeupdate` as a fallback. `currentTime` is assigned only on user seeks, which are routed through one `seek` helper shared by watch items, clips, citations, the slider, waveform clicks and the J/L/arrow keys. Between clips the same loop advances the case clock at 1×, so vitals keep rolling over the hatched film gap.

Two further defects surfaced while verifying. Playing after a pinned span had finished rewound the clock, because the rAF loop clamped to `spanEnd` even when the playhead was already past it; the loop no longer advances past the stop point and the span is cleared when it completes or when the user seeks. Separately, the numeric strip sat below the transport, which in the taller Night layout pushed it past the fold and under the floating browser bubble — the likely reason HR read blank at 00:54:06. It now sits directly beneath the camera panes, above the blended timeline.

Field audio was left unmuted so a future drop with real sound plays, but no mute affordance is drawn. The `Volume2` glyph beside the keyboard hints was replaced with a keyboard glyph, since it was being read as a mute indicator on files that are silent by construction. Even Scribe turns remain the only speech artefact; no chatter or speech synthesis was added.

Verified against a local dev server at 1440×900 with throwaway generated clips in the gitignored drop folder: the video clock and case clock track within about 330 ms, `l` moves both by ten seconds, slider seeks land on the right clip and offset, the ABP path redraws while playing, and per-second readouts change (for example 00:31:00 shows 87/53 at the hypotensive dip and 00:54:06 shows HR 68, ABP 109/66, SpO₂ 99%, EtCO₂ 35). The clips were then deleted to confirm the no-film path still rolls vitals at 1× behind the hatched gap. No media bytes are tracked by Git.

## Hosted field media

`read-case.ts` now supports the server-only `ORBOX_FIELD_MEDIA_BASE` variable for the four scheduled field clips. Local gitignored files remain first priority; when a local file is missing and the variable is set, the clip is marked available and receives the absolute HTTPS URL `${base}/${filename}`. The same `available` value already drives `FILM READY`, the field-film banner, and video mounting, so no separate thumbnail or player path was introduced.

The base is validated as an HTTPS directory URL without credentials, query, or fragment and normalized without a trailing slash. No remote request is made during package loading: Blob availability is the deployment contract. Without the variable and without local files, the existing hatched gap remains.

No media was added to Git. Typecheck, lint, a normal production build, and a production build with a representative Blob base all pass. The Vercel integration available to this agent returned HTTP 403 for the supplied Hospital Product project, so no project, protection setting, environment variable, or deployment was changed from this session; MiniBot can set the production variable and deploy the existing linked project after pulling this commit.

## Local role-screen recut

The `role-reductions` branch recuts only the reduction surfaces; it does not alter `Clips`, field-film chips, film readiness, tap-to-seek, the lap/roof player, rolling vitals, Scribe NOW rail, CVS panel, media resolution, or case-clock behaviour.

- **Surgeon** now opens on `Even Scribe · room record`: six short, source-linked chart sentences covering the supplied operation facts and the CVS documentation hole. Each row seeks its existing event span. Orders are framed as “Orders I placed”; clip pinning, attestation states and the family-summary lock remain.
- **PACU** now opens at `PACU · T+20 receive` with orders first, followed by three source-linked room changes and a compact pack-grounded watch module. Its PAC slot exposes ASA 2 and explicitly says airway, allergies and comorbidities are not in the pack. Field Film uses the unchanged `Clips` component in the adjacent column.
- **Night** keeps the player and adds a three-cell rail for active orders/drain, PAC availability and the recovered MAP-dip story. The right rail is now `Case Record Chat`, with eight short covering-RMO questions and the same real text-input path.

Track A remains selectable and degrades from the same components using only its available pack fields. No clinician names, identifiers, media bytes, outcome statistics, PAC details, opioid doses, or new provenance labels were added.

Shipped: `role-reductions` (through 0148c5b) was fast-forwarded onto `main`; MiniBot will `vercel --prod` the existing Hospital Product `or-box-demo` project.

## Case Record Chat correction

The prior Night rail called itself `Ask this film`, advertised `Pack-bound · ephemeral` and `Extractive`, and sent most queries to OpenRouter when configured. Those labels and the provider dependency are removed. Both question buttons and form submission now call one deterministic answerer directly against the loaded case record; the retained API route only echoes a validated pack-grounded fallback and never calls a model. The text input sits directly under the rail title so all eight prompts cannot push free-text chat below the fold.

The answerer has explicit clinical handling and paraphrases for drain, stump closure, intra-operative hypotension, cefazolin, PAC availability, CVS documentation, post-operative orders and opioid doses. It then passage-matches free text across event notes, clip notes, the reduced timeline, transcript turns, handoff actions, watch items and allowed metadata. Events, clips, timeline rows and Scribe turns generate clickable clock citations; metadata-only facts such as cefazolin and ASA do not claim a fabricated time span. Missing facts answer exactly `Not in this record.` PAC allergy/airway questions and opioid-dose questions therefore refuse rather than infer.

The eight Night prompts were manually exercised along with nearby free text (`drain in?`, `stump clips?`, `BP drop?`, `cefazolin?`). Citation controls seek the existing case clock. The Field Film component and both player panes remain unchanged.

## Environment variables

- `ORBOX_FIELD_MEDIA_BASE`

No values are stored in the repository or this report.

## Run instructions

Local:

```bash
npm install
npm run dev
```

Vercel: import the repository as a Next.js project, optionally add the two server-side environment variables above, and deploy with the default `npm run build` command. No database, authentication provider, or persistent service is required.
