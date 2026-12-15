#!/bin/bash
# one verified 20 GB trim step of ~/eta-data/tapes (files older than 14 days, each re-verified in R2 before unlink)
cd ~/wt/t4-vault/tools/t4-vault || exit 9
L=~/eta-data/t4-vault/trim-first.log
mkdir -p ~/eta-data/t4-vault
echo "== step start $(date -Is) df=$(df --output=avail -BG / | tail -1)" >> $L
n=$(find ~/eta-data/tapes \( -name "*.trim[0-9]*" -o -name "*.part[0-9]*" \) | wc -l)
echo "aside_before=$n" >> $L
[ "$n" = "0" ] || { echo "ABORT aside files present" >> $L; exit 3; }
python3 -B t4vault.py trim --root ~/eta-data/tapes --days 14 --verify-network --verify-limit 100 > /tmp/orb-trim-dry.json 2>>$L; echo "dry rc=$?" >> $L
if grep -Eq "vault_differs|not_in_vault|verify_error" /tmp/orb-trim-dry.json; then echo "ABORT dry run found vault problems" >> $L; exit 4; fi
printf "TAPES\n" > ~/eta-data/t4-vault/TRIM-ENABLED
python3 -B t4vault.py trim --root ~/eta-data/tapes --days 14 --execute --cap-gb 20 >> /tmp/orb-trim-exec.json 2>>$L; echo "exec rc=$?" >> $L
rm -f ~/eta-data/t4-vault/TRIM-ENABLED
n=$(find ~/eta-data/tapes \( -name "*.trim[0-9]*" -o -name "*.part[0-9]*" \) | wc -l)
echo "aside_after=$n" >> $L
python3 -B t4vault.py verify-trimmed --sample 50 > /tmp/orb-trim-verify.json 2>>$L; echo "verify rc=$?" >> $L
echo "== step end $(date -Is) df=$(df --output=avail -BG / | tail -1)" >> $L
