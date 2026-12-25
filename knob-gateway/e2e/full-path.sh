#!/bin/bash
# The full path on one machine: a knob (e2e/device.mjs) -> the real gateway over wss -> the real app in its production build -> a throw-away store. Then the gateway's integration test.
# Run it after every merge that touches the record, the knob or the gateway: two faults lived in the preview for a month because nobody did.
# Before: npm ci here and in the app, and `npx next build --webpack` in the app. No patient data: it uses the simulated case sim-lap-chole and an empty private folder.
# Usage: knob-gateway/e2e/full-path.sh        Env: APP_PORT (43145), GW_PORT (43146), CASE_ID. Exit code 0 when every check passed. It stops only what it started.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; gw="$(dirname "$here")"; repo="$(dirname "$gw")"
app_port="${APP_PORT:-43145}"; gw_port="${GW_PORT:-43146}"; case_id="${CASE_ID:-sim-lap-chole}"
[ -f "$repo/.next/BUILD_ID" ] || { echo "Build the app first: npx next build --webpack" >&2; exit 2; }
for port in "$app_port" "$gw_port"; do
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then echo "Port $port is in use. Give another one (APP_PORT, GW_PORT)." >&2; exit 2; fi
done
work="$(mktemp -d "${TMPDIR:-/tmp}/knob-full-path.XXXXXX")"; umask 077
app_pid=""; export GW_PIDFILE="$work/gw.pid" GW_LOG="$work/gw.log" KNOB_GATEWAY_CONFIG="$work/gateway.json"
stop_app() { if [ -n "$app_pid" ]; then kill -- "-$app_pid" 2>/dev/null || true; wait "$app_pid" 2>/dev/null || true; app_pid=""; fi; }
finish() { if [ -f "$GW_PIDFILE" ]; then kill "$(cat "$GW_PIDFILE")" 2>/dev/null || true; fi; stop_app; echo "logs and store: $work"; }
trap finish EXIT
# start_app <device>: the app with an empty store of its own, and OT3 bound to that knob
start_app() {
  mkdir -p "$work/$1-store" "$work/no-private-cases"
  ( cd "$repo" && exec env ORBOX_NOTE_STORE_DIR="$work/$1-store" ORBOX_PRIVATE_CASES_DIR="$work/no-private-cases" ORBOX_KNOBS="{\"OT3\":\"$1\"}" ORBOX_KNOB_SIM=1 ORBOX_ALLOWED_HOSTS=127.0.0.1,localhost \
    setsid node node_modules/next/dist/bin/next start -H 127.0.0.1 -p "$app_port" ) > "$work/$1-app.log" 2>&1 &
  app_pid=$!
  for _ in $(seq 1 100); do curl -fsS "http://127.0.0.1:$app_port/api/anaes-record/cases" > /dev/null 2>&1 && return 0; sleep 0.2; done
  echo "The app did not start: $work/$1-app.log" >&2; exit 1
}
( cd "$gw" && npm run --silent build )
"$gw/scripts/make-certs.sh" "$work/certs" 127.0.0.1 > /dev/null 2>&1
node "$gw/dist/src/hash-token.js" > "$work/token.txt"
sed -n 's/^token: //p' "$work/token.txt" > "$work/token"
cat > "$KNOB_GATEWAY_CONFIG" <<JSON
{ "listen": { "host": "127.0.0.1", "port": $gw_port }, "tls": { "cert": "$work/certs/server.crt", "key": "$work/certs/server.key" },
  "app_base_url": "http://127.0.0.1:$app_port", "state_dir": "$work/gw-state", "max_messages_per_second": 100,
  "devices": { "e2e": { "tokenHash": "$(sed -n 's/^tokenHash: //p' "$work/token.txt")", "ot": "OT3" } } }
JSON
status=0
start_app e2e
sh "$here/gw-restart.sh" start
sleep 1
GW_URL="wss://127.0.0.1:$gw_port" CA_FILE="$work/certs/ca.crt" TOKEN_FILE="$work/token" APP_URL="http://127.0.0.1:$app_port" CASE_ID="$case_id" node "$here/device.mjs" || status=1
stop_app
start_app knob-1
( cd "$gw" && KNOB_GW_APP_URL="http://127.0.0.1:$app_port" KNOB_GW_CASE="$case_id" node --test dist/test/integration.test.js ) || status=1
[ "$status" = 0 ] && echo "FULL PATH: all passed" || echo "FULL PATH: FAILED"
exit "$status"
