# REPORT FW2b (Sonnet 5.5, network Builder)

State at 26 Nov 2026 10:10 IST. The knob was unplugged from the Yoga at 09:58 and goes to EHRC, so nothing was flashed and no credential was written. Everything below that needs no device is done and verified; the on-device steps are staged on vinay-orb2.

## Path
knob (Wi-Fi) -> relay on the same Wi-Fi (TCP, TLS passes through) -> knob-gw-bench on t4 (wss, tailnet only) -> BENCH app (knob-bench, 43147). Live 43127 and preview 43128 are not touched.

## Built and running
| What | Where | Port | Notes |
|---|---|---|---|
| knob-gw-bench (systemd user service, enabled) | t4, bound to 100.86.4.104 | 43148 | wss, own CA; config ~/.config/knob-gw-bench/knob-gateway.json (0600); device knob1, token stored as sha256 only; app_base_url http://100.86.4.104:43147 |
| knob-relay (user service, enabled) | orb2, listens on 10.10.8.248 only | 43150 | allow 10.10.8.0/23, max 8, Nice=10, MemoryMax=64M, CPUQuota=10% |
| knob-relay (user service, enabled) | Yoga, 192.168.1.23 only | 43152 | allow 192.168.1.0/24. 43150 is taken on the Yoga by another process (pid 1012936, not ours), so this instance uses 43152 |

Certificates: own CA (EC P-256, 10 years) and a server certificate (825 days) with IP SANs 100.86.4.104, 10.10.8.248, 192.168.1.23, 127.0.0.1. The device pins the CA (`gw_mode_N=own`, `set ca`). Server key and config are mode 600 under ~/.config/knob-gw-bench/ on t4; the CA key is in ~/.config/knob-gw-bench/ca-offline/ (700). The CA certificate (public) is in certs/knob-ca.crt.

Relay code: knob-gateway/relay/knob-relay.py on t4 demo/knob-tree (stdlib asyncio, refuses wildcard listen, logs connect/disconnect/refusal with byte counts only).

## Firmware (knob/net.h)
FW2b network code was already in 156b239 (NVS network list with per-network gateway entry `gw_url_N`/`gw_net_N`, strongest known SSID wins, wss with pinned CA and host check, queue drain, cases and menu fetch fed to nav as host events). This round: header status label replaced ("No Wi-Fi" grey, "Wi-Fi, no link" amber, case label green once linked, ASCII-only, 14 characters, red when entries have no usable time). Build clean: 1,707,895 bytes (10 percent).

## Verified
- Gateway tests 63/63 (npm test on t4).
- E2E device.mjs 136 passed, 0 failed, wss through a relay instance (127.0.0.1:43151 -> test gateway -> private test app on 43145 with its own store). This ran on t4, not the Yoga: device.mjs needs the app repo (jiti, nav.ts, golden.json) and restarts its own gateway. The test gateway needed a message limit above 5 per second; the real firmware keeps a 250 ms gap (4 per second).
- Yoga relay: gw-probe (tools/gw-probe.mjs) with the real token, TLS verified against the pinned CA by IP: welcome, 6 cases. Direct to t4 also works.
- orb2: `ss` shows 10.10.8.248:43150 only; openssl s_client to 10.10.8.248:43150 completes TLS 1.3 and verifies the IP against the CA.
- OPD Mac opd3 (10.10.6.163, wired): `nc -z` to 10.10.8.248:43150 succeeds at TCP level, and the relay logs "refused 10.10.6.163: source not allowed" and closes. The port is therefore visible from the hospital LAN but forwards nothing. If the port must also be invisible, add a firewall rule on orb2 (not done: orb2 is the OT2 recorder).
- room-recorder.service and room-bench.service on orb2: active before and after (active since 20 Nov 16:48 IST, unchanged). No loginctl enable-linger needed (already yes).

## Staged on orb2 (~/knob-flash/), not run
- venv with esptool 5.7.0 and pyserial (made with --without-pip plus get-pip.py because python3-venv is not installed; nothing system-wide). Images in fw/ (built from this commit), ca.crt.
- flash.sh: finds the knob by by-id MAC 44:BD:8D:71:D5:9C only, writes bootloader, partitions, boot_app0 and app (NVS and LittleFS kept). Tested: refuses with exit 3 while no knob is attached.
- knob-serial.py (config from stdin; cmd), provision.sh: EHRC PSK from `sudo -n nmcli` on orb2, Obimacht PSK from the same on asus (connection Obimacht; sudo -n checked: works), token from the Yoga token file over ssh; all into stdin, no echo, no file. Copies in tools/orb2/.

## To do when the knob is on orb2 USB
1. ~/knob-flash/flash.sh  2. ~/knob-flash/provision.sh  3. `knob-serial.py cmd "net status" 10` then serial self-drive (`add` / test commands) and check the bench record through GET http://100.86.4.104:43147/api/anaes-record?caseId=<demo case>; duplicate replay stores nothing; undo voids it. Home test: knob on the Yoga, Obimacht -> 192.168.1.23:43152.

## Open issues
- orb2 and the Yoga use DHCP addresses. The certificate and the knob's gw_url pin 10.10.8.248 and 192.168.1.23; if either changes, the relay will not bind (or the host check fails) until a new certificate and gw_url are made. Ask for a DHCP reservation for orb2.
- Whether mbedTLS on the ESP32 accepts an IP-address SAN is UNVERIFIED on the device (openssl and Node accept it).
- Wi-Fi/NTP: if NTP is blocked at EHRC the knob falls back to build time for certificate dates (note shown on serial), then takes the clock from the gateway welcome.
- Pre-existing: e2e/device.mjs fails at the gateway's default 5 messages per second on a fast replay; not changed.
