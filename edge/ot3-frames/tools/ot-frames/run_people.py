#!/usr/bin/env python3
"""t4: detect people over archived frames, write people/<date>.jsonl, the timeline and (optionally) the check sheets.
Use the venv with opencv: ~/eta-data/ot3-frames/venv/bin/python run_people.py [--check]"""
import argparse
import datetime as dt
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ot_frames import people  # noqa: E402
from ot_frames.check import draw_checks  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
ap = argparse.ArgumentParser()
ap.add_argument("--frames", default=os.path.expanduser("~/eta-data/ot3-frames"))
ap.add_argument("--weights", default=os.path.expanduser("~/eta-data/models/yolov8n.onnx"))
ap.add_argument("--zones", default=os.path.join(HERE, "deploy", "zones.json"))
ap.add_argument("--date", help="IST day YYYY-MM-DD (default today); only that day's frames are processed")
ap.add_argument("--check", action="store_true")
a = ap.parse_args()
cfg = json.load(open(a.zones))
det = people.Detector(a.weights)
out = os.path.join(a.frames, "people")
day = a.date or dt.datetime.now(dt.timezone(dt.timedelta(hours=5, minutes=30))).strftime("%Y-%m-%d")
print("rows added:", people.run_day(a.frames, os.path.join(out, f"{day}.jsonl"), cfg, det, day=day))
rows = people.load_rows(os.path.join(out, f"{day}.jsonl"))
tl = people.timeline(rows)
with open(os.path.join(out, f"{day}.timeline.jsonl"), "w") as f:
    f.write("".join(json.dumps(w) + "\n" for w in tl))
if a.check:
    print("check sheets:", draw_checks(a.frames, os.path.join(out, "check"), cfg, det))
