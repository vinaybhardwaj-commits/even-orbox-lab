# REPORT demo-ui-merge. Branch demo/ui-merged (from demo/ui-fix b235662), not pushed.
Model that served me: Sonnet 5.5 (global.anthropic.claude-sonnet-5-5). Nothing was denied.
## Merge
demo/noteagent (670c752) merged. Conflicts resolved: check-packs.mjs, check-ui.mjs (both lanes' checks kept, privateBase from noteagent), lap-role-text.json ("73 M" kept, listen/type/draft labels gone), case-types.ts and read-case.ts (milestones and noteSeed both kept). or-box.tsx merged cleanly (mount block and Reduction onSeek present).
## Items
1. build-note-seed.mjs reads only: surgery_name, sides, implants, anaesthesia, blood_loss, drain, dressing, patient age/sex. Any EMR item with a clock time or duration is dropped. Narrative, position, incision, postop_status are no longer read (so TKR OT-note items fell 40 -> 9). Both seeds rebuilt in staging; manifest.note_agent set.
2. Source marks: new sources `monitor` and `none`. OT note = EMR file only; Heard = item with a `cite` (transcript line overlapping a speech event; a Heard item with no cite reads as none); Film = film events; Monitor = physio/device events; orders and typed words = no mark. Staged counts: TKR none 14, ot_note 9, heard 6, monitor 2; open film 19, none 6, monitor 3.
3. milestones.json: reader accepts only {"items":[...]} (already so); fixture milestones-interim.json (object shape) + check-packs 5 + check-ui 5 (case loads, no milestones, no error).
4. Role labels: Heard marks carry a title "Heard · <mapped role>" via speakerLabel; transcript, NOW, chat were already mapped. The scan also rejects "speaker N" and "unknown".
5. Wide regex (plus withheld, gateway): 4 cases x 3 views x 1440/390 = 0 hits. The old "draft" exemption is removed from check-ui and still passes.
## Verify (ORBOX_PRIVATE_CASES_DIR=~/eta-data/orbox-staging/demo-ui-merge/cases)
typecheck pass; lint 0; build pass; check-packs all pass (new checks 5 and 6: EMR whitelist and marks, built from a synthetic pack); check-ui 43 PASS, 0 console errors, on http://100.86.4.104:43821.
24 screenshots, 0 console/page errors: .bc/shots-ui-merged/ (not committed). Servers stopped by PID.
## Decisions / notes
- Typed sentences in the note agent now carry no mark (they cite no line); N4 updated.
- check-packs expectations for the new TKR pack relaxed (row count > 1000, first row t finite); old exact values belonged to the older pack.
- Heard cite titles are not covered by a UI check (fixture cites do not match fixture transcript ids).
- Staging pack dir only was written; no private dir, no ~/srv.
