# OT3 monitor HL7 listener (orbox3 / pi)

The Mindray uMEC 120 in OT3 pushes HL7 over a direct ethernet cable to **either** orbox3 **or** the Pi (V moves the cable). Both boxes listen on `192.168.50.1:2575`;
the monitor is `192.168.50.2`. The listener is read-only: it logs every message raw with our receipt epoch and returns the protocol ACK only.

Files: `hl7_listen.py` (listener), `ot-vitals-hl7.service` (systemd, DynamicUser, `After=`/`Wants=time-sync.target`, state in `/var/lib/private/ot-vitals-hl7/<IST date>/raw-<HH>.log`),
`05-ot3-monitor.network` (Pi, systemd-networkd, eth0), `orbox3-nmcli.sh` (orbox3, NetworkManager connection `ot3-monitor` on enp2s0, never-default, autoconnect),
`deploy.sh <orbox3|pi> [--check]` (run from t4).

Behaviour kept from the interim listener: hourly files, receipt epoch, TCP keepalive (60/15/4), no idle timeout (the alarm channel is silent between alarms), protocol ACK only.
Changed (fix1): every CONNECT/MSG/PARTIAL/ERR/CLOSE line carries `conn=<start-epoch>-<pid>-<n>` (unique across restarts and processes); a frame still buffered at disconnect or SIGTERM is written as `PARTIAL <bytes>` with its bytes (SIGTERM also writes `STOP`);
the output file is chosen from the same timestamp that is written in the record (no record stamped 23:59:59.9 in the next day's file); the listener never waits for the clock: it binds and accepts at once, a background thread polls `timedatectl show -p NTPSynchronized`, and every record carries `clock_unsynced` until the first poll says yes and while the year is < 2026 (also `clock_badyear`). No subprocess runs on the write path. One SIGTERM always exits. The parser still reads the old formats.

## deploy.sh
Each file is copied to a temp name on the host, sha256-verified there and only then moved into place (a cut stream leaves the old file and aborts before any restart). The network config is touched only when the installed file /
nmcli profile differs; an already-correct active `ot3-monitor` is never re-upped (a differing active profile is modified but NOT re-applied: run `nmcli device reapply enp2s0` in a quiet window). The service is restarted only when the listener or the unit changed
(a restart costs ~20 s of feed: deploy outside cases). It prints `no change` when nothing changed; `--check` changes nothing and says what would be installed.

## Monitor-side settings (uMEC 120)
- LAN1: static `192.168.50.2/24`, gateway `192.168.50.1`.
- HL7 Data + Waveforms, and Alarms: server `192.168.50.1`, port `2575`.
- Send Data, Send Waveforms, Send Alarms: on. Data interval 10 s. Protocol version 1.2 (1.0 also parses).
- "Broadcast Patient Demographics" is on: once staff admit a patient, PID carries identity. Anything derived from PID is written to `*.admin.*` files only.

## Install / check
`./deploy.sh pi --check`, then `./deploy.sh pi` and `./deploy.sh orbox3`. Raw logs are root-only: `ssh -n <host> 'sudo -n cat /var/lib/private/ot-vitals-hl7/<day>/raw-<HH>.log'`.
Volume is about 1.5 MB/min with waveforms (~2.1 GB/day); the Pi keeps 3 days, orbox3 14 (see `vitals_pull.py --trim`).
