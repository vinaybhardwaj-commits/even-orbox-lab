#!/bin/bash
# macOS flash: finds the knob by its USB serial number (MAC 44:BD:8D:71:D5:9C), never by port name. Aborts unless esptool read-mac reports the same MAC.
# Writes bootloader, partitions, boot_app0 and app only: NVS and LittleFS are kept. Up to 3 attempts, 2 s apart.
set -u
cd "$(dirname "$0")"
MAC=${KNOB_MAC:-44:BD:8D:71:D5:9C}
PORT=$(venv/bin/python knob-port.py) || { echo "knob ($MAC) not found on any USB serial port"; exit 3; }
echo "knob port: $PORT"
got=$(venv/bin/esptool.py --chip esp32s3 -p "$PORT" read_mac 2>&1 | grep -i -m1 "^MAC:" | awk '{print toupper($2)}')
[ "$got" = "$(echo "$MAC" | tr a-z A-Z)" ] || { echo "MAC check failed (got '$got', want $MAC): aborting, nothing written"; exit 4; }
echo "MAC confirmed: $got"
for attempt in 1 2 3; do
  PORT=$(venv/bin/python knob-port.py) || { echo "attempt $attempt: knob not on the bus, waiting 2 s"; sleep 2; continue; }
  echo "attempt $attempt: $PORT"
  venv/bin/esptool.py --chip esp32s3 -p "$PORT" -b 460800 --before default_reset --after hard_reset write_flash \
    --flash_mode dio --flash_freq 80m --flash_size 16MB \
    0x0 fw/knob.ino.bootloader.bin 0x8000 fw/knob.ino.partitions.bin 0xe000 fw/boot_app0.bin 0x10000 fw/knob.ino.bin && { echo "flash ok"; exit 0; }
  echo "attempt $attempt failed, waiting 2 s"; sleep 2
done
echo "flash failed after 3 attempts"; exit 1
