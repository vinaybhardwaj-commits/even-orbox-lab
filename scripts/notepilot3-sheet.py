#!/usr/bin/env python3
# Contact sheet (4x3) of the 12 frames of a window, labelled with the second. usage: notepilot3-sheet.py <windows.json> <idx> <out.jpg>
import json, sys
from PIL import Image, ImageDraw
w = [x for x in json.load(open(sys.argv[1]))["windows"] if x["idx"] == int(sys.argv[2])][0]
W, H = 480, 270
sheet = Image.new("RGB", (W * 4, H * 3))
for i, p in enumerate(w["frames"]):
    im = Image.open(p).convert("RGB").resize((W, H)); ImageDraw.Draw(im).text((6, 4), f"t={w['ts'][i]-w['t_from']}s", fill=(255, 255, 0))
    sheet.paste(im, ((i % 4) * W, (i // 4) * H))
sheet.save(sys.argv[3], quality=80)
