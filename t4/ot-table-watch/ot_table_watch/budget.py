import json
import os
from datetime import datetime

from .common import DATA, IST


class Budget:
    """Daily USD cap (IST day). Persisted so a restart cannot reset it."""

    def __init__(self, cap=3.0, path=None, now=None):
        self.cap, self.path = cap, path or os.path.join(DATA, "spend.json")
        self.now = now or (lambda: datetime.now(IST))
        try:
            self.d = json.load(open(self.path))
        except (OSError, ValueError):
            self.d = {}

    def day(self):
        return self.now().strftime("%Y-%m-%d")

    def spent(self, day=None):
        return float(self.d.get(day or self.day(), 0.0))

    def allow(self, est=0.0):
        return self.spent() + est <= self.cap

    def add(self, usd):
        k = self.day()
        self.d[k] = round(self.spent(k) + usd, 6)
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        tmp = self.path + ".tmp"
        json.dump(self.d, open(tmp, "w"))
        os.replace(tmp, self.path)
