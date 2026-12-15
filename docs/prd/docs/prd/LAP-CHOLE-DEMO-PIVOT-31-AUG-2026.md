# Demo pivot — lap chole is the case (31 Aug 2026)

V rejected the simulated craniotomy (no EHRC data on those cases) and the cartoon field schematic. Primary demo case is **laparoscopic cholecystectomy**.

## Two vision jobs (do not mash)

| Pane | Camera | Job | Lineage |
|---|---|---|---|
| Roof | Even's one ceiling camera | Caps, door, occupancy, who swapped in the sterile field → SSI traffic | Grantcharov / Even |
| Lap | Tower | Overlay on cystic duct, cystic artery, CBD, Calot, critical view of safety | **SciAlytics** Cholecystectomy Assistant (to be licensed). CAMMA/Padoy lineage. |

SciAlytics.io: real-time SaMD for lap chole, plus post-op video QA. Overlay language is thin structure labels on tissue, not bounding-box spam, not SVG ellipses.

## Timeline (the product)

One playhead. Blended tracks:

- Mindray vitals (HR, ABP, SpO2, etCO2, temp)
- Audio (Plaud wav, presented as Even Scribe; diarize via Mini `/diarize` when we have the file)
- Door events
- Cap / role-swap events in field
- Structure-ID / CVS tags from the lap overlay

## Watch list (this patient)

- SSI traffic: door count + unique people + position swaps while the wound is open
- CVS / structure ID (or failure to obtain CVS)
- Timeout
- Any hypotensive span from physio

No invented “AI prevented X%” numbers. Traffic is countable. Overlay is labeled **SIMULATED / SciAlytics-class** until the license and real lap video exist.

## UI

- Default case: sim-lap-chole. **Remove craniotomy from the switcher.**
- PACU reduction still default. Player drill-in.
- Player: lap 16:9 **hero** (overlay on), roof **secondary** (plan view, colored caps, door). Not two equal cartoons.
- Layout must not be janky: dense, clinical, SciAlytics-quiet. No SaaS cards.

## Honesty

Roof people-tracking is simulated until a real roof file lands. Lap overlay is simulated SciAlytics-class until license + real tower file. Same chrome when real media drops in.

## SciAlytics overlay (locked from their homepage video, 31 Aug 2026)

Site is marketing-only. Real overlay lives in one 31.5s MP4 on scialytics.io ("AI-Augmented Laparoscopic Cholecystectomy").

- **Masks, not boxes, not contour labels.** Translucent filled anatomy: bright green gallbladder, yellow cystic duct, red cystic artery, darker green/teal at dissection plane. Instruments: opaque tan/beige mask.
- **Instrument labels:** small blue dot + blue sans-serif at tool tip (`Grasper`, `Clipper`).
- **Phase strip (left edge):** 7 stacked pastel chevrons, current in bold white: Preparation → Calot triangle dissection → Clipping and cutting → Gallbladder dissection → Gallbladder packaging → Cleaning and coagulation → Gallbladder extraction. Progress, not a scrub bar.
- **CVS box (top-right of feed):** heading `CVS`, items C1 C2 C3 ticking green.
- Density: 3–5 anatomy masks + 1–2 instrument labels + phase + CVS. Moderate.
- Their capture is 3-pane (overlay lap / raw lap / wide OR). **We do not copy that chrome.** Even's second pane is the roof camera (caps, door, SSI traffic). Timeline under both is ours (Mindray + audio + door/cap + structure tags).
- Copy the visual *class*. Label SIMULATED / SciAlytics-class until license + real tower file.
- Frames and notes: `docs/reference/scialytics/` (copied from Grantcharov reconnaissance).
