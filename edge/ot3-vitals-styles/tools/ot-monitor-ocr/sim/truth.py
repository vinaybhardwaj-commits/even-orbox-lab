"""Ground truth for sim/index.html. Mirrors the JS truth() exactly (integer arithmetic only)."""
M = 0xFFFFFFFF


def _mul(a, b):
    return (a * b) & M


def h32(a, b):
    x = _mul((a ^ 0x9E3779B9) & M, 0x85EBCA6B) ^ _mul((b + 0x7F4A7C15) & M, 0xC2B2AE35)
    x &= M
    x = (x ^ (x >> 15)) & M
    x = _mul(x, 0x2C1B3C6D)
    x = (x ^ (x >> 12)) & M
    x = _mul(x, 0x297A2D39)
    return (x ^ (x >> 15)) & M


def knot(seed, k, lo, hi):
    return lo + h32(seed, k) % (hi - lo + 1)


def drift(seed, t, period, lo, hi):
    k = t // period
    r = t - k * period
    a, b = knot(seed, k, lo, hi), knot(seed, k + 1, lo, hi)
    return a + ((b - a) * r) // period


def truth(sec):
    """Returns the same dict as JS truth(sec) (temp10 is temperature x10)."""
    t = int(sec)
    e = t // 420
    pe = t - e * 420
    A = t // 600
    p = t - A * 600
    alarm = "none"
    hr = drift(1, t, 45, 58, 88)
    spo2 = drift(2, t, 60, 95, 99)
    if h32(11, e) % 3 == 0 and 200 <= pe < 260:
        hr += 20
    if h32(12, e) % 3 == 0 and 100 <= pe < 140:
        spo2 -= 4
    if h32(13, A) % 4 == 0 and 300 <= p < 360:
        spo2 = 85 + p % 4
        alarm = "red"
    elif h32(15, A) % 4 == 1 and 100 <= p < 160:
        hr = 128 + p % 7
        alarm = "yellow"
    c = t // 150
    s, d = knot(21, c, 98, 142), knot(22, c, 55, 88)
    return {"hr": hr, "spo2": spo2, "nibp_sys": s, "nibp_dia": d,
            "nibp_map": (s + 2 * d + 1) // 3, "etco2": drift(3, t, 50, 30, 41),
            "rr": drift(4, t, 70, 10, 19), "temp10": drift(5, t, 300, 362, 375), "alarm": alarm}


def truth_ms(ms):
    return truth(int(ms) // 1000)


def truth_fields(sec):
    """Truth in OCR-row units (temp as float degC)."""
    d = truth(sec)
    d["temp"] = d.pop("temp10") / 10.0
    return d


# ---- cycle mode: variant grid (mirrors variantAt() in index.html) ----
FONT_KEYS = ["helv", "sans", "serif", "mono", "system", "georgia", "courier", "arialblack", "impact",
             "trebuchet", "verdana", "condensed", "seg7"]
THEME_KEYS = ["classic", "navy", "contrast", "dim", "amber"]
N_LAYOUTS = 10   # 1-4: the original ("t") layouts; 5-10: family "v" screen styles (V_STYLE_KEYS)
V_FIRST = 5
V_STYLE_KEYS = ["n43", "n54", "n1610", "big", "mini", "multi"]   # ?family=v&style=<key or 1..6>
V_STYLE_NAMES = ["normal-4:3", "normal-5:4", "normal-16:10", "big-numerics", "minitrends", "multi-lead-half"]
PALETTE = ["green", "cyan", "red", "yellow", "white", "purple", "orange", "blue"]
V_PARAMS = ["hr", "spo2", "nibp", "etco2", "rr", "temp"]
GRID_K = len(FONT_KEYS) * len(THEME_KEYS) * N_LAYOUTS  # 650 (was 260 with 4 layouts; the old cells are still in the grid)
GRID_P = 97  # coprime to K: consecutive slots jump across fonts, themes and layouts


def family_of(layout):
    return "v" if layout >= V_FIRST else "t"


def v_style(font, theme, layout):
    """Family-v style flags for a (font, theme, layout) cell; mirrors vStyle() in index.html. col: palette index per parameter
    (the first three parameters never share a colour); grid on/off; mono waves; tile border style 0/1/2; soft-key shape."""
    s = layout * 16 + theme
    col, used = {}, []
    for i, k in enumerate(V_PARAMS):
        p = h32(7000 + s, i) % 8
        if i < 3:
            while p in used:
                p = (p + 1) % 8
            used.append(p)
        col[k] = p
    return {"col": col, "grid": h32(8100 + s, font) % 2, "mono": 1 if h32(8200 + s, font) % 3 == 0 else 0,
            "border": h32(8300 + s, font) % 3, "keys": h32(8400 + s, font) % 2}


def variant_at(sec, n):
    """Variant shown at display second `sec` in cycle=n mode: slot i = floor(sec/n) mod K, cell = i*P mod K,
    font = cell % NF, theme = (cell // NF) % NT, layout = cell // (NF*NT) + 1. Integer arithmetic only."""
    i = (int(sec) // int(n)) % GRID_K
    c = (i * GRID_P) % GRID_K
    nf, nt = len(FONT_KEYS), len(THEME_KEYS)
    f, t, l = c % nf, (c // nf) % nt, c // (nf * nt) + 1
    return {"idx": i, "font": f, "theme": t, "layout": l,
            "font_key": FONT_KEYS[f], "theme_key": THEME_KEYS[t], "family": family_of(l), "code": variant_code(f, t, l, i)}


def variant_code(f, t, l, idx=None):
    return "F%02d T%d L%d" % (f, t, l) + ("" if idx is None else " #%03d" % idx)


def slot_of_cell(font, theme, layout):
    """Inverse of the grid bijection: the slot index i whose cell is (font, theme, layout)."""
    c = font + len(FONT_KEYS) * (theme + len(THEME_KEYS) * (layout - 1))
    return (c * pow(GRID_P, -1, GRID_K)) % GRID_K
