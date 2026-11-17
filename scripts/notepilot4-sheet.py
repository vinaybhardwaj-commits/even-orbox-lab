#!/usr/bin/env python3
# Contact sheet of the 12 frames of a window, 4x3, labelled with the second inside the minute only (no other text).
# usage: notepilot4-sheet.py <windows.json> <idx> <out.jpg> [frame_width=320]
import json, sys
from PIL import Image, ImageDraw
w = [x for x in json.load(open(sys.argv[1]))["windows"] if x["idx"] == int(sys.argv[2])][0]
W = int(sys.argv[4]) if len(sys.argv) > 4 else 320
H = W * 9 // 16
sheet = Image.new("RGB", (W * 4, H * 3))
for i, p in enumerate(w["frames"][:12]):
    im = Image.open(p).convert("RGB").resize((W, H)); d = ImageDraw.Draw(im); d.rectangle((0, 0, 44, 14), fill=(0, 0, 0)); d.text((4, 2), f"{w['ts'][i]-w['t_from']:02d} s", fill=(255, 255, 0))
    sheet.paste(im, ((i % 4) * W, (i // 4) * H))
sheet.save(sys.argv[3], quality=82)
