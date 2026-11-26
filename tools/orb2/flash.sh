#!/bin/bash
# Flashes the knob (images in fw/) found by its by-id path (Espressif MAC 44:BD:8D:71:D5:9C). Never touches another serial device.
# Writes bootloader, partition table, boot_app0 and the app only: NVS (config) and LittleFS (queue, menu) are kept.
# ModemManager or a port reset can make the port busy or drop it mid-write: the flash is retried up to 3 times, 2 s apart, and the port is looked up again each time.
set -u
cd "$(dirname "$0")"
MAC=${KNOB_MAC:-44:BD:8D:71:D5:9C}
find_port() { local l; l=$(ls /dev/serial/by-id/*Espressif*"$MAC"* 2>/dev/null | head -1 || true); [ -n "$l" ] && readlink -f "$l"; }
PORT=$(find_port) || true
[ -n "$PORT" ] || { echo "knob ($MAC) not found in /dev/serial/by-id: plug it into the USB port of this machine"; exit 3; }
for attempt in 1 2 3; do
  PORT=$(find_port) || true
  if [ -z "$PORT" ]; then echo "attempt $attempt: knob not on the bus (port reset?), waiting 2 s"; sleep 2; continue; fi
  if fuser "$PORT" >/dev/null 2>&1; then echo "attempt $attempt: $PORT is busy (held by: $(fuser "$PORT" 2>/dev/null | tr -s ' ')), waiting 2 s"; sleep 2; continue; fi
  echo "attempt $attempt: knob port $PORT"
  venv/bin/esptool --chip esp32s3 -p "$PORT" -b 460800 --before default-reset --after hard-reset write-flash \
    --flash-mode dio --flash-freq 80m --flash-size 16MB \
    0x0 fw/knob.ino.bootloader.bin 0x8000 fw/knob.ino.partitions.bin 0xe000 fw/boot_app0.bin 0x10000 fw/knob.ino.bin && { echo "flash ok"; exit 0; }
  echo "attempt $attempt failed (exit $?), waiting 2 s"; sleep 2
done
echo "flash failed after 3 attempts"; exit 1
