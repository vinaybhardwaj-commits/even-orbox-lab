import subprocess, math
W, H = 64, 36
def raw(path):
    p = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-vf', 'scale=%d:%d' % (W, H), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], capture_output=True, timeout=30)
    return p.stdout if len(p.stdout) == W * H * 3 else None
def feats(path):
    b = raw(path)
    if not b: return None
    px = [(b[i], b[i + 1], b[i + 2]) for i in range(0, len(b), 3)]
    n = len(px)
    # inner area: central ellipse (scope picture is round on a black surround)
    inner = []
    for y in range(H):
        for x in range(W):
            dx = (x - W / 2) / (W / 2); dy = (y - H / 2) / (H / 2)
            if dx * dx + dy * dy <= 0.7: inner.append(px[y * W + x])
    lum = [0.3 * r + 0.59 * g + 0.11 * bl for r, g, bl in inner]
    m = sum(lum) / len(lum); sd = math.sqrt(sum((l - m) ** 2 for l in lum) / len(lum))
    warm = sum(1 for r, g, bl in inner if r > 55 and r > 1.25 * g and r > 1.25 * bl) / len(inner)
    # tissue-ish also pale pink / yellow-white fat: r>g>=b-ish and bright
    skin = sum(1 for r, g, bl in inner if r > 90 and r >= g * 1.05 and g >= bl * 0.9 and r - bl > 25) / len(inner)
    # colour bars / test pattern: rows nearly identical while columns differ strongly
    rowdiff = sum(abs(px[y * W + x][0] - px[(y + 1) * W + x][0]) for y in range(H - 1) for x in range(W)) / ((H - 1) * W)
    coldiff = sum(abs(px[y * W + x][0] - px[y * W + x + 1][0]) for y in range(H) for x in range(W - 1)) / (H * (W - 1))
    sat = sum(1 for r, g, bl in inner if max(r, g, bl) - min(r, g, bl) > 120) / len(inner)
    return dict(mean=m, sd=sd, warm=warm, skin=skin, rowdiff=rowdiff, coldiff=coldiff, sat=sat)
def in_body(f):
    if not f: return False
    if f['mean'] < 25 or f['sd'] < 12: return False            # black or flat
    if f['mean'] > 190 and f['warm'] < 0.1: return False       # white cap, bright light
    if f['rowdiff'] < 1.5 and f['coldiff'] > 6: return False   # colour bars / vertical stripes
    if f['sat'] > 0.35 and f['warm'] < 0.3: return False       # saturated test pattern / blue screen
    return f['warm'] >= 0.25 or f['skin'] >= 0.35
