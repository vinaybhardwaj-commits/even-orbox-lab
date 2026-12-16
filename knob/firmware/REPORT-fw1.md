# Knob firmware fw1 (hardware bring-up) report, 25 Nov 2026

Built by: Sonnet 5.5 (claude-sonnet-5-5). Board: Elecrow CrowPanel rotary, ESP32-S3 rev v0.2, 8 MB PSRAM, 16 MB flash, MAC 44:bd:8d:71:d5:9c.

## Versions (pinned in knob/sketch.yaml, built with `tools/build.sh`)
- arduino-cli 1.6.0; esp32 core 3.3.8 (was 4.0.0 on the Yoga; `core install` replaced it); LVGL 9.1.0; LovyanGFX 1.3.0; Adafruit NeoPixel 1.15.5; ArduinoJson 7.4.3.
- FQBN esp32:esp32:esp32s3 CDCOnBoot=cdc, USBMode=hwcdc, PSRAM=opi, FlashSize=16M, custom partitions (nvs, otadata, app0 3 MB, app1 3 MB, LittleFS "spiffs" 9.9 MB, coredump).
- LVGL config: Elecrow's lv_conf.h copied to knob/lv_conf.h, found through -DLV_CONF_INCLUDE_SIMPLE -I knob (nothing written to ~/Arduino/libraries).
- Binary: 1.29 MB (7% of flash), 50 KB static RAM.

## Panel evidence (which panel is fitted)
Result: NOT SETTLED by electronics. Default is 1.28" (box label DHE38128D, per the spec). Switch with serial `panel 146`.
- Touch I2C 0x15 on SDA6/SCL7 answers; chip ID reg 0xA7 = 0xB6 = CST816D. This fits the 1.28" (its datasheet lists CST816D). It does NOT separate the two: the Elecrow 1.46" datasheet (P146B001, 360x360, "Drive IC JD9855") also lists CST816D.
- Display ID reads (RDDID 04h, DAh/DBh/DCh) return the same values under the GC9A01 init and the ST77961 init (0x5598, 0x31, 0xAA, 0x00), so the ID registers read the same either way. Reads are 1 bit shifted (RDPIXFMT 0Ch = 0x0A, true 0x05). Not decodable to a part number. Pixel read-back returns 0 for all points under both inits, so no GRAM-size test was possible.
- The factory image string "ESP32S3_1.46_BLE_Server" is a generic Elecrow demo name. The backup's partition table equals Elecrow's elecrow_s3.csv for both boards. Neither Elecrow factory image contains the string. Not evidence.
- The old leds_off.ino comment says "DHR55146D" (1.46"). The spec says the box says DHE38128D (1.28"). These conflict. V should read the board or box label.
- Pin and power differences: 1.28 reference powers GPIO1 and GPIO2 only. 1.46 also drives GPIO17 HIGH (ring power) and has 8 ring LEDs (1.28 has 5). Firmware sets GPIO17 only when panel=146.

### What V should look at (the only reliable check)
Probe/boot screen draws a coloured pattern. After flashing the knob firmware the screen shows the menu list. With panel=128:
1. Screen shows a sharp, correctly coloured menu (blue highlighted row, dark rows, case title at top) = 1.28" is right.
2. Screen is blank, white, shifted, or has noisy stripes = wrong init: send `panel 146` over serial (or ask me) and reboot.
3. Size check: 1.28" active diameter about 32 mm; 1.46" about 37 mm; 1.46" is visibly finer pixel density.
4. Colours: if red and blue are swapped or the picture looks like a negative, the invert/RGB flag for that init is wrong.

## Files (~/crowpanel/knob-fw, git, local commit only)
- knob/knob.ino: hardware, LVGL UI, input task, touch, LED, serial commands. knob/menu.h (JSON to node tree), knob/nav_tmp.h (TEMPORARY nav, replaced next stage), knob/queue.h, knob/fixture.h (+ fixture.json, hand-made, no patient data), knob/lv_conf.h, knob/partitions.csv, knob/sketch.yaml.
- probe/: panel/touch probe sketch used for the evidence above.
- tools/: build.sh, flash.sh, logger_guard.sh (STOP/CONT around any serial or flash use, checks the command line), ser.py (serial session, does not toggle DTR/RTS; note the chip still resets when the port opens).

