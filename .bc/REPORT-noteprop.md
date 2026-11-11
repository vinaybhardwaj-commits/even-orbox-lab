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

## Addendum 2 (Sonnet 5.5, global.anthropic.claude-sonnet-5-5). 11 Nov 2026
Verify: typecheck 0, lint 0, build --webpack pass. check-packs (oref packs + public) 0 FAIL. check-ui (ports 43930-32): 99 PASS / 2 FAIL (VU6, VU10: need coded-alarm and no-speech film packs, not on this machine; same on 351d4c9) / 1 SKIP (FV1, no FILM_URL). Same script on a 351d4c9 build: 25 FAIL, every check below among them.
- N1 fixed: waiting question is derived from the server's pending slot (back after reload); Stop sends `dismiss` (slot reopened, not counted); words that fit another section go there and the question keeps waiting. Checks: N1 (api), N1 on the screen, N1 Stop.
- N2 fixed: sentences carry stable ids (n1.., counter never reused, kept in Neon extra); edit/remove/pick take `lineId`; unknown id = 409, view reloads. Checks: N2, N2 on the screen.
- N3 fixed: questions walk policy.mouth_priority (team, anaesthesia, pre-op, procedure, findings, ... post-op diagnosis, instructions last); NABH only filters. Check: NP3.
- N4 fixed: meta/manifest procedure and named team become waiting sentences (`mprocedure`, `mteam`, source OT note) so they are not asked. Check: NP3b.
- N5 fixed: every section is a drop target (slim row where it holds a sentence). Check: NP9.
- N6 fixed: proposal row and Send to menu shrink to the screen; NP8 opens the knee's Not placed list at 390.
- N7 fixed: lap keeps "One gap" and n/3; slot sheets read "Question". Check: N7. Lap baseline fixture lost the printed clip source (G11).
- N8 fixed: src/lib/speech-base.ts, used by both speech routes. Check: check-packs NP-5.
- Sheet split done: slots, say, never-ask, order (policy.mouth_priority), cap in each lib/note-agent/*.json; nabh-elements.json (source "unsourced"); sheet-extras.json and the stale src copy of the lap sheet removed (nothing read it). build-note-seed routes specimens/counts/implants. Checks: NP-1, NP-3, NP-4.
- N9 fixed: one note per case id (session id no longer picks the note), second tab/reload sees the signed note. Check: N9. On service restart without DATABASE_URL every note, signed ones too, starts again from its pack; with DATABASE_URL it survives.
- G5: FV1 now needs currentTime within 1 s of the clip target and readyState >= 2 within 1.5 s of the click (not run here).
- G6 fixed: snapshot hidden when no clip is active. Check: G6.
- G11/G12 fixed: card source and caption model line removed. Checks: G11 G12, F3, NP-7.
- G13 fixed: first pack's mount fetch no longer seeks (initial playhead = first clip). Check: G13.
- G7 fixed: bracketed device codes stripped from event/clip/role prose at read time (same family as alarmLabel). Checks: G7, NP-6.
Decisions: one-note-per-case needed separate packs for the shared-case checks; team seeded only where meta names people; FESS-style meta procedure shown as typed (e.g. "FESS.").

## Addendum 3 (Sonnet 5.5, global.anthropic.claude-sonnet-5-5). 12 Nov 2026
Verify: typecheck 0, lint 0, build --webpack pass. check-packs (oref packs) all pass. check-ui (ports 43930-43938, oref packs, FILM_URL via an h1+h2 TLS proxy): 107 PASS / 2 FAIL (VU6, VU10: need coded-alarm and no-speech film packs, same as before) / 0 SKIP. Same script on 8eef4da: N11 N12 N13 N14 N15 N16 N17 fail, NP-6 (N19) fails in check-packs.
- N10 fixed: FV1 times click to correct frame directly (currentTime within 1 s, readyState >= 2, not seeking), fails over 1.5 s, no later path. Via h2 proxy, 3 runs each: head PASS 3/3 (reviewer's film.mjs: lit 355 ms); f6be0a3 FAIL 3/3 (3148, 3695, 4060 ms; film.mjs lit 1634 ms).
- N11 fixed: classifyReply: filler ("okay", "one second", "hmm") is dropped and the question keeps waiting; filed under the asked section only if it hits its listen terms or holds a name, a value or a negative and fits no other section; else placed by content, or kept in Not placed (state.unplaced, sendable to any section). Check: N11.
- N12 fixed: waiting question, question count and line count are per session id inside the one case note (asks); other sessions' words go by content and never trigger the next question. Check: N12 (N1 checks now use the asker's session id).
- N13 fixed: flag "simulated" packs get a note per visitor session (key case id + session id), not written to the file store; every other case shares one note; the 200-line cap is per session. Check: N13 (200 lines from one writer, a new writer still accepted).
- N15 fixed: stored notes carry a version; a write made on a stale version is refused (memory/file: compare inside a per-key lock; Neon: UPDATE ... WHERE version = n, INSERT ... DO NOTHING) and the request is redone from fresh state (8 tries, then 409). Check: N15 (70 ms pause on every load/save, ORBOX_NOTE_STORE_LATENCY_MS, test only; the same 4 lines patched into 8eef4da's store for the comparison run). Neon itself not run here.
- N17 fixed: edit requires expectedText (400 without); other text on the note = 409 and the screen reloads and closes the edit. Check: N17 (API and screen).
- N16 fixed: note key is the pack's manifest case_id; the declared alias only labels the state. Check: N16 (two packs declaring one case keep two notes).
- N19 fixed: alarmProse strips a bracketed number only in alarm prose or in the device-code range (six digits starting 1); "Blood loss (500) mL" survives. Check: check-packs NP-6.
- N14 done: with no DATABASE_URL and ORBOX_NOTE_STORE_DIR set, each shared case's note is one JSON file (name has the case id and a hash), written whole to a temp file and renamed, mode 0600 in a 0700 directory; env absent = as today. Check: N14 (sign, restart, still signed and closed; no env: restart starts again; no .tmp left). The owner thread sets the env on the unit.
- N18 (no change): the live open seed moves one item (Skin closure to Counts) if build-note-seed is rerun; live packs not touched.
Decisions: "simulated" = manifest flag "simulated" (the lap demo); signed state and Not placed words live in the shared note, questions in each session. A bare "yes"/"yeah" is filler. The tab's session id is the sessionStorage id, so a reload keeps its question and a new tab does not. Old clients that edit without expectedText get 400. Lap sheet's own gap rules untouched.
Untested: Neon (N15 under DATABASE_URL), two processes sharing one store dir (the lock is per process), real microphone.
