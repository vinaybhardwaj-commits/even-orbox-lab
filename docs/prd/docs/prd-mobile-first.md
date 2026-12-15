# PRD slice — Mobile-first OR Box (v0)

**Status:** Locked 2026-09-13  
**Owner:** OR Box Designer  
**Applies to:** entire Even OR Box product (demo, Note Agent, film player + CC, Surgeon / PACU / Night, future roles)

## Problem

The current `or-box-demo` and early design specs are **desktop-first** (wide dual panes, dense chrome, hover-friendly controls). Clinicians will mostly open the case on a **phone or tablet** in PACU / wards / OT corridors. Desktop still matters for Night review and longer sessions, but it must be the same product stretched, not a separate UI.

## Design philosophy (non-negotiable)

1. **Mobile-first** — design the narrowest useful layout first (≈390px), then tablet (≈768px), then desktop (≈1280+).
2. **One information architecture** — same roles, same film, same captions, same note flows; only layout density changes.
3. **Thumb-reachable primary actions** — Play, CC, seek, role switch, note talk/chips within easy reach; no critical control only in a far corner.
4. **Film is the hero on small screens** — full-width lap field; roof / vitals / scribe as secondary sheets or collapsible rows, not a forced side-by-side.
5. **Readable CC** — caption overlay must remain legible on phone (size, contrast, safe area above controls); never clipped by the scrubber.
6. **Touch targets ≥ 44px** — CC, play, chips, role tabs.
7. **No hover-only affordances** — every action has a visible control or long-press alternative.
8. **Desktop = enrichment** — dual pane (lap + roof), wider timelines, more columns; never a requirement to complete a clinical task.

## Breakpoints (demo + product)

| Token | Width | Intent |
|-------|------:|--------|
| `phone` | &lt; 640px | Single column; film full bleed; chrome collapses |
| `tablet` | 640–1023px | Film primary; side sheets as drawers or stacked cards |
| `desktop` | ≥ 1024px | Current dual-pane density OK if it degrades cleanly |

## Demo remake priorities (`or-box-demo`)

### P0 — must ship soon
- Shared **case film player**: stack lap over roof on phone; keep CC + play + scrub usable with one hand.
- **Role switcher** and **case switcher** fit without horizontal overflow; Night tab always reachable.
- **PACU** receive cards stack; field chips are large tappable tiles (not tiny desktop buttons).
- **Surgeon** Note Agent talk UI usable on phone (mic, chips, signed note) without desktop sidebars.
- Caption overlay: safe padding above CC/scrubber; wraps; doesn’t cover the only play control.

### P1
- Night chat / grounded assistant as a bottom sheet on phone.
- Vitals strip: horizontal scroll or 2×2 grid instead of cramped 4-col on narrow widths.
- Persistent chrome (case + role) as a compact top bar with overflow menu if needed.

### P2
- Full visual QA matrix: iPhone SE / iPhone 14 / iPad portrait / iPad landscape / 1440 desktop.
- Prefer system safe-area insets (`env(safe-area-inset-*)`).

## Out of scope for this slice
- Native apps (PWA/responsive web first).
- Redesigning clinical content of the case pack.
- Phase 2 Note Agent Gemini reconcile UI (but any new UI must be mobile-first from day one).

## Success
- A surgeon can watch field film **with CC** on a phone in PACU without rotating to landscape as a requirement (landscape optional enhancement).
- All three roles reachable and usable on ≤390px width.
- Desktop layout still feels intentional, not a stretched phone page.

## References
- Live demo: https://or-box-demo-nine.vercel.app  
- Film CC PRD: `docs/prd-film-captions-and-note-reconcile.md`  
- Product locks: Note Agent + Gemini film/audio draft; hybrid note methodology per surgery type
