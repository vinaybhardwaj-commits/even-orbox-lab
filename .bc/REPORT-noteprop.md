# REPORT demo-noteprop (Builder). Model that served me: Sonnet 5.5 (global.anthropic.claude-sonnet-5-5)
Branch demo/noteprop from 143dfd4. Packs: ~/eta-data/orbox-staging/demo-noteprop/cases (knee, open facial). Shots (not committed): .bc/shots, 8 PNGs, knee and facial at 1440 and 390, no overflow.
## Verify
typecheck pass; lint 0. build: pass with `next build --webpack` only; Turbopack refuses the symlinked node_modules (I did not run npm ci, per brief).
check-packs: new NP-1, NP-2 pass; only V3, V6, V7 fail, they need a ventilator pack the staged folder lacks.
check-ui (PORT 43931, servers on 43931/43932/43933, all killed): 83 PASS / 6 FAIL / 1 SKIP, 0 console errors. The 6 FAILs (VU0, VU4, VU6, VU10, UA2, UA3) all need a ventilator or film pack that is not in the staged folder (VENT_IDS is empty, UA3 got id undefined); not run against the old build, so "not caused by this change" is inferred, not proven. FV1 skipped (FILM_URL).
New checks NP1-NP12: insert/edit/remove, citation ids kept through edit and into the signed note, not-placed list (menu, drag), questions only for empty required elements in order and capped at 3, speech route accepts every say line of every sheet and refuses other text (stubbed upstream, key "stand-in-not-a-key"), NABH list equals the empty required elements and a tap jumps, Sign not blocked, signed note refuses insert/edit/remove/ask (409), typed fallback and keyed voice-loop request order, 1440 and 390 no overflow, no id/status words.
## What was built
1. Proposals: panel "From the room record": per section the waiting sentences (seed items, clinical English transcript lines the seed does not cite, monitor events), source mark, room-clock time that seeks, Insert. Sections with nothing say "Nothing in the record". "Not placed" list: Send to… menu or drag. Edit and remove on every sentence. Lines keep `from` and `cites` (record ids) in state.
2. Questions: Spoken lines per sheet in sheet-extras.json (knee 12, facial 13, generic 13), cap 3, never-ask list. Speech route: any sheet's say lines, text checked before the key.
3. NABH: `nabh` list per sheet, "Still to cover" chips jump to the section. Sign never blocked.
4. Voice loop: Talk calls action "ask", speaks the question (waits for the audio), then listens; mic ignored while speaking; answer goes into the asked slot and the next question follows.
## Decisions
- Scope mismatch: the sheets are lib/note-agent/*.json and logic is src/lib/note-agent.ts (not in the allowed list; src/lib/note-agent/ held only a stale lap copy). I edited neither. Extras live in src/lib/note-agent/sheet-extras.json + extras.ts, merged at runtime (adds 4 slots to knee, 6 to facial, 2 to generic: surgeon/assistants, post-op diagnosis, specimens, counts, drains, implants, procedure). Lap sheet unchanged (its 18 beats stay); its NABH list covers only what it has; the rest is in `not_on_sheet`.
- or-box.tsx not touched. build-note-seed.mjs not changed. Added env ELEVENLABS_BASE_URL (stand-in only).
- Seed pre-writes stay as today; removed ones come back as waiting sentences. Questions come when Talk is pressed and after each answer, never in the middle of free dictation (a question there swallowed the next typed sentence; N4 showed it).
- Records held count: no question where a waiting sentence exists for the element. Surgeon names are not in the packs (roles only), so "Who assisted you?" is asked.
- Date and time: shown above the note from meta (room clock). Signature is the Sign action.
- The existing block on two conflicting values (reconcile rows) is kept; NABH never blocks.
## NABH sourcing
Element names: the owner brief's list (15 items). NABH standard text, clause numbers and exact wording: UNVERIFIED, not quoted; the lists need a check against the standard by someone who has it. Question wording is mine.
## Untested
Real microphone, ElevenLabs Scribe and real audio, https secure-context capture, a real ElevenLabs reply. Drag tested in Chromium only; touch drag not (the menu is the touch path).
