"""Which of the simulator's font stacks render the SAME face on this box (fallbacks collapse several stacks onto one font).
  python sim/faces.py > faces.json        then   train_templates.py --faces faces.json ...
This describes the fonts of the machine running it (headless Chromium), NOT a tablet that displays the page: for real crops show
sim/index.html?faces=1 on the display device and write the mapping from that (README)."""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from capture import SimRenderer  # noqa: E402


def main():
    r = SimRenderer(1)
    try:
        print(json.dumps(r.faces(), indent=1))
    finally:
        r.close()


if __name__ == "__main__":
    main()
