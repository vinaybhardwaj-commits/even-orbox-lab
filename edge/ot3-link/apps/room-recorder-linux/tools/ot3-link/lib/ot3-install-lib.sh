#!/usr/bin/env bash
# Shared helpers for the ot3-link installers. Sourced, not executed.
# shellcheck shell=bash

DRY_RUN=0
STAND_IN=""
OT3_STAND_IN_ALLOWED=()
CHANGED=0
EXTRA_ARGS=()
export LIBDIR=/usr/local/lib/ot3-link
export CONFDIR=/etc/ot3-link
export STATEDIR=/var/lib/ot3-link
export UNITDIR=/etc/systemd/system
export CHANGED

log() { printf '[ot3-link] %s\n' "$*"; }
die() { printf '[ot3-link] ERROR: %s\n' "$*" >&2; exit 1; }

# run CMD...: execute, or print under --dry-run.
run() {
  if ((DRY_RUN)); then printf '[dry-run] %s\n' "$*"; else "$@"; fi
}

# check_host WANT_HOST WANT_ARCH: refuse on the wrong machine.
# Overrides are honoured ONLY with --dry-run so a real run cannot be spoofed.
check_host() {
  local want_host=$1 want_arch=$2 host arch
  host=$(hostname)
  arch=$(uname -m)
  if ((DRY_RUN)); then
    host=${OT3_HOSTNAME_OVERRIDE:-$host}
    arch=${OT3_ARCH_OVERRIDE:-$arch}
  fi
  host=${host,,}
  if [[ -n $STAND_IN ]]; then
    [[ ${STAND_IN,,} == "${host,,}" && " ${OT3_STAND_IN_ALLOWED[*],,} " == *" ${host,,} "* && $arch == "$want_arch" ]] ||
      die "--stand-in=$STAND_IN not allowed on $host"
    ((DRY_RUN)) || logger -t ot3-link "STAND-IN: $want_host role installed on $host by ${SUDO_USER:-root}"
    log "STAND-IN for $want_host on $host"
    return 0
  fi
  if [[ $host != "${want_host,,}" ]]; then
    die "wrong host: this installer is for '$want_host', found '$host'"
  fi
  if [[ $arch != "$want_arch" ]]; then
    die "wrong architecture: expected '$want_arch', found '$arch'"
  fi
  log "host check ok ($host, $arch)"
}

require_root() {
  if ((DRY_RUN)); then return 0; fi
  [[ $(id -u) -eq 0 ]] || die "run as root (sudo)"
}

parse_common_args() {
  local a
  for a in "$@"; do
    case $a in
      --dry-run) DRY_RUN=1 ;;
      --stand-in=*) STAND_IN=${a#--stand-in=} ;;
      -h | --help) sed -n '2,12p' "$0"; exit 0 ;;
      *) EXTRA_ARGS+=("$a") ;;
    esac
  done
}

# put SRC DEST MODE: install a file only if content differs.
put() {
  local src=$1 dest=$2 mode=$3
  if [[ -f $dest ]] && cmp -s "$src" "$dest"; then
    log "unchanged: $dest"
    return 0
  fi
  CHANGED=1
  run install -D -m "$mode" "$src" "$dest"
}

# put_text DEST MODE TEXT: same, for generated content.
put_text() {
  local dest=$1 mode=$2 text=$3 tmp
  tmp=$(mktemp)
  printf '%s\n' "$text" >"$tmp"
  if ((DRY_RUN)); then
    if [[ -f $dest ]] && cmp -s "$tmp" "$dest"; then log "unchanged: $dest"; else
      printf '[dry-run] write %s (mode %s):\n' "$dest" "$mode"
      sed 's/^/[dry-run]   | /' "$tmp"
    fi
  else
    put "$tmp" "$dest" "$mode"
  fi
  rm -f "$tmp"
}

# put_text_once: write only if DEST is missing (operator-edited config).
put_text_once() {
  local dest=$1
  if [[ -e $dest ]]; then log "kept existing: $dest"; return 0; fi
  put_text "$@"
}

