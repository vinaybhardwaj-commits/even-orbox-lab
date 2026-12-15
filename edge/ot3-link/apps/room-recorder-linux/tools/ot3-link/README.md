# ot3-link: Bluetooth PAN + chrony between ORB3 and the Pi

Link-local Bluetooth PAN for (1) time sync and (2) a fallback data path.
Nothing here is installed by the builder; OrbOrch installs on the hosts.

| | ORB3 (`orbox3`, x86_64) | Pi (`pi`, aarch64) |
|---|---|---|
| Role | NAP (server) | PANU (client) |
| Interface | bridge `pan0` = 10.77.0.1/30 | `bnep0` = 10.77.0.2/30 |
| Tailnet | 100.125.97.127 | 100.99.87.10 |
| Units | `ot3-nap.service`, `ot3-health.timer` | `ot3-pan-connect.service`, `ot3-pan-watchdog.timer`, `ot3-health.timer` |

## Design choice (and why)
- **bluez over D-Bus** (`common/ot3_pan_dbus.py`, python3-dbus), not NetworkManager NAP or hand-rolled
  `bnep` calls. fix3: `bt-network -c` segfaults on the Pi (bluez-tools
  2.0~20170911), so both ends are now a foreground `ot3_pan_dbus.py`:
  `Network1.Connect("nap")` (PANU) and `NetworkServer1.Register("nap","pan0")`
  (NAP). bluez-tools is no longer installed.
  NetworkManager is told to leave `pan0`/`bnep*` alone
  (`/etc/NetworkManager/conf.d/90-ot3-pan0.conf`).
- **Static addressing, no DHCP, no routing.** The only addresses are
  10.77.0.1/30 and 10.77.0.2/30. No installer or script touches `ip_forward`,
  sysctl, nftables, iptables or routes; `tests/run-checks.sh` greps for that.
  The /30 on-link route is the only route, so nothing is forwarded or NATed.
- Discoverable and pairable are **off** except inside a `pair.sh` window.
- Install does NOT start `ot3-pan-connect`/watchdog (enabled only). They start
  from `pair.sh` once a bond exists; `ExecCondition` skips connect while unpaired.

## Files
- `install-orb3.sh`, `install-pi.sh`, `uninstall-*.sh` (all idempotent;
  `--dry-run` prints actions; refuse on the wrong hostname/arch; apt package
  list is at the top of each installer; `--dry-run` host-check overrides
  `OT3_HOSTNAME_OVERRIDE`/`OT3_ARCH_OVERRIDE` work only with `--dry-run`).
- `pair.sh` pairing helper. `common/ot3_health.py` health writer.
- `orb3/`, `pi/`, `common/` units, scripts, chrony drop-ins.
- `tests/run-checks.sh` local verification; `TEST-PLAN.md` for the OT day.

## Install
```
# ORB3 (as root)            # Pi (as root)
./install-orb3.sh --dry-run  ./install-pi.sh --dry-run NAP_MAC=<ORB3 bt MAC>
./install-orb3.sh            ./install-pi.sh NAP_MAC=<ORB3 bt MAC>
```
Find the ORB3 MAC with `bluetoothctl show | head -1` on ORB3, the Pi's with the
same on the Pi. If `NAP_MAC` is not given the Pi units are enabled but not started.
After pairing, put the Pi MAC in `/etc/ot3-link/health.env` on ORB3 (`OT3_PEER_MAC=`).

## Pairing (run on each host, tomorrow, within ~10 m)
```
# ORB3 (accepts):     sudo /usr/local/lib/ot3-link/pair.sh <PI_MAC>
# Pi   (initiates):   sudo /usr/local/lib/ot3-link/pair.sh <ORB3_MAC> --initiate
```
Start ORB3 first. 120 s window by default (`--window N`); NoInputNoOutput agent,
no PIN; trust is persisted by bluetoothd; discoverable/pairable are turned off on
exit (also on error). Rerun is safe (already paired+trusted = no-op; `--force`
removes the bond and pairs again).

## Time (chrony)
- ORB3 `/etc/chrony/conf.d/ot3-link.conf`: `allow 10.77.0.2`,
  `allow 100.99.87.10/32`, `local stratum 10 orphan`. Existing pools unchanged;
  other clients stay refused (chrony default). If ORB3 has a host firewall,
  UDP/123 from those two addresses must be allowed.
- Pi `/etc/chrony/sources.d/ot3-link.sources`: `server 10.77.0.1 iburst prefer
  minpoll 4 maxpoll 6`, `server 100.125.97.127 iburst`; and conf.d
  `makestep 1 -1` (no RTC: step at any time when off by more than 1 s).
- Installers require `confdir`/`sourcedir` in `chrony.conf` (Ubuntu 24.04
  default), validate the merged config with `chronyd -p` before restarting and
  refuse to restart on a bad config. An absent peer only makes chrony retry.
- Caveat: ORB3 serves at stratum 10 only when its own upstreams are lost
  (orphan); normally it follows pools and the Pi follows ORB3 plus the pools.

## Watchdog (Pi), every 30 s
Ping 10.77.0.1. 3 consecutive misses restart `ot3-pan-connect`; 3 consecutive
restarts that did not restore the link restart `bluetooth.service`; any good
ping clears the counters. Skipped if the connect unit was stopped on purpose.
Power saving: `ot3-pan-connect.sh` sets `hciconfig hci0 lp none` and WiFi
`power_save off` (shared chip) when the tools exist (best effort);
ORB3 installs `options btusb enable_autosuspend=n` (takes effect on next module
load/boot) plus a udev rule `power/control=on` for 8087:0026 and 8087:0a2a (applied at once).

