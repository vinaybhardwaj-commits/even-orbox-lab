# knob-gateway

WebSocket gateway between the OR Box knob (and the `/knob-sim` simulator) and the anaesthesia record API of the OR Box demo app. Spec: section 5 of `KNOB-SPEC-V1`. Its own package: Node 22 or later, TypeScript, one runtime dependency (`ws`).

The gateway makes five calls to the app and no others: `GET /api/anaes-record/cases`, `GET /api/anaes-record/knob-menu?caseId=`, `GET /api/anaes-record?caseId=`, and `POST /api/anaes-record` with `action: "add"` or `action: "void"`. Setup, closeout, sign, reopen, startover, tray_add and usual_save have no code path in it.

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
| `devices` | `{ "<name>": "sha256:<hex>" }`, the token hash of each device |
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
| device | `hello { device, token, fw }`, `cases {}`, `menu { caseId }`, `entry { seq, caseId, t, body }`, `undo { seq }` |
| gateway | `welcome { now }`, `cases { cases }`, `menu { menu }`, `ack { seq, ok, ids, line, dup? }`, `ack { seq, ok: false, error, retry? }`, `undone { seq, ok, error?, retry? }`, `error { error, for?, retry? }` |

- `seq` is a positive safe integer from the device's counter. `t` is ISO, made by the device. `body` is exactly `{ entry }` or `{ entries: [1 to 10] }`; any other key, or an `action` inside an entry, is refused. Only these entry fields are passed on: group, entry, name, dose, unit, mode, status, volume_ml, units, site, text (text or numbers only); everything else, including `t`, `from`, `by` and `id`, is dropped, and the gateway sets `t` and `from` itself and `by = "Knob <device>"`.
- The state keeps, per seq, the case, `t` and a hash of the body sent. The same seq with another case, time or body is refused with "That entry number was already used for a different entry." (`ok:false`, no write, state kept). With the state lost, the record's `from` decides: the stored entry must equal the sent entry after the app's own cleaning (`cleanEntry` from `src/lib/anaes-record/model.ts`, bundled by `scripts/bundle-model.mjs` into `dist/vendor/app-model.js`; the gateway keeps no copy of the rules), else the same refusal. A gateway-wide index of `knob:<device>:<seq>` entries on every case the app lists is built at start from the records, so a seq seen on one case is refused on another even with the state lost (an app without the cases route skips this). A state file that cannot be parsed is renamed to `<device>.json.bad-<ms>` and the device starts empty.
- Before adding, the gateway reads the record. An entry (cancelled or not) with the same `from` means "written already": the ack is `ok: true, dup: true` with those ids, and nothing is written. So a replay after a lost ack, after a gateway restart or after an undo never writes twice.
- When the app does not answer an add (timeout or dropped connection), the gateway reads the record for that `from` before replying: found means ack ok with those ids, not found means a `retry` ack.
- `undo` voids the ids stored for that seq that still stand. Nothing standing means `ok: true` and no write. An unknown seq is `ok: false` with a plain line.
- `ack.line` is a generic join of the stored fields ("Test drug 50 mcg"). The app's own words are in the menu's `line`, which the device shows first.
- Added to the spec: `retry: true` on a refusal that is temporary (app unreachable, a 5xx, or the rate limit), so the device keeps the entry queued and resends; `error { for: "menu" | "cases" }` when the app refuses a pass-through; the 4401 close code.
- Rate limit: more than 5 messages in any 1000 ms from one device gets `retry: true` and is not processed. Replying costs the device nothing against the limit.
- A case the app does not know is refused with the app's own line, "That case is not known.". The gateway does not keep a case list of its own.

## Tests

    npm test                                   # build, then the fake-app tests (no network, no app)
    KNOB_GW_APP_URL=http://127.0.0.1:43142 KNOB_GW_CASE=sim-lap-chole node --test dist/test/integration.test.js

`npm test` runs `node --test` over `dist/test/*.test.js`. The integration test is skipped unless `KNOB_GW_APP_URL` is set; run it only against a test server with its own port and store (`ORBOX_NOTE_STORE_DIR=/tmp/...`), never against live or the preview. On a worktree whose `node_modules` is a symlink, start the app with `next dev --webpack` (Turbopack refuses the symlink).
