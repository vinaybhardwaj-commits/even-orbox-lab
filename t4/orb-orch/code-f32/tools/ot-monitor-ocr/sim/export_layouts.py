"""Write layouts/layout_N.json (normalised canonical ROI maps) from the simulator's own geometry.
Usage: python sim/export_layouts.py   (needs playwright + chromium; see README)"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from capture import SimRenderer  # noqa: E402

PAD = 0.005  # ROI padding, fraction of frame
MX, MY = 0.0105, 0.0187  # alarm border thickness (0.9% of width) + 1px


def main():
    for lid in range(1, 11):
        r = SimRenderer(lid)
        rects = r.rects()
        info = r.info()
        r.close()
        fields, boxes = {}, {}
        for k, b in rects.items():
            x, y, w, h = [v / 100.0 for v in b["box"]]
            boxes[k] = [x, y, w, h]
            for f, (nx, ny, nw, nh) in b["num"].items():
                nx, ny, nw, nh = nx / 100, ny / 100, nw / 100, nh / 100
                # pad horizontally, then keep clear of the (alarm) border band of the box
                x0, x1 = max(nx - PAD, x + MX), min(nx + nw + PAD, x + w - MX)
                y0, y1 = max(ny, y + MY), min(ny + nh, y + h - MY)
                fields[f] = {"roi": [round(x0, 4), round(y0, 4), round(x1 - x0, 4), round(y1 - y0, 4)]}
        doc = {"layout_id": "sim-%d" % lid, "canonical": [1280, 720], "header": info["header"], "family": info["family"], "style": info["name"],
               "aspect": round(info["ar"], 4), "content": [round(v / 100.0, 4) for v in info["content"]],
               "fields": fields, "alarm_boxes": boxes}
        out = os.path.join(HERE, "..", "layouts", "layout_%d.json" % lid)
        with open(out, "w") as f:
            json.dump(doc, f, indent=1)
        print("wrote", os.path.normpath(out))


if __name__ == "__main__":
    main()
