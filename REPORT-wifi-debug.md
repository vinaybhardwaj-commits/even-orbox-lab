# Knob Wi-Fi at EHRC: root cause and fix (26 Nov 2026)

Debugger: Claude Opus 5.5 (claude-opus-5-5). Knob MAC 44:BD:8D:71:D5:9C, core esp32 3.3.8.

## Root cause
The knob's transmit at the default TX power (about 19.5 dBm) was not heard by the access points. The knob received well (scan RSSI -33 to -43 dBm), but no AP answered its 802.11 auth frame. The driver reported reason 2 (auth expired) on every BSSID it tried.

The core's auto-reconnect made this worse. It called esp_wifi_connect again on each reason-2 event, so we saw 14 events in one 15 s window. A scan that ran during that loop returned 0 networks ("no known network in range (0 seen)").

## Evidence (serial, in order)
1. Old firmware: one join to "rssi -38", then reason=2 x14 in 15 s, then scans with 0 networks seen.
2. With a per-BSSID scan log, "EHRC" shows 10 to 12 BSSIDs. They are dc:62:79:* (WPA2-PSK, auth=3, ch 1/6/11) and 92:90:2d:* / 82:f1:7e:* (WPA2/WPA3, auth=7, ch 6/11, the strongest).
3. Build 2 locked the BSSID and channel, turned off auto-reconnect and tried every BSSID. It still got reason=2 on 5 different BSSIDs, both families included (-34 to -68 dBm). That rules out the PSK (length 14, no stray characters, never reason 15), the choice of AP, PMF/SAE and the reconnect race as the sole cause.
4. Build 3 changed one thing: WiFi.setTxPower(WIFI_POWER_8_5dBm) (txp=34). The knob associated on the first try (92:90:2d:97:1d:26, ch 6, auth=6), got an IP, and showed "wss connected" and "welcome, clock set".

This is a known failure mode of ESP32-S3 boards with a weak antenna match or a weak supply. The Bedside Voice Terminal (BOX-3) has a different RF design, so it does not have this fault. An AP policy was ruled out: the knob joins the same APs once TX power is lowered, so no hotspot test was needed.

## Fix (knob/net.h)
- Set TX power to 8.5 dBm before each join.
- Turn off the core's auto-reconnect (WiFi.setAutoReconnect(false)), so the net.h state machine owns all retries.
- Make one candidate per BSSID instead of per SSID. Lock the BSSID and channel in WiFi.begin, as the bedside terminal does. Try at most 6 per round. BSSIDs that timed out go last (RAM list).
- Shorten the join window from 15 s to 10 s.
- Diagnostics: a scan line for each matching BSSID (bssid, ch, rssi, auth), and a join line with the PSK length and TX power. The disconnect event now includes the bssid and rssi. The PSK value is never printed.
- knob.ino test commands: `q readd <seq> <caseId>` replays a sent seq, and `q undo <seq>` asks for an undo.

## Link and record tests (bench app 43147 on t4, case sim-lap-chole)
- Store: `q addcase sim-lap-chole` sent seq 4 and got "ACK seq=4 ok". GET shows entry 285fe22c, from knob:knob1:4, rev 1.
- Replay: `q readd 4` was sent. The gateway logged ok:false reused:true. GET still shows 1 entry, rev 1.
- Undo: `q undo 4` got "UNDONE seq=4 ok". GET shows entry f3d5b419 with voids 285fe22c, rev 2.
- The knob is left on Home, linked to the gateway (via 10.10.8.248:43150).

## Open items (not fixed here)
- The knob queue still holds seq 1 to 3 for the baked case demo-case-1: two were never sent, and 0000000003.json cannot be read. That case is not known to the bench app, and "menu refused (could not be read)" appears for it. A person must decide whether to clear these entries (`q clear`).
- NTP does not reach the internet from EHRC Wi-Fi. The fallback to the build time works, but "no NTP" is printed many times in about 1 s, because the check uses `>` against the build epoch.
- After the replay, the knob printed no ACK or refusal line for seq 4 within 12 s. Check how the knob reports a refused "reused" entry.
