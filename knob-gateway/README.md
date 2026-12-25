# knob-gateway

WebSocket gateway between the OR Box knob (and the `/knob-sim` simulator) and the anaesthesia record API of the OR Box demo app. Spec: section 5 of `KNOB-SPEC-V1`. Its own package: Node 22 or later, TypeScript, one runtime dependency (`ws`).

The gateway makes these calls to the app and no others: `GET /api/anaes-record/cases`, `GET /api/anaes-record/active?ot=`, `GET /api/anaes-record/knob-menu?caseId=`, `GET /api/anaes-record?caseId=`, `POST /api/anaes-record` with `action: "add"` or `action: "void"`, and `POST /api/anaes-record/knob-cursor` (display only). Setup, closeout, sign, reopen, startover, tray_add and usual_save have no code path in it.

## Which case takes an entry

- R1. A knob entry is stored only in the case it names, and only when that case was the active case of the knob's OT at the moment of the press. A knob that is off line keeps showing the old case. What is pressed on it after that case closed may belong to the next patient, so it is never stored in the old case, not even when that case is made active again later. An entry pressed before the close and sent after it is stored in its own case.
- R2. A signed record takes no entry.
- R3. The knob deletes an entry only when the server has stored it, or when a person removes it on the knob. Every refusal keeps the entry on the knob, through a restart, and Last entries shows it.
- R4. When the server cannot be sure, it refuses. A refusal is visible on the knob. An entry in the wrong record is not.

The app decides R1 and R2. The gateway tells it the moment of the press (`made` = `t` + `off` minutes) when the knob sends `off`. Older knob software sends no `off`, and the app then takes an entry only when a press up to 10 minutes after `t` would still be inside the time the case was active.

## Run

    npm install
    npm run build          # bundles the app's cleanEntry, then compiles
    KNOB_GATEWAY_CONFIG=/path/to/knob-gateway.json node dist/src/main.js     # or: npm start

The config path is only in the environment variable. Copy `config.example.json`, keep the copy outside git.

## Config

| key | meaning |
|---|---|
| `listen.host`, `listen.port` | where to listen |
| `tls.cert`, `tls.key` | certificate chain and key files (wss), relative to the config file |
| `plain_ws` | `true` for local tests only, instead of `tls`. The config is refused unless `listen.host` is loopback (`127.0.0.0/8`, `::1`, `localhost`), and `start()` checks it again |
| `app_base_url` | the app, for example `http://127.0.0.1:43127` |
| `devices` | `{ "<name>": { "tokenHash": "sha256:<hex>", "ot": "OT3" } }`: the token hash of each device and the OT it is bound to. With `ot` null or absent, or the old form `"<name>": "sha256:<hex>"`, the knob never has an active case and nothing it sends is stored |
| `state_dir` | directory for the `seq -> { caseId, ids }` files (one per device, mode 0600) |
| `max_messages_per_second` | per device, default 5 |

A device name is 1 to 16 characters of `a-z`, `0-9` and `-`. Anything else is refused at load, and also in `hello`. That keeps `from = "knob:<device>:<seq>"` within 60 characters: 5 + 16 + 1 + 16 digits of the largest safe seq = 38.

## Token hashing

No plain token is kept anywhere. The config holds `sha256:<64 hex>` only, and a config with anything else in `devices` is refused. A token is 32 random bytes; one SHA-256 round is enough for a random value of that size (stretching is for guessable passwords). The compare is constant time, and it does the same work for an unknown device.

    npm run hash-token                 # prints a new token (once) and its tokenHash
    node dist/src/hash-token.js <tok>  # prints the hash of a token you already have

Put `tokenHash` into the config, and the token into the device (NVS). The gateway logs no token and no entry text, and its state files hold case ids and entry ids only.

## TLS

`scripts/make-certs.sh <dir> <host-or-ip>...` makes an own CA and a server certificate with those names as SANs. `ca.crt` goes to the device, which pins it. A client without that CA (or with another one) fails the handshake. The tests make a throw-away CA in `.test-certs/` (git-ignored) with `openssl`.

## Messages

JSON, one per frame, with a `type` field. The first frame must be `hello`; anything else closes the socket (code 4401), as does a bad token, an unknown device or a device name outside the pattern. Failed hellos are counted per address and device name; the count only quiets the log. A hello with a valid token is never refused because of other clients' failures. Device names are looked up as own keys only (`constructor` and `__proto__` are unknown devices), and every handler is wrapped so a bad frame gets an error line, never a crash; `main.js` also logs and survives an uncaught error.

| from | message |
|---|---|
| device | `hello { device, token, fw }`, `menu { caseId }`, `entry { seq, caseId, t, off?, body }`, `undo { seq }`, `cursor { seq, caseId, cursor }` |
| gateway | `welcome { now }`, `menu { menu, late?, now? }`, `no_case { now? }`, `ack { seq, ok, ids, line, dup? }`, `ack { seq, ok: false, error, retry? }`, `undone { seq, ok, error?, retry? }`, `error { error, for?, retry? }` |

