"""Table state machine. Thresholds live here, not in the prompt."""
ON_LABELS = {"patient_on_table", "draped_surgery"}
OFF_LABELS = {"empty", "cleaning_or_setup"}
ON_NEEDED, OFF_NEEDED = 2, 3
ON_MIN_GAP_S = 60       # the 2 ON looks must be at least this far apart (one look repeated is not two)
CT_RESET_S = 600        # this long without a decisive look (only cannot_tell) drops the half-built runs
UNKNOWN, PATIENT_ON, TABLE_EMPTY = "UNKNOWN", "PATIENT_ON", "TABLE_EMPTY"
_KEYS = ("state", "on_run", "off_run", "first_on", "first_off", "on_since", "since", "last_on_t", "last_dec_t")


class Machine:
    def __init__(self, state=UNKNOWN):
        self.state, self.on_run, self.off_run = state, 0, 0
        self.first_on = self.first_off = None   # first look of the current run (evidence)
        self.on_since = self.since = None       # start of the last PATIENT_ON / of the current state
        self.last_on_t = self.last_dec_t = None

    def to_dict(self):
        return {k: getattr(self, k) for k in _KEYS}

    @classmethod
    def from_dict(cls, d):
        m = cls()
        for k in _KEYS:
            if k in d:
                setattr(m, k, d[k])
        if m.state not in (UNKNOWN, PATIENT_ON, TABLE_EMPTY):
            m.state = UNKNOWN
        return m

    def feed(self, label, tag=None, t=None):
        """label: one of the table labels. tag: opaque (e.g. time) kept as the run start. t: seconds (optional; enables the
        60 s ON spacing and the 10 min cannot_tell reset). Returns (from, to, run_start_tag) on a transition, else None."""
        if label in ON_LABELS:
            if self.on_run > 0 and t is not None and self.last_on_t is not None and t - self.last_on_t < ON_MIN_GAP_S:
                self.last_dec_t = t
                return None                      # too close to the previous ON look: not independent
            if self.on_run == 0:
                self.first_on = tag
            self.on_run, self.off_run = self.on_run + 1, 0
            self.last_on_t = self.last_dec_t = t
            if self.on_run >= ON_NEEDED and self.state != PATIENT_ON:
                old, self.state = self.state, PATIENT_ON
                self.on_since = self.since = self.first_on
                return old, PATIENT_ON, self.first_on
        elif label in OFF_LABELS:
            if self.off_run == 0:
                self.first_off = tag
            self.off_run, self.on_run = self.off_run + 1, 0
            self.last_dec_t = t
            if self.off_run >= OFF_NEEDED and self.state != TABLE_EMPTY:
                old, self.state = self.state, TABLE_EMPTY
                self.since = self.first_off
                return old, TABLE_EMPTY, self.first_off
        elif t is not None and self.last_dec_t is not None and t - self.last_dec_t >= CT_RESET_S:
            self.on_run = self.off_run = 0
        return None
