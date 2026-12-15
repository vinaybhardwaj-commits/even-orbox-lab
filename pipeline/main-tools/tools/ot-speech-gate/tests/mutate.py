"""Hand-rolled mutation check of the key branches. usage: python tests/mutate.py  (run with the module venv's python)
Each mutant is applied to a temp copy of speech_gate.py; the suite must fail (killed). Prints survivors."""
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # the module dir
MUTANTS = [
    ("threshold >= -> >", "if p >= threshold and not triggered", "if p > threshold and not triggered"),
    ("threshold start -> +0.1", "if p >= threshold and not triggered", "if p >= threshold + 0.1 and not triggered"),
    ("neg threshold delta 0.15 -> 0.0", "NEG_THRESHOLD_DELTA = 0.15", "NEG_THRESHOLD_DELTA = 0.0"),
    ("neg threshold floor 0.01 -> 0.0", "max(threshold - NEG_THRESHOLD_DELTA, 0.01)", "max(threshold - NEG_THRESHOLD_DELTA, 0.0)"),
    ("neg compare < -> <=", "if p < neg and triggered", "if p <= neg and triggered"),
    ("merge rule: < min_silence -> <=", "if cur - temp_end < min_silence", "if cur - temp_end <= min_silence"),
    ("merge rule: never merge", "if cur - temp_end < min_silence", "if False"),
    ("merge rule: always merge", "if cur - temp_end < min_silence", "if True"),
    ("temp_end reset on speech return removed", "        if p >= threshold and temp_end:\n            temp_end = 0\n", "        pass\n"),
    ("min speech > -> >=", "if temp_end - start > min_speech", "if temp_end - start >= min_speech"),
    ("min speech check removed", "if temp_end - start > min_speech", "if True"),
    ("trailing min speech removed", "if triggered and n_samples - start > min_speech", "if triggered"),
    ("trailing segment dropped", "if triggered and n_samples - start > min_speech", "if False"),
    ("trailing end not n_samples", "segs.append([start, n_samples])", "segs.append([start, n_samples - W])"),
    ("pad first start removed", "sg[0] = int(max(0, sg[0] - pad))", "sg[0] = int(sg[0])"),
    ("pad first start clip removed", "sg[0] = int(max(0, sg[0] - pad))", "sg[0] = int(sg[0] - pad)"),
    ("pad last end clip removed", "        else:\n            sg[1] = int(min(n_samples, sg[1] + pad))", "        else:\n            sg[1] = int(sg[1] + pad)"),
    ("gap sharing: < -> >", "if gap < 2 * pad:", "if gap > 2 * pad:"),
    ("gap sharing: 2*pad -> pad", "if gap < 2 * pad:", "if gap < pad:"),
    ("gap sharing half -> full", "sg[1] += int(gap // 2)", "sg[1] += int(gap)"),
    ("resample rate wrong", '"-ar", str(SAMPLE_RATE)', '"-ar", "8000"'),
    ("resample removed", '"-ar", str(SAMPLE_RATE), ', ""),
    ("downmix removed (-ac 1 -> -ac 2)", '"-ac", "1"', '"-ac", "2"'),
    ("sample format f32 -> s16", '"-f", "f32le"', '"-f", "s16le"'),
    ("sha check removed", "if got != expected_sha:", "if False:"),
    ("sha check inverted", "if got != expected_sha:", "if got == expected_sha:"),
    ("sha constant truncated", 'MODEL_SHA256 = "1a153a22', 'MODEL_SHA256 = "1a153a23'),
    ("sha check on wrong file (skips verify in gate_samples)", "mp = verified_model_path(model_path)", "mp = model_path or find_model_path()"),
    ("window context dropped", "ctx = inp[:, -CONTEXT:]", "ctx = ctx"),
    ("state not carried", "p, state = sess.run", "p, _ = sess.run"),
    ("last window not padded", "c = np.pad(c, (0, WINDOW - len(c)))", "c = np.pad(c, (0, 0)) if False else np.pad(c, (0, WINDOW - len(c)))[:len(c)] if False else c"),
    ("speech_frac wrong denominator", "round(speech / dur, 4)", "round(speech / (dur + 1), 4)"),
    ("speech_s sum wrong", "speech = sum(b - a for a, b in segs) / SAMPLE_RATE", "speech = sum(b - a for a, b in segs) / (SAMPLE_RATE * 2)"),
    ("json not deterministic order (sort keys)", "separators=(\",\", \":\")", "separators=(\",\", \":\"), sort_keys=True"),
    ("batch duplicate check removed", "if len(set(names)) != len(names):", "if False:"),
]


def main():
    survivors, killed = [], 0
    src = open(os.path.join(HERE, "speech_gate.py")).read()
    for name, old, new in MUTANTS:
        if old not in src:
            print("PATTERN NOT FOUND:", name)
            survivors.append(name + " (pattern not found)")
            continue
        with tempfile.TemporaryDirectory() as d:
            shutil.copytree(os.path.join(HERE, "tests"), os.path.join(d, "tests"), ignore=shutil.ignore_patterns("__pycache__"))
            shutil.copy(os.path.join(HERE, "pytest.ini"), d)
            shutil.copy(os.path.join(HERE, "__main__.py"), d)
            open(os.path.join(d, "speech_gate.py"), "w").write(src.replace(old, new, 1))
            r = subprocess.run([sys.executable, "-m", "pytest", "-q", "-x", "-p", "no:cacheprovider"], cwd=d,
                               capture_output=True, text=True)
        if r.returncode == 0:
            survivors.append(name)
            print("SURVIVED:", name)
        else:
            killed += 1
            print("killed:  ", name)
    print("\n%d mutants, %d killed, %d survived" % (len(MUTANTS), killed, len(survivors)))
    for s in survivors:
        print("  survivor:", s)
    return 0


if __name__ == "__main__":
    sys.exit(main())