- The gateway and the app run on one machine: the history of the active case has the app's clock, and the knob's clock comes from the gateway.
- The gateway sends `menu` or `no_case` for the active case of the knob's OT after `welcome`, at each change, and in answer to `menu` (whatever case it names).
- The `menu` message carries `late: true` beside `menu` when the app's menu answer says it: this app judges an entry by the moment of its press. The knob sends a refused entry again only after it has seen that word on the same link, so with an older app or gateway it sends none again.
- An answer to `menu` (not a push) carries `now`, the time of the gateway. The knob asks every 30 s and knows when it asked, so it keeps its clock right on a link that stays up for days, and after a change of the clock on this machine. Entries are judged by the moment of the press, so a wrong clock on the knob means refused entries.
- `off` is a whole number from 0 to 60: how many minutes before the press the stated time `t` is. Anything else is "That is not an entry." and nothing is written. It is not part of what makes an entry: a resend with or without it is the same entry.
- `ack` errors that are final (no `retry`): `case_closed` (R1, and a knob with no OT) and `record_signed` (R2). A message without `off` gets "The record is signed, so nothing was stored." in place of `record_signed`, because older knob software prints the word.
- `cursor` is what the knob's screen shows, passed to the app for the mirror. It gets no reply, has its own limit (at most 12 POSTs a second, the newest wins) and is never stored.
- `GET /status` (HTTP, same port) answers `{ devices: { <name>: { linked, lastSeenAt, fw } }, now }`. No token, address or case data.
- `seq` is a positive safe integer from the device's counter. `t` is ISO, made by the device. `body` is exactly `{ entry }` or `{ entries: [1 to 10] }`; any other key, or an `action` inside an entry, is refused. Only these entry fields are passed on: group, entry, name, dose, unit, route, mode, status, volume_ml, units, site, text (text or numbers only); everything else, including `t`, `from`, `by` and `id`, is dropped, and the gateway sets `t` and `from` itself and `by = "Knob <device>"`.
- The state keeps, per seq, the case, `t` and a hash of the body sent. The same seq with another case, time or body is refused with "That entry number was already used for a different entry." (`ok:false`, no write, state kept). With the state lost, the record's `from` decides: the stored entry must equal the sent entry after the app's own cleaning (`cleanEntry` from `src/lib/anaes-record/model.ts`, bundled by `scripts/bundle-model.mjs` into `dist/vendor/app-model.js`; the gateway keeps no copy of the rules), else the same refusal. A gateway-wide index of `knob:<device>:<seq>` entries on every case the app lists is built at start from the records, so a seq seen on one case is refused on another even with the state lost (an app without the cases route skips this). A state file that cannot be parsed is renamed to `<device>.json.bad-<ms>` and the device starts empty.
- Before adding, the gateway reads the record. An entry (cancelled or not) with the same `from` means "written already": the ack is `ok: true, dup: true` with those ids, and nothing is written. So a replay after a lost ack, after a gateway restart or after an undo never writes twice.
- When the app does not answer an add (timeout or dropped connection), the gateway reads the record for that `from` before replying: found means ack ok with those ids, not found means a `retry` ack. It looks once more after a refusal (409) too: an earlier, slow send of the same entry may have been stored in the meantime. Found means ack ok. When the record cannot be read then, the ack is a `retry`.
- A cancel on a signed record is refused with "The record is signed, so nothing was cancelled.", without the name of the signer.
- `undo` of an entry of a case that is not the active one, of which something still stands, is refused `case_closed`, except the device's own last entry within 10 s of its store (a late entry too).
- The log line of a stored entry has `late: true` when the case the knob was last told is another one, or none (also an entry that arrives before the first menu of a connection).
- `undo` voids the parts of that entry that still stand (found by the ids kept for the seq, or by the entry's `from`). When the record shows the entry with every part cancelled, the answer is `ok: true` and nothing is written, also when the case is closed or signed; this is looked at first. When the record does not show the entry at all, a closed case answers `case_closed` (an empty store proves nothing), and the active case answers `ok: true`. An unknown seq is `ok: false` with a plain line.
- `ack.line` is a generic join of the stored fields ("Test drug 50 mcg"). The app's own words are in the menu's `line`, which the device shows first.
- Added to the spec: `retry: true` on a refusal that is temporary (app unreachable, a 5xx, or the rate limit), so the device keeps the entry queued and resends; `error { for: "menu" }` when the menu cannot be read; the 4401 close code.
- Rate limit: more than 5 messages in any 1000 ms from one device gets `retry: true` and is not processed. Replying costs the device nothing against the limit.
- A case the app does not know is refused with the app's own line, "That case is not known.". The gateway does not keep a case list of its own.

## Tests

    npm test                                   # build, then the fake-app tests (no network, no app)
    KNOB_GW_APP_URL=http://127.0.0.1:43142 KNOB_GW_CASE=sim-lap-chole node --test dist/test/integration.test.js

`e2e/full-path.sh` runs the whole path on one machine: a knob, this gateway over TLS, the app in its production build and a throw-away store (about a minute). Run it after every merge that touches the record, the knob or the gateway. Build the app first with `npx next build --webpack`.

`npm test` runs `node --test` over `dist/test/*.test.js`. The integration test is skipped unless `KNOB_GW_APP_URL` is set; run it only against a test server with its own port and store (`ORBOX_NOTE_STORE_DIR=/tmp/...`), never against live or the preview. On a worktree whose `node_modules` is a symlink, start the app with `next dev --webpack` (Turbopack refuses the symlink).
