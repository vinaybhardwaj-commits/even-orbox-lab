# OR Box demo: every version

The OR Box demo app (`or-box-demo`, Next.js) has its full git history in this repo. Each branch of the original repo is pushed here as `or-box-demo/<branch>`. Each tag is pushed as `or-box-demo/<tag>`. The two folders on `main` are snapshots for quick reading.

Get any version:

```
git fetch origin 'refs/heads/or-box-demo/*:refs/remotes/origin/or-box-demo/*' 'refs/tags/or-box-demo/*:refs/tags/or-box-demo/*'
git worktree add ../obd-preview origin/or-box-demo/demo/film-merge
```

## What runs where (t4, tailnet only)

| copy | port | commit | git ref | snapshot on main |
|---|---|---|---|---|
| Live | 43127, and `orbox.llmvinayminihome.uk` behind Cloudflare Access | d665a4d | `or-box-demo/three-examples`, tag `or-box-demo/live-20261125b` | `demo/or-box-demo/` |
| Frozen copy of live | 43126 | d665a4d | same | same |
| Preview | 43128 | ed85bf4 | `or-box-demo/demo/film-merge` | `demo/or-box-demo-preview/` |

The preview holds every screen: Case history, Surgeon note, Handover with the anaesthesia record, the knob path (`/knob-sim`, knob mirror and status line, `knob-gateway/`), the tablet page (`/tablet?ot=OT3`) and the full-film playback with captions.

## Work not yet on the preview

| branch | commit | what it adds |
|---|---|---|
| `or-box-demo/demo/full-film` | 765489c | Full film round B: Surgeon note scrubs the tape, uncovered clips stay bars, no 34-minute rewind, deduped captions in film ask, camera label from the manifest. Built, not yet reviewed |
| `or-box-demo/demo/tablet-b` | 8358545 | Tablet page sized for the iPad (root font scale on `/tablet`, bigger grids) |
| `or-box-demo/demo/knob-gw-k2` | 65987dd | Knob gateway cursor rate limit (latest state always sent) |

## Every live and shown version (tags)

Each frozen copy on t4 (`~/srv/or-box-demo-stable-<sha>`) is one of these.

| tag | commit | date | change |
|---|---|---|---|
| shown-20261116 | 008d4ba | 16 Nov | Film panel: picture age in seconds and whole minutes |
| shown-20261116b | 5c34ae6 | 16 Nov | Operative note round 6: switch between doctor's note and AI draft |
| shown-20261116c | cc15eb9 | 16 Nov | Operative note round 7: one rank for facts, negation guard |
| shown-20261117 | ea85939 | 17 Nov | Operative note round 9: drains, "no blood given" holds |
| shown-20261117b | 12c5762 | 17 Nov | Operative note round 10: draft lines keep their origin |
| shown-20261119 | b80c98f | 19 Nov | Operative note hotfix: edited blood-loss figure |
| live-20261123 | 15b4f24 | 23 Nov | Case history reads the Surgeon note store |
| live-20261123b | e094785 | 23 Nov | Surgeon note v2: signer rules |
| live-20261124 | 2ec0788 | 24 Nov | Surgeon note v2: blood figure parsing |
| live-20261124b | 769c2cb | 24 Nov | Anaesthesia record part D |
| live-20261124c | c68f8fc | 24 Nov | Anaesthesia record part E |
| live-20261125 | 997d630 | 25 Nov | Anaesthesia record: one stored-tray check |
| live-20261125b | d665a4d | 25 Nov | PAC block: Medication row from the PAC (current live) |

## All branches

51 branches, from `role-reductions` (13 Sep, mobile-first mockup) to `demo/full-film` (9 Dec). Run `git branch -r --list 'origin/or-box-demo/*'` after the fetch above. Feature areas by branch prefix: `ui-*` and `waves-ui` (viewer), `handover*`, `history`, `surgeon*`, `note*`/`otnote*` (operative note), `captions*`, `film*`, `record2`, `scores`, `interv`, `xmodel`, `peska`, `pac-ebl`, `knob*`, `tablet*`, `vocab2`, `handover-tech`.

## Knob firmware

The CrowPanel knob firmware (`knob-fw`, ESP32, Arduino) is pushed as `knob-fw/master` (base) and `knob-fw/k1-cursor` (current, 9f07869). Snapshot of `k1-cursor` on main: `knob/firmware/`. The 3D case scripts and renders are in `knob/case/`. Wi-Fi credentials, the device token and keys live in the knob's NVS and in gitignored `secrets.*` files, never in this repo.

## Demo tooling

`demo/tooling/` holds the t4 check scripts (`six-check.mjs` and the others, run against a base URL with a Chrome binary) and the preview build script. Case packs with real patient data stay on t4 and are not in this repo.
