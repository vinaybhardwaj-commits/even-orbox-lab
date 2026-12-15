"""Which of the simulator's font stacks render the SAME face on this box (fallbacks collapse several stacks onto one font).
  python sim/faces.py > faces.json        then   train_templates.py --faces faces.json ...
Run it on the machine that DISPLAYS the simulator; the mapping is a property of that machine's installed fonts."""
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