install_packages() {
  local missing=() p
  for p in "$@"; do
    dpkg -s "$p" >/dev/null 2>&1 || missing+=("$p")
  done
  if ((${#missing[@]} == 0)); then log "packages present: $*"; return 0; fi
  CHANGED=1
  run apt-get install -y --no-install-recommends "${missing[@]}"
}

# chrony must read /etc/chrony/conf.d and sources.d (Ubuntu 24.04 default).
check_chrony_dirs() {
  local f=/etc/chrony/chrony.conf
  if ((DRY_RUN)) && [[ ! -f $f ]]; then log "(dry-run: skipping $f include check)"; return 0; fi
  grep -Eq '^\s*confdir\s+/etc/chrony/conf\.d' "$f" || die "$f lacks 'confdir /etc/chrony/conf.d'"
  grep -Eq '^\s*sourcedir\s+/etc/chrony/sources\.d' "$f" || die "$f lacks 'sourcedir /etc/chrony/sources.d'"
}

# chrony_reload: validate the merged config before restarting.
chrony_reload() {
  if ((DRY_RUN)); then
    printf '[dry-run] chronyd -p -f /etc/chrony/chrony.conf >/dev/null  # validate\n'
    printf '[dry-run] systemctl restart chrony\n'
    return 0
  fi
  if ! chronyd -p -f /etc/chrony/chrony.conf >/dev/null 2>&1; then
    die "chrony config failed validation; NOT restarting chrony (remove the drop-ins)"
  fi
  systemctl restart chrony
}

daemon_reload() { run systemctl daemon-reload; }

# stand_in_marker: record (or clear) that this host is a stand-in for orbox3.
stand_in_marker() {
  [[ -n $STAND_IN ]] || return 0
  put_text "$CONFDIR/STAND-IN" 0644 "stand_in=$STAND_IN
date=$(date -u +%FT%TZ)
user=${SUDO_USER:-root}"
}

# bt_powered: does the default controller report "Powered: yes"?
# No pipe: grep -q exiting early would SIGPIPE bluetoothctl and fail under pipefail.
bt_powered() { [[ $(timeout 10 bluetoothctl show 2>/dev/null) =~ Powered:\ yes ]]; }

# bt_radio_ready: rfkill-unblock bluetooth, power the adapter on, and require
# "Powered: yes" within OT3_POWER_WAIT_S (default 10) seconds. A hard block (or
# no controller) is a hard failure with the reason; it never loops.
bt_radio_ready() {
  if ((DRY_RUN)); then
    printf '[dry-run] rfkill unblock bluetooth  # skipped if rfkill is absent\n'
    printf '[dry-run] bluetoothctl power on\n'
    printf '[dry-run] require "Powered: yes" from bluetoothctl show (~10s), else fail with rfkill state\n'
    return 0
  fi
  local i rl why
  if command -v rfkill >/dev/null 2>&1; then rfkill unblock bluetooth 2>/dev/null || true; fi
  timeout 10 bluetoothctl power on >/dev/null 2>&1 || true
  for ((i = 0; i < ${OT3_POWER_WAIT_S:-10}; i++)); do
    bt_powered && return 0
    sleep 1
  done
  bt_powered && return 0
  rl=$(rfkill list bluetooth 2>&1 | tr '\n' ' ') || true
  if [[ $rl == *"Hard blocked: yes"* ]]; then
    why="HARD block: needs the hardware switch or BIOS setting"
  elif [[ $rl == *"Soft blocked: yes"* ]]; then
    why="soft block persists after 'rfkill unblock bluetooth'"
  else
    why="no block reported; controller missing or bluetoothd not running?"
  fi
  die "adapter not powered (rfkill: ${rl:-unavailable}) - $why"
}

# bt_autoenable: ensure /etc/bluetooth/main.conf has [Policy] AutoEnable=true.
# Idempotent; backs up main.conf once; touches only that key.
bt_autoenable() {
  local f=${OT3_BT_MAIN_CONF:-/etc/bluetooth/main.conf} tmp
  if [[ ! -f $f ]]; then
    if ((DRY_RUN)); then printf '[dry-run] backup %s to %s.ot3-bak (if absent); set [Policy] AutoEnable=true\n' "$f" "$f"; else log "no $f: skipping AutoEnable"; fi
    return 0
  fi
  tmp=$(mktemp)
  awk '
    function emit() { if (!done) { print "AutoEnable=true"; done = 1 } }
    /^\[/ { if (sec == "Policy") emit(); sec = substr($0, 2, index($0, "]") - 2); print; next }
    sec == "Policy" && /^[#;]?[[:space:]]*AutoEnable[[:space:]]*=/ { emit(); next }
    { print }
    END { if (sec != "Policy" && !done) print "\n[Policy]"; emit() }
  ' "$f" >"$tmp"
  if cmp -s "$tmp" "$f"; then
    log "unchanged: $f (AutoEnable=true)"
  else
    CHANGED=1
    if ((DRY_RUN)); then
      printf '[dry-run] backup %s to %s.ot3-bak (if absent); set [Policy] AutoEnable=true\n' "$f" "$f"
    else
      [[ -e $f.ot3-bak ]] || cp -p "$f" "$f.ot3-bak"
      cat "$tmp" >"$f"
    fi
  fi
  rm -f "$tmp"
}
