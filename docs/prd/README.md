# even-or-box

Home base for **Even OR Box** (Grantcharov). Mac Mini, `~/dev/even-or-box`.

Not Pulse. Not CAT. Not Scribe. Design pack, vendor drop specs, and demo code live here. Grantcharov coordinates builders against this tree.

**Demo target:** 22 Sep 2026 investor call. Honest by construction.

## Spec (read in this order)

1. `docs/prd/OR-BOX-PRD-30-AUG-2026-v0.2.md` — frozen product spec (D1–D10)
2. `docs/handover/OR-BOX-BUILD-HANDOVER-30-AUG-2026.md` — 22 Sep run of show
3. `docs/mockups/` — v1 five surfaces + v2 three locked cuts (PACU split, 02:00 composite, Track A sparse)
4. `docs/shots/` — PNGs of those mockups
5. `docs/vendor/` — Mindray CSV template + video spec for roof camera + lap tower

v0.1 PRD is kept as `docs/prd/OR-BOX-PRD-v0.1-superseded.md`. Do not build from it.

## Locked UI cuts

- PACU card stays up; film opens as a split, not a new page
- Night 02:00 is one chrome: player + assistant, citations seek
- Track A (real Mindray) is physio-only, hatched gaps, `PSEUDONYMIZED` banner

## Incoming hospital data

Physio: `docs/vendor/orbox-physio.template.csv` + header.  
Video: roof → `room`, lap tower → `field`. Source MP4/H.264 preferred; any common container as dump. Clock alignment with the CSV matters more than codec. Hours of 1080p are archive; the app plays a proxy + clips.

No PHI in this repo. Real case data is pseudonymized first (dates shifted, no names/MRN). `.gitignore` already blocks `.mp4` / `.mov` / `.env`.

## Layout

```
docs/prd/
docs/handover/
docs/mockups/
docs/shots/
docs/vendor/
context/          # harvested notes from Air / Mini (no PHI)
```

Demo app code (Next.js) lands at repo root when the early draft is promoted here.
