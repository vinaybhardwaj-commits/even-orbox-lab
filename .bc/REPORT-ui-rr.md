# REPORT demo-ui-rr (branch demo/ui-rr, from demo/ui-fix3)
Model that served me: Sonnet 5.5 (global.anthropic.claude-sonnet-5-5).
Changes (src/components/or-box.tsx, src/lib/assistant.ts, src/lib/physio.ts):
- Vitals tiles: RR tile when the pack has rr values; EtCO2 tile hidden when it has none (TKR). Tiles are a wrapping flex row (data-vitals-tiles): one row at 1440, 3+2 at 390, no sideways scroll.
- Trace: RR row (violet, data-trace="rr") scaled to the data, 12% padding, minimum span 8; RR alarms shade it.
- Night chat: "respiratory rate", "RR", "ventilat*" questions answer from physio rows: range, and changes of 2 or more that stayed (next row still within 1 of the new value), with case-clock times; "Not in this record." when no rr.
Checks: check-packs RR1-RR4 (3 FAIL on the old src, pass now); check-ui RR-UI1..RR-UI6 (new tile/trace/chat/width checks; old code has no RR tile or trace). Old tile selector .grid-cols-4 renamed to [data-vitals-tiles].
Verify: typecheck ok, lint ok, build ok. check-packs: all passed. check-ui on 100.86.4.104:43991: PASS 52 / FAIL 0 / SKIP 3, 0 console errors. The 3 SKIPs (N9-N11) are existing: the staging packs declare no note_agent.
Screenshots: .bc/shots-ui-rr/ (TKR and open, 3 views, 1440 and 390; 12 files, 0 console errors). They show private case text, so they are not committed.
Servers started by the scripts were killed by process group by the scripts. No push, no deploy, no port 43127, nothing denied.
