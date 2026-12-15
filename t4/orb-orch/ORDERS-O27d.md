# ORDERS-O27d: swap-bench-release.py must handle ORB2's real release.json. orbox-lead, 4 Nov 2026

You are the builder, Claude Sonnet 5.5, in worktree t4 ~/dev/eta-orbox-o27, branch orbox/o27-orb2-rebuild at 2851c024. Report to ubus handle orbox-lead.

## Fact (4 Nov 21:37 IST, the GO swap run, nothing written)
`tools/swap-bench-release.py ~/orb2-swap-o27c/room-bench ~/orb2-swap-o27c/release.old.json OUT 2851c024...` refused with `expected exactly one version`, rc=1, no output. release.old.json is a byte copy of ORB2's real file (t4 ~/orb2-swap-o27c/release.old.json, sha256 cf674ca00d88...). Its shape differs from the fixture in two ways:
1. Keys are sorted: `binaries` comes FIRST, then `build_sha`, `platform`, `version`. main() takes `head = data[:index of "binaries"]`, which is empty, so version and build_sha are never found.
2. Each binaries entry is a multi-line object with three keys in this order: `build_id`, `sha256`, `size_bytes` (an integer). The fixture has one-line entries with `sha256`, `build_id` only and no `size_bytes`.

## Fix
1. Find `version` and `build_sha` as top-level keys wherever they sit (outside `binaries`), not only before it. Keep the byte-for-byte rule: only the changed values move, every other byte stays.
2. Update `size_bytes` of the room-bench entry to the new binary's size when the input entry has it. Never add it when absent. Validate it as a non-negative integer on input and output. The room-recorder entry stays byte-identical, size_bytes included.
3. Add a second fixture `release-swap-input-sorted.json`, shaped exactly like ORB2's file: same key order, same indentation, multi-line entries, `size_bytes`, and placeholder hashes only (no real hash from ORB2). Extend test-swap-bench-release.sh to run every existing check on both fixtures, plus: the changed values are exactly version, build_sha, and room-bench sha256/build_id/size_bytes; a run on the sorted fixture then compared with `python3 -c 'json.load'` key order is unchanged.
4. Run the script for real (read-only inputs) on t4 ~/orb2-swap-o27c/room-bench + release.old.json, write to ~/orb2-swap-o27c/release.new.json, and paste `diff release.old.json release.new.json` into the report. Expected diff: 5 lines (version, build_sha, room-bench build_id, sha256, size_bytes 75568768).
5. Do not change any Swift code. Do not change D1.

## Gate
`tools/test-swap-bench-release.sh` passes. `python3 -O` run of the same checks passes. shellcheck on the test script 0. gitleaks on the diff 0. grep of added lines for 100.x, user@host, /home/, /Users/ and real ORB2 hashes (257d280e, 8f23718e, d87f4918, b2449e2f, cf674ca0) is 0. No swift build is needed (no Swift change); say so.

## Rules
No deploy, no ORB2 or server access, no push. Commit by exact filename. Add an O27d section to O27-REPORT.md (untracked), then one ubus line to orbox-lead with the commit. Then stop.
