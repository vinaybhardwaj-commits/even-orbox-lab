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

## Fix order N2 (26 Nov, after the Opus review net-a, GO)
- Relay (knob-relay.py, commit 27b8c15 on t4 demo/knob-tree): max 2 connections per source IP, total cap 8, a connection with no byte within 5 s of accept is closed, 120 s idle after the first bytes (both directions). Refused connections log one summary line per minute (count, top 3 sources); nothing per refused connection. If the listen address is missing it backs off 5 s, 30 s, 300 s and logs once per change; it no longer exits. Tests (relay/test_knob_relay.py, 6): per-source cap; the reviewer's 8 idle sockets (4 sources x 2) block a ninth source until the 5 s deadline closes them, then the knob gets in (within 7 s); idle after first bytes not cut early; no per-connection refusal log; bind backoff without traceback. Deployed to orb2 and the Yoga, both restarted (only knob-relay).
- Certificates reissued with the same IP SANs. CA: CA:TRUE critical (pathlen 0), keyUsage keyCertSign,cRLSign critical, SKI. Server: keyUsage digitalSignature,keyEncipherment critical, extendedKeyUsage serverAuth, SKI, AKI. Only knob-gw-bench restarted. The CA key now lives only on the Yoga, ~/.config/knob-gateway/ca/ (dir 700, key 600; the first CA's key is in ca/old/). It was removed from t4 after a matching hash was confirmed; t4 holds only server.crt, server.key and the CA certificate. The old server certificate directory is in ~/.config/knob-gw-bench/_to_delete/. The first CA is no longer trusted by the gateway; the knob has not been provisioned yet, so nothing on the device needs revoking.
- certs/knob-ca.crt updated; firmware rebuilt (same image, sha 40d1615a...), fw/ and ca.crt restaged on orb2 ~/knob-flash.
- Probe (tools/orb2/probe-ws.py, stdlib, token on stdin, never printed) through orb2's relay at 10.10.8.248:43150: Python 3.14.4 with X509_STRICT on accepted the chain, TLS 1.3, upgrade 101, welcome, 6 cases. The Node probe through the Yoga relay also passes.
- flash.sh: up to 3 attempts, 2 s apart, port looked up again each time, busy check with fuser; knob-serial.py retries the port open 3 times. No udev rule added (ModemManager untouched).
- Rerun: gateway tests 63/63; relay tests 6/6; E2E device.mjs through a relay instance 136 passed, 0 failed.
- Not done from the review: lifetime cap for connections under 2 KB after 15 s, gateway handshakeTimeout, DHCP reservation (a request for EHRC IT and the home router).

## On-device attempt on the Air (26 Nov, ~11:30 IST) - BLOCKED at Wi-Fi join
- Knob plugged into the MacBook Air (10.10.8.237, /dev/cu.usbmodem1101, found by USB serial = 44:BD:8D:71:D5:9C; esptool read-mac confirmed before writing). Air: venv with esptool 4.14 + pyserial in ~/knob-flash (user dir only), flash.sh/knob-port.py/knob-serial.py adapted (port by serial number, MAC check, 3 retries). Flash ok (NVS and LittleFS kept). provision-air.sh streamed the three secrets over ssh into stdin; 12 keys + CA set.
- Result: the knob sees the 2.4 GHz EHRC (WPA2 Personal, channel 1; the 5 GHz EHRC is invisible to an ESP32-S3) but never associates. New serial lines (wifi-ev, in net.h): first reason=4 (ASSOC_EXPIRE), then reason=2 (AUTH_EXPIRE) repeated; no "associated" event, so the failure is before the 4-way handshake and before DHCP, the TLS and relay steps were never reached. A wrong PSK normally gives reason 15 (handshake timeout), not 2/4.
- Likely causes, in order: the AP ignores this client (MAC allow-list or client policy on the 2.4 GHz SSID: STA MAC 44:BD:8D:71:D5:9C), band/IoT policy on EHRC, weak PSK mismatch (unlikely). Not tried: another 2.4 GHz network for comparison (Obimacht is at home).

## N3 (26 Nov, Sonnet 5.5)
- Link drops (about every 30 s) root cause: the "no NTP" fallback re-ran on every loop pass (settimeofday back to the build time each time, so the time never passed the check), printing about 150 lines/s. The serial writes stalled the loop, the WebSocket pong was missed, and the heartbeat closed the link. Fix: apply the fallback once (static flag). Result: one connection held 12:08:38 to 12:13:13 (4 min 35 s, ended only by a serial open), and "no NTP" prints once per boot. The relay's 5 s first-byte rule is unchanged.
- Status line: the top text label is gone. One 20 px Tabler icon (ui_icons20: wifi EB52 white when welcomed, wifi-off ECFA red otherwise) on Home only, centred at y 235, inside the safe circle. The Home sub text moved to c+82 to clear it. Other screens show no status icon.
- Queue: q list saved to Air ~/knob-flash/queue-backup-26nov/q-list.txt (seq 1, 2 readable, seq 3 unreadable), then q clear (3 removed).
- Panel offset: the sketch config (memory 360x360, offset 0,0, rotation 0) is identical to the Elecrow factory source (RotaryScreen_1_46.h). The ST77961 init sets CASET/RASET 0..0x167 (360x360). No code difference found; the crescent cannot be verified without a camera. Added serial command `circle` (1 px circle r=178, crosshair, border, 12 s) for a visual check.
- Self-drive: q addcase sim-lap-chole stored (knob:knob1:5) and q undo 5 voided it, confirmed by GET on the bench app.

## N4 (26 Nov, Sonnet 5.5): app nav A10 + A10b ported (t4 demo/knob-tree 66c2018). BUILT, NOT FLASHED.
- nav.h: Switch case, Mode CASE and LOADING, the `cases` input, switch_case, State.cases and reqCounter are gone. New: Input NO_CASE (State.noCase), Mode NOTICE ("Case changed" / "No active case", 3 s, any input leaves it), Done.status 3 = closed. A menu for another caseId drops an open Confirm or Offset to the notice, then Home on the same section. The Case section is [read-only active-case row, Last 5]. Nothing stores while noCase. case_closed ack: kept, "Not sent: case closed" in Last, not cancellable. Fixed along the way: an ack ok left the Result titled "Queued" (it now says "Saved", ring green).
- net.h: no `cases` frame, no switch. The gateway pushes `menu` or `no_case`; the knob asks with {"type":"menu"} (no caseId) after every ack and every 30 s. A menu with demo:true or a demo: id from the gateway is refused. Entries whose caseId starts with demo: are never sent. On welcome with only the baked demo menu the knob goes to no_case until the gateway pushes its case. An undo refused as case_closed reads "Not undone: case closed".
- UI: the case-name header is never drawn on any screen; only the Case section shows the name. Home in no_case shows "No active case" (amber) under the section name.
- Baked fixture rebuilt with buildMenu(..., {demo:true}): caseId demo:demo-case-1. ref/ re-copied at 66c2018; golden_data.h regenerated (golden v4).
- Host checks: tools/host/run.sh builds nav.h + golden.h with g++ and runs them: knob 11/11, touch 13/13, extra rules 29/29 (7 new A10 rules), swipe fuzz 500 sequences 0 violations. Firmware compiles: 1718192 bytes app (10 % of 16 MB), globals 54008 bytes.
- Images staged on the Air in ~/knob-flash/fw-n4/ (app md5 17bc1acf218f196d1ea5f3afcda552ac). Not flashed: the bench app and gateway are not switched to A10 yet. With the old gateway the knob would stay on "No active case" (it never pushes a menu and answers a caseId-less menu request with an error).

## N4b (26 Nov, Sonnet 5.5): fixes from VERDICT-fw-n4.md. BUILT, NOT FLASHED.
- B1: effStore took `const Pending &p` that aliased s.mode.pending; it copies it first (`const Pending p = pin;`). Before this, every Offset store sent an empty body and line (also in 12cbe7e). Regression rules in golden.h (press, turn x2, press, hold, turn, press and the Save and touch variants must equal the Confirm store), and tools/host/offset-check.sh: 120 Offset-store scenarios compared with ref/nav.ts (node 24), 0 mismatches. With the bug put back, offset-check fails and 2 golden rules fail.
- fmtNum prints %.7g (0.2, not 0.200000002980232).
- nav::demoStore(e): feed() writes nothing to the queue for a demo: store. A rule checks it.
- tools/host/run.sh: knob 11/11, touch 13/13, extra rules 32/32, swipe fuzz 500 sequences 0 violations. App 1721651 bytes, globals 54008. Images in Air ~/knob-flash/fw-n4b/.

## N4b addendum: frozen UI fix
- NTP wait and build-time fallback removed. SNTP runs in the background only; TLS checks no dates, the gateway welcome sets the clock.
- All WebSocket work (TCP connect, TLS handshake, loop, send, disconnect) now runs in a FreeRTOS task "ws" (core 0, 16 KB). Main loop only drains an event queue (wsPump) and pushes frames to a tx queue. Nothing in the main loop blocks on the network.
- DNS not used (gateway host is an IP); WiFi.begin/scan are async.
- loop gap tracker: serial prints "loop gap N ms" when over 200 ms (rate-limited 1 s); `net status` prints "loop: max gap N ms". Device number needs a flash (not done).
- Host checks unchanged: golden 11/11, touch 13/13, extras 32/32, fuzz clean, Offset differential 120/120.

## N4c (verdict fix-soon 1-3)
- rx events: ring of 16 (knob/wsq.h, mutex). Connect and disconnect are never dropped while a data event can go; the oldest data event is dropped first.
- No welcome 5 s after connect: hello is resent; after 3 hellos the ws task reconnects. The Wi-Fi icon is white only after welcome (linked() = welcomed).
- txq is flushed on every connect and every disconnect inside the ws task (also the library's own reconnect), so no frame precedes hello.
- Connect parameters go to the ws task by message (ctlq: start/stop/reconnect, host/port/path copied, CA malloc'd); no shared flags remain.
- Host tests: tools/host/wsq-test.cpp (12 checks), run from run.sh. Golden, extras, fuzz, Offset differential unchanged and passing.
