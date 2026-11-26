#!/bin/bash
# usage: logger_guard.sh <command...>   -- STOPs bvt_logger.py around a command, always CONTs after.
PID=$(pgrep -f '^venv/bin/python bvt_logger.py' | head -1)
if [ -z "$PID" ]; then echo "logger not found; continuing"; exec "$@"; fi
CMD=$(tr '\0' ' ' < /proc/$PID/cmdline); CWD=$(readlink /proc/$PID/cwd)
echo "logger pid=$PID cmd=[$CMD] cwd=$CWD"
case "$CMD" in *bvt_logger.py*) ;; *) echo "unexpected cmdline"; exit 2;; esac
kill -STOP $PID
trap 'kill -CONT $PID; echo "logger resumed, state: $(ps -o stat= -p $PID)"' EXIT
"$@"
