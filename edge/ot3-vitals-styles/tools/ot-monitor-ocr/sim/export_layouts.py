"""Write layouts/layout_N.json (normalised canonical ROI maps) from the simulator's own geometry.
Usage: python sim/export_layouts.py   (needs playwright + chromium; see README)"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from capture import SimRenderer  # noqa: E402

PAD = 0.005  # ROI padding, fraction of frame
PAD_R = 0.005  # right padding (= PAD); with RIGHT_MIN the ROI always reaches box + PAD_R, leaving >= 3 px past the worst-case ink (VERDICT-oref5 F1)
MX, MY = 0.0105, 0.0187  # alarm border thickness (0.9% of width) + 1px
KEEP_X = 0.999   # a border clip that cuts more than 0.1% of a number box's width is replaced by box + PAD (verdict oref5 F1: 0.99 left L3 etco2/rr/temp "14" ink 0-1 px from the edge)
RIGHT_MIN = 4 / 1280.0   # the ROI must reach >= 4 px past the number box on the right (ink overruns the box by ~1 px; test demands 3 px of margin)
KEEP_Y = 0.80     # vertically only a clip that removes >20% of the box (MAP digits drawn inside the band). 8% cuts (hr/spo2 rows) stay clipped:
#                   unclipping them lets the red/yellow border ink into the ROI (hr 83.9% in test_accuracy)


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
                # pad the number box, then keep clear of the (alarm) border band of the box - but only where that clip
                # would cut the number box itself (keeping <KEEP of its height / width): there the box + PAD wins
                x0, x1 = max(nx - PAD, x + MX), min(nx + nw + PAD_R, x + w - MX)
                if (min(nx + nw, x1) - max(nx, x0)) / nw < KEEP_X or x1 < nx + nw + RIGHT_MIN:       # the clip cut into the number box: box + PAD instead
                    x0, x1 = nx - PAD, nx + nw + PAD_R
                y0, y1 = max(ny, y + MY), min(ny + nh, y + h - MY)
                if (y1 - y0) / nh < KEEP_Y:
                    y0, y1 = ny - PAD, ny + nh + PAD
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
