#!/bin/bash
# fable 9 Nov (nightly, orb-orch 16:45 GO): copy ot3-labcap day D-2 (IST) to R2 as plain objects (orb-orch 13:40 ask, V rule: cloud if t4 lacks space), verify every file by size + content, then move the local day dirs to _to_delete. Never touches 8 Nov+, ot3-live, ot3-case.
set -u; umask 077
RC=/home/eta/.local/bin/rclone; DAY=${1:-$(TZ=Asia/Kolkata date -d "2 days ago" +%F)}; L=$HOME/oc/fable/r2/logs/labcap-$DAY.log; mkdir -p $HOME/oc/fable/r2/logs; S=$HOME/.claude/secrets/r2_t4_backup_write
mapfile -t K < <(grep -v "^\s*$" "$S")
export RCLONE_CONFIG_R2_TYPE=s3 RCLONE_CONFIG_R2_PROVIDER=Cloudflare RCLONE_CONFIG_R2_ACCESS_KEY_ID="${K[0]}" RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="${K[1]}" RCLONE_CONFIG_R2_ENDPOINT="https://${K[2]#https://}" RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true
unset K
B=r2:eta-t4-backup/ot3-labcap-plain; SRC=$HOME/eta-data/ot3-labcap; Q=$HOME/eta-data/_to_delete/ot3-labcap-r2verified-$DAY
echo "$(date -Is) start day=$DAY" > $L
[ -e "$HOME/eta-data/ot3-case/$DAY/HOLD" ] && { echo "SKIP $DAY: ot3-case/$DAY/HOLD exists (orb-orch rule 10 Nov)" >> $L; exit 0; }
exec 9>$HOME/oc/fable/r2/.lock-labcap; flock -n 9 || { echo "already running" >> $L; exit 0; }
for st in o3-cam o3-mic2 pi-cond pi-diag pi-down; do for d in $(ls $SRC/$st); do
  [ "$d" = "$DAY" ] || continue
  P=$SRC/$st/$d; [ -d "$P" ] || continue
  n=$(find "$P" -type f | wc -l); sz=$(du -sb "$P" | cut -f1)
  (cd "$P" && find . -type f -print0 | sort -z | xargs -0 sha256sum) > /tmp/labcap-$st-$d.sha256
  $RC copy "$P" "$B/$st/$d" --transfers 8 --checksum >> $L 2>&1 || { echo "STOP copy $st/$d" >> $L; exit 2; }
  $RC copyto /tmp/labcap-$st-$d.sha256 "$B/$st/$d.SHA256SUMS" >> $L 2>&1 || { echo "STOP manifest $st/$d" >> $L; exit 2; }
  $RC check "$P" "$B/$st/$d" --download --one-way >> $L 2>&1 || { echo "STOP verify $st/$d" >> $L; exit 3; }
  echo "VERIFIED $st/$d files=$n bytes=$sz manifest=$(sha256sum /tmp/labcap-$st-$d.sha256 | cut -c1-12)" >> $L
  mkdir -p "$Q/$st"; mv -n "$P" "$Q/$st/" && echo "MOVED $st/$d -> _to_delete" >> $L
  rm -f /tmp/labcap-$st-$d.sha256
done; done
echo "$(date -Is) DONE" >> $L
