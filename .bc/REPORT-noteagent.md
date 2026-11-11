# REPORT demo-noteagent (Builder). Model that served me: Sonnet 5.5 (global.anthropic.claude-sonnet-5-5)
Branch demo/noteagent. Staging packs: ~/eta-data/orbox-staging/demo-noteagent/cases (note_seed.json + manifest.note_agent for TKR and HyLED).

## Design points
1. Note written on open from the seed, no "Not yet stated" where a value exists: done (TKR 15/16 slots, HyLED 8/13; UI check N1/N9/N11).
2. Source marks OT note / Heard / Film only; Heard and Film sentences seek the case clock: done (N2, N10, N11).
3. Reconcile row for two differing values, one tap, unpicked row blocks Sign (UI disabled, server 409): done (N3, N9). TKR: blood loss 500 mL written vs about 250-300 ml per knee said at sign-out.
4. Empty slots listed as open questions; talk/type fills via listen matching: done (N4, N10). Typing also adds beside seeded slots.
5. Sign as before; "signed" badge only after signing, "draft" badge and both labels removed (also "Gateway-assisted"): done (N1, N3, N8).
6. No seed and no sheet shows nothing, "no beat sheet" sentence removed: done (N6, N7).

## Checks (run on http://100.86.4.104:43811, own server, killed)
typecheck, lint, build pass. check-packs 45 PASS. check-ui 32 PASS, 0 console errors. New: N1-N11 (ui), sheets, seed parser, seed-vs-sheet (packs).
Run with the default private dir (no seeds): check-packs and check-ui pass; N9/N11 skip.

## Seed items (counts only)
TKR: 49 = ot_note 40, heard 9, film 0. HyLED: 19 = ot_note 1, heard 0, film 18. Lap: no seed.

## Decisions
- Sheets: even-tkr-v0, even-open-facial-repair-v0 (extra optional fields: layout "by_slot", slot label, open_q). No spoken gaps on them.
- Item may carry optional `value`; two or more different values in one slot make a reconcile row. A typed sentence on such a slot becomes a further option.
- Mark "OT note" = written record (EMR file, role orders, meta procedure). Room rows with an event id and device events (BP/SpO2 dips) = "Heard" at the event time. Film events/captions = "Film"; captions route by the film event they fall in.
- Session id per case; server rebuilds from pack, takes only valid typed lines/picks from the client. DB: additive columns sheet_id, extra.
- By-slot sheets skip the gateway model path (text stays grounded in typed/said words).
- or-box.tsx: only the mount block, Reduction props and its two call sites (onSeek={seek}).
- F4 lap baseline: removed only the three dropped labels from scripts/fixtures/lap-role-text.json.
- node_modules symlink rejected by Turbopack: used npm ci. No .env files existed to copy.
- Staged HyLED media/ is a symlink out of the pack, so the media route 404s it by design; check N11 stubs it.
- Commit trailer: my own session attribution (per owner), not .bc/ATTRIB.txt.
- Screenshots: .bc/shots-noteagent/ (lap, tkr, hyled, trackA at 1440 and 390). Server on 43812 killed by PID.
## Denied steps
First compound setup command (pack copy) was denied; owner made the copy. None since.
