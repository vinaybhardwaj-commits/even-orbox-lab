#!/usr/bin/env python3
"""Prints the serial port of the knob (USB serial number = MAC 44:BD:8D:71:D5:9C), nothing else; exit 3 if absent."""
import os, sys
from serial.tools import list_ports
MAC = os.environ.get("KNOB_MAC", "44:BD:8D:71:D5:9C").upper()
m = [p.device for p in list_ports.comports() if (p.serial_number or "").upper() == MAC]
if not m: sys.exit(3)
print(m[0])