## Health
`/var/lib/ot3-link/health.json` every 60 s on both hosts (atomic write):
`link_up`, `ping_rtt_ms`, `reconnect_count`, `link_down_since_epoch`,
`chrony{stratum,offset_ms,ref_name,selected_source,leap_status}`,
`bt_adapter{powered,discoverable,pairable}`, `bt_peer{paired,trusted,connected}`,
`alarm{active,reasons}`. Alarm reasons: `link_down_gt_10min`, `offset_gt_50ms`,
`chrony_unavailable`. The Pi connect unit also keeps `connect-state.json`.
State changes go to the journal (`journalctl -u ot3-pan-connect -u ot3-pan-watchdog`).

## Data fallback (reserved path, puller is a separate lane)
When the tailnet is down ORB3 can reach the Pi at **10.77.0.2** (ssh/rsync) and
the Pi can reach ORB3 at 10.77.0.1. The puller should try the tailnet address
first, then `10.77.0.2`, e.g. `rsync -a --partial -e ssh vinay@10.77.0.2:<spool>/ <dest>/`.
Expect roughly 0.5 to 1.5 Mbit/s real throughput on BT classic PAN, so only
small, prioritised data (manifests, health, a few chunks) is realistic.
`TEST-PLAN.md` verifies ssh over the PAN.

## Verify locally (t4, touches nothing)
`tests/run-checks.sh`: shellcheck, `systemd-analyze verify` on copies with
stub binaries, pytest (synthetic fixtures), watchdog logic with stubbed
ping/systemctl, installer dry-runs, wrong-host refusal, no-routing grep.

## Not verified (needs the real hardware)
`ot3_pan_dbus.py` PAN behaviour on both hosts, pairing, `hciconfig lp none` effect,
the btusb option, real throughput. See `TEST-PLAN.md`.

## Stand-in host (UbuntuYoga, or Asus-Ubuntu) for the ORB3 role
Home test: the stand-in is the Yoga (hostname `UbuntuYoga`, x86_64, GNOME, Intel AX201 8087:0026,
BT MAC 14:85:7F:D7:24:8F). `sudo ./install-orb3.sh --dry-run --stand-in=UbuntuYoga`, then without `--dry-run`.
(`Asus-Ubuntu` stays on the list for the earlier stand-in.)
The flag must name the actual hostname, which must be on the constant list
`OT3_STAND_IN_ALLOWED` in the ORB3 installers (`UbuntuYoga` and `Asus-Ubuntu`, x86_64); it is
never read from the environment and is refused on `orbox3` or any unlisted host.
A real run logs `STAND-IN:` to the journal, writes `/etc/ot3-link/STAND-IN` and
sets `stand_in` in `health.json`. `bluez-tools` is not installed (PAN goes over D-Bus,
see fix3). The Pi's tailnet chrony fallback (100.125.97.127) is ORB3, not
the stand-in, so only the PAN path is tested there. udev matches both 8087:0026
and 8087:0a2a (so the Yoga is covered). The NetworkManager drop-in only marks
`pan0`/`bnep*` unmanaged, so it applies to the Yoga's GNOME NetworkManager unchanged.

## Resilience notes (fix1)
- `ot3-nap.service` / `ot3-pan-connect.service` use `BindsTo=bluetooth.service` and
  are `WantedBy=bluetooth.service`, so a bluetoothd restart restarts them (the old
  bt-network registered once and never noticed bluetoothd going away; `ot3_pan_dbus.py` exits when it is gone).
- Every `bluetoothctl` call is wrapped in `timeout 10`. `pair.sh` also sets
  `pairable-timeout`.
- Pi: `RestartSteps=5`/`RestartMaxDelaySec=120` back off when ORB3 is absent; the
  watchdog restarts the connect unit only while it is `active`, and restarts
  bluetooth at most once per 30 min.
- Pi chrony: the installer comments out noble's `makestep 1 3` in `chrony.conf`
  (it follows `confdir` and would override `makestep 1 -1`) and asserts the
  effective value; uninstall restores it.

## Radio power / rfkill (fix6)
- A soft-blocked or powered-off adapter makes bluez refuse `Powered=on`. `pair.sh`
  and both installers now run `rfkill unblock bluetooth`, `bluetoothctl power on`,
  then require `Powered: yes` (about 10 s, `OT3_POWER_WAIT_S`). A hard block (or no
  controller) fails at once with the `rfkill list` output: a hard block needs the
  hardware switch or BIOS. `pair.sh` fails before opening any window.
- Runtime (`ot3-pan-connect.sh`, `ot3-nap-prep.sh up`) unblock before power on; if
  the adapter is still off the Pi unit records `state=adapter-off` and exits 1.
- Installers also set `[Policy] AutoEnable=true` in `/etc/bluetooth/main.conf`
  (backup `main.conf.ot3-bak` kept once; only that key is touched; idempotent).

## Optional: Pi WiFi 5 GHz first (`install-pi.sh --wifi-5ghz-first`, off by default)
For when wlan0 becomes the Pi's internet. The step edits the EXISTING on-host
`/etc/wpa_supplicant/wlan0-custom.conf` (credentials stay there; none are in this
repo). It selects the one `network={}` block whose `ssid=` contains
`$OT3_WIFI_SSID_MATCH` (default `EHRC`, case-insensitive; it exits 1 unless exactly
one block matches). That block is left unchanged as the 2.4 GHz fallback; a copy with
`freq_list=5180 5200 5220 5240` and `priority=<highest in file>+1` is inserted right
before it. Other blocks are untouched. It keeps a `.ot3-bak-*` backup, is idempotent
(on `freq_list=`), never prints the SSID or file, and runs
`wpa_cli -i wlan0 reconfigure`. Uninstall does not revert it.