## What works (proved on the board)
- Compiles with pinned versions; flashes at 460800 baud (921600 failed: "chip stopped responding").
- Boot: 8 home nodes parsed from the fixture, UI built, backlight on 46 (PWM), power light 40 held HIGH (off), ring cleared.
- Encoder path (pin-driven by the ESP itself with open-drain on A/B/SW, no human): 1 step CW +1, CCW -1, 3 CW +3, 3 CCW -3, 5 ms switch glitch ignored (debounce 20 ms), 150 ms press = press, 1150 ms = hold only, 900 ms = press not hold (hold threshold 1000 ms). 8 of 8 PASS. This proves ISR, quadrature decode, debounce and hold logic, not the mechanical knob.
- Nav via serial `sim`: Home wraps; press on adjust opens Confirm at server index (Fentanyl 50 mcg), turn moves 50 to 75, clamps; press stores; the stored body has dose 75 and the right fields; Result shows the line, ring flag amber; hold on Result undoes (file removed); Events list with Back; hold on an entry opens Offset (Now, 2, 5, 10 min ago), press stores with off=5; tap on a visible item = select and press; Last and Case show a stub; Result returns Home after 10 s (checked).
- Queue: LittleFS /q, one JSON file per entry; NVS counter committed before the write. Across resets: entries 2,3,4 survived; next store got seq 5; later seq 6, 7. Counter only grows (clear does not reset it). Undo of an unsent entry removes the file.
- Config in NVS: ssid, pass, gw, ca (multi-line, end with "."), name (validated 1-16 chars [a-z0-9-]), token. Output says only "<key> set". After a reboot `cfg` still showed all six set. A grep of the whole session output for the dummy secrets found 0 hits. Dummy values were then unset, the queue cleared.
- Self-test (`selftest`, `selftest enc`): panel kind and source, touch ID, encoder counts, pin levels, queue length/seq/boot, heap (free ~187 KB internal, 8.38 MB PSRAM free), LittleFS use, power-light level.
- Logger: bvt_logger.py (PID 3140884) was STOPped around each flash and serial session and CONTinued each time; final state `Ss` (running).
- Factory backup untouched (16777216 bytes, mtime 21:01).

## Needs V's eyes or hands
1. Screen: menu readable, correct colours, not mirrored; panel kind (see above).
2. Ring: send `led green`, `led amber`, `led red` or make a store; each should flash about 400 ms, dim, then go dark. Ring LED count is unknown (32 is the upper bound); the 1.28 should show 5 lit LEDs.
3. Turn the knob one click: the menu should move one row. If one click moves 2 or 0 rows, the detent count per click is not 4 transitions.
4. Direction: clockwise should move down the list (UNVERIFIED which way the mechanical knob reports).
5. Press = select/store; hold 1 s on an entry = time offset menu.
6. Touch: tap a visible row = select and press. Touch coordinates map straight to the screen (UNVERIFIED on glass; gloves cannot use touch anyway).
7. Power light must stay off.

## UNVERIFIED
- Panel kind (see evidence). Display visual output (I cannot see it). Ring colour and count. Mechanical encoder and switch. Touch taps on glass. Wi-Fi association (no credentials; the code path ran with a dummy SSID and reported "not connected"). Gateway URL, CA and token are stored but unused until the gateway stage.
- The adjust `line_template` placeholder "{v}" is my assumption (spec section 1 does not define it); the fixture and parser use it, with a fallback "<label> <value> <unit_label>".
- Clock: no welcome yet, so every entry is stored with clock=false and up_ms; the "time unknown, red" rule is not enforced in this stage (results are amber "queued, clock not set").
- Opening the serial port resets the chip (USB-Serial/JTAG), also with DTR/RTS off. Each of my sessions began with a reboot, so "survives a reset" was proven many times, but not with a power cut during a write.
- Core 3.3.8 replaced 4.0.0 on the Yoga (arduino-cli global). The old leds_off build is unaffected, but anything else on the Yoga using the 4.0.0 core would need it reinstalled.

## Next stage
Port nav.ts rule for rule (nav_tmp.h is a stand-in), real Last/Case screens, gateway link with welcome clock and ack-driven removal.
