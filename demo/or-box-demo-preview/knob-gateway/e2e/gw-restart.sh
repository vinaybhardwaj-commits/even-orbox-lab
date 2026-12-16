#!/bin/sh
# E2E helper: stop or start the test gateway by PID file. Usage: gw-restart.sh kill | start
# Env: GW_PIDFILE (default /tmp/knob-int-gw.pid), KNOB_GATEWAY_CONFIG, GW_LOG. Only the PID in the file is ever signalled.
set -eu
pidfile="${GW_PIDFILE:-/tmp/knob-int-gw.pid}"
here="$(cd "$(dirname "$0")" && pwd)"
case "${1:-}" in
  kill) pid="$(cat "$pidfile")"; kill -9 "$pid"; echo "killed $pid" ;;
  start) KNOB_GATEWAY_CONFIG="${KNOB_GATEWAY_CONFIG:?}" nohup setsid node "$here/../dist/src/main.js" >> "${GW_LOG:-/tmp/knob-int-gw.log}" 2>&1 &
         echo $! > "$pidfile"; echo "started $(cat "$pidfile")" ;;
  *) echo "usage: $0 kill|start" >&2; exit 2 ;;
esac
