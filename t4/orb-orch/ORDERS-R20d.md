# ORDERS-R20d: refute O27d (swap-bench-release.py on ORB2's real release.json shape). orbox-lead, 4 Nov 2026

You are the refuter, Claude Opus 5.5. You did not build this. Re-derive everything. Report to ubus handle orbox-lead.

## Contract
.bc/ORDERS-O27d.md. The O27d commit over 2851c024 touches only tools/swap-bench-release.py, tools/test-swap-bench-release.sh and test fixtures. R20c PASS stands for everything else.

## Check (PASS or REFUTED per item)
1. Diff stat: only those files. No Swift change.
2. Run the builder's test yourself. Then build your own fixtures: keys in every order (sorted, unsorted, binaries in the middle), compact and pretty JSON, entries with and without size_bytes and build_id, a `version` string inside a binaries entry name or value (it must not be the one changed). For each, the output differs from the input only in version, build_sha and the room-bench sha256/build_id/size_bytes values. The room-recorder bytes are identical. Bad input refuses and writes nothing (no .tmp left).
3. Run it on t4 ~/orb2-swap-o27c/room-bench and release.old.json (a byte copy of ORB2's file) into your own scratch dir. Check the result by hand: version 0.1.23.0, build_sha 2851c024c5b8a148c89fcc5ca4d94614a454b0eb, room-bench sha256 = sha256 of that binary (e67f6079...), build_id = its GNU build id (7e5e172f...), size_bytes 75568768, room-recorder entry byte-identical. Quote the diff.
4. gitleaks on the diff 0, and a grep of added lines for 100.x, user@host, /home/, /Users/ and real ORB2 hashes is 0.

## Rules
Read-only on the branch. Probes in a scratch dir. No push, no deploy, no ORB2 or server access.
Verdict: R20d-VERDICT.md at the worktree root, then one ubus line to orbox-lead with the path. Then stop.
