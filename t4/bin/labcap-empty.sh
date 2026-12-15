#!/bin/bash
# fable 9 Nov (newcat-orch GO 18:31 IST): empty ~/eta-data/_to_delete/ot3-labcap-r2verified-* ONLY after a fresh byte re-verify of every <stream>/<day> inside against R2 (0 differences each). Arg: day (YYYY-MM-DD) or all.
set -u; umask 077
RC=$HOME/.local/bin/rclone; S=$HOME/.claude/secrets/r2_t4_backup_write; LD=$HOME/oc/fable/r2/logs; mkdir -p $LD; L=$LD/labcap-empty-$(date +%F).log
mapfile -t K < <(grep -v "^\s*$" "$S")
export RCLONE_CONFIG_R2_TYPE=s3 RCLONE_CONFIG_R2_PROVIDER=Cloudflare RCLONE_CONFIG_R2_ACCESS_KEY_ID="${K[0]}" RCLONE_CONFIG_R2_SECRET_ACCESS_KEY="${K[1]}" RCLONE_CONFIG_R2_ENDPOINT="https://${K[2]#https://}" RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true
unset K
B=r2:eta-t4-backup/ot3-labcap-plain; T=$HOME/eta-data/_to_delete
exec 9>$HOME/oc/fable/r2/.lock-labcap; flock -w 600 9 || { echo "$(date -Is) lock busy" >> $L; exit 0; }
for Q in $T/ot3-labcap-r2verified-*; do
  [ -d "$Q" ] || continue
  ok=1; n=0
  for P in "$Q"/*/????-??-??; do
    [ -d "$P" ] || continue
    day=$(basename "$P"); st=$(basename "$(dirname "$P")")
    if [ "${1:-all}" != all ] && [ "$1" != "$day" ]; then ok=0; continue; fi
    n=$((n+1))
    if $RC check "$P" "$B/$st/$day" --download --one-way >> $L 2>&1; then echo "REVERIFIED $st/$day" >> $L; else echo "MISMATCH $st/$day: KEEP" >> $L; ok=0; fi
  done
  if [ $ok = 1 ] && [ $n -gt 0 ]; then sz=$(du -sb "$Q" | cut -f1); rm -rf "$Q" && echo "$(date -Is) EMPTIED $Q dirs=$n bytes=$sz" >> $L; else echo "$(date -Is) KEPT $Q (ok=$ok dirs=$n)" >> $L; fi
done
echo "$(date -Is) DONE" >> $L
