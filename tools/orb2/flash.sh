#!/bin/bash
# Flashes the knob (images in fw/) found by its by-id path (Espressif MAC 44:BD:8D:71:D5:9C). Never touches another serial device.
# Writes bootloader, partition table, boot_app0 and the app only: NVS (config) and LittleFS (queue, menu) are kept.
set -eu
cd "$(dirname "$0")"
MAC=${KNOB_MAC:-44:BD:8D:71:D5:9C}
LINK=$(ls /dev/serial/by-id/*Espressif*"$MAC"* 2>/dev/null | head -1 || true)
[ -n "$LINK" ] || { echo "knob ($MAC) not found in /dev/serial/by-id: plug it into the USB port of this machine"; exit 3; }
PORT=$(readlink -f "$LINK"); echo "knob port: $PORT ($LINK)"
exec venv/bin/esptool --chip esp32s3 -p "$PORT" -b 460800 --before default-reset --after hard-reset write-flash \
  --flash-mode dio --flash-freq 80m --flash-size 16MB \
  0x0 fw/knob.ino.bootloader.bin 0x8000 fw/knob.ino.partitions.bin 0xe000 fw/boot_app0.bin 0x10000 fw/knob.ino.bin
