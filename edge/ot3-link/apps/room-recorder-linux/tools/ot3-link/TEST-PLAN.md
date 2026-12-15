# ot3-link test plan (OT day; ORB3 and Pi within 10 m)

Set `O`=ORB3 BT MAC, `P`=Pi BT MAC (`bluetoothctl show | head -1` on each).
Record results in the table at the bottom. Pass limits are in brackets.

## 0a. Home test (Yoga + Pi side by side)
ORB3 role runs on the Yoga (`UbuntuYoga`, BT MAC 14:85:7F:D7:24:8F) as stand-in; Pi BT MAC E4:5F:01:CD:7D:81.
Use `O=14:85:7F:D7:24:8F`, `P=E4:5F:01:CD:7D:81`. Put them within 1-2 m, then run every step below with these changes:
- On the Yoga use `install-orb3.sh --stand-in=UbuntuYoga` (dry-run first) wherever step 0 says `install-orb3.sh`; confirm `/etc/ot3-link/STAND-IN` exists and `health.json` shows `stand_in`.
- Yoga runs GNOME NetworkManager: check `nmcli device` lists `pan0` as unmanaged after install.
- Tailnet chrony fallback is ORB3-only, so step 5 tests the PAN path only.
- Uninstall at the end with `uninstall-orb3.sh --stand-in=UbuntuYoga`.

## 0. Install (OrbOrch)
1. `install-orb3.sh --dry-run` then real, on ORB3; `install-pi.sh --dry-run NAP_MAC=$O` then real, on the Pi.
2. ORB3: `systemctl is-active ot3-nap` = active; `ip -4 addr show pan0` has 10.77.0.1/30; `sysctl net.ipv4.ip_forward` unchanged from before install.
3. `bluetoothctl show` on both: Discoverable no, Pairable no.

## 1. Pair [<= 2 min]
1. ORB3: `sudo /usr/local/lib/ot3-link/pair.sh $P`
2. Pi (within the window): `sudo /usr/local/lib/ot3-link/pair.sh $O --initiate`
3. Both: `bluetoothctl info <peer>` shows Paired, Trusted yes. Discoverable no afterwards.
4. Rerun both commands: prints "already paired and trusted", changes nothing.
5. ORB3: put `OT3_PEER_MAC=$P` in `/etc/ot3-link/health.env`.

## 2. Link up [<= 60 s after pairing]
1. Pi: `sudo systemctl restart ot3-pan-connect`; `ip -4 addr show bnep0` = 10.77.0.2/30.
2. `ping -c 20 10.77.0.1` from Pi, `ping -c 20 10.77.0.2` from ORB3: 0% loss; note avg RTT.
3. Isolation: ORB3 `ip route` has no route via pan0 beyond 10.77.0.0/30; Pi cannot reach ORB3's LAN addresses via bnep0.
4. ssh over PAN: ORB3 `ssh -o BatchMode=yes vinay@10.77.0.2 hostname` returns `pi`; `rsync -a --dry-run vinay@10.77.0.2:/tmp/ /tmp/x/` works.
5. Both `/var/lib/ot3-link/health.json` within 2 min: `link_up` true, `alarm.active` false.

## 3. Kill Bluetooth on the Pi [recovers <= 60 s]
1. Pi: `sudo systemctl stop bluetooth` (connect unit exits, restarts every 10 s) then `sudo systemctl start bluetooth`; or `sudo rfkill block bluetooth; sleep 20; sudo rfkill unblock bluetooth`.
2. Time until `ping -c1 10.77.0.1` works again. Journal shows connect state changes and watchdog misses.
3. Harder case: leave bluetooth stopped 3 minutes. Expect the watchdog to restart the connect unit at 3 misses; after 3 failed restarts it restarts bluetooth.service ("restarting bluetooth.service" in `journalctl -u ot3-pan-watchdog`). ORB3 `reconnect_count` increments.

## 4. Reboot the Pi [link + chrony back <= 3 min]
1. Note time. `sudo reboot` on the Pi.
2. Poll from ORB3 until `ping 10.77.0.2` answers. Then Pi `chronyc tracking`: Reference ID = 10.77.0.1 (or the tailnet address), |System time| small. No RTC: confirm a wrong clock after boot is stepped (journal `chronyd[...]: System clock wrong by ... sec, adjustment started` or `Selected source`).

## 5. Pull the internet [Pi within 10 ms of ORB3]
1. Disconnect ORB3's and the Pi's internet (unplug uplinks; tailnet may stay or be stopped with `tailscale down` on the Pi to force the PAN path).
2. Wait 10 min. ORB3 `chronyc tracking` shows it is serving (stratum 10 once pools are lost; `chronyc sources` all unreachable).
3. Pi `chronyc sources -v`: `10.77.0.1` is `*` (selected). Compare `date +%s.%N` on both over ssh within 1 s: |difference| <= 10 ms. `chronyc tracking` offset on the Pi <= 10 ms.
4. Restore internet. Confirm nothing flaps for 5 min and chrony stays selected on a sane source.

## 6. One-hour soak
Run on ORB3 (iperf3 server on the Pi first: `iperf3 -s -B 10.77.0.2`):
```
for i in $(seq 1 12); do
  echo "== $(date -Is)"
  ping -c 30 -i 1 10.77.0.2 | tail -2
  iperf3 -c 10.77.0.2 -t 20 -f k | tail -4          # or: dd if=/dev/zero bs=1M count=8 | ssh vinay@10.77.0.2 'cat >/dev/null'
  ssh vinay@10.77.0.2 chronyc -c tracking
  sleep 240
done | tee /var/lib/ot3-link/soak-$(date +%F).log
```
Also keep `journalctl -u ot3-pan-connect -u ot3-pan-watchdog --since '1 hour ago'`.
Pass: link never down > 30 s, 0 bluetooth restarts, RTT p95 recorded, throughput recorded (kbit/s), |offset| <= 10 ms throughout, `alarm.active` never true in health.json.

## 7. Cleanup checks
`bluetoothctl show` Discoverable no on both; `uninstall-*.sh --dry-run` lists sensible actions.

## Results
| Test | Result | Numbers | Notes |
|---|---|---|---|
| 1 pair | | | |
| 2 link / ssh | | RTT | |
| 3 BT kill | | recovery s | |
| 4 reboot | | link s / chrony s | |
| 5 offline | | offset ms | |
| 6 soak | | RTT p95 / kbit/s / max offset | |
