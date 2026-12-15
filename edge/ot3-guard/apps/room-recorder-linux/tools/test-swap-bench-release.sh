#!/bin/sh
# O27b. Test of tools/swap-bench-release.py on a placeholder-hash fixture. Run from the package root. Needs python3 and readelf.
set -eu
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
fx=Tests/BenchCoreTests/Fixtures/release-swap-input.json
bin=$tmp/room-bench; cp /bin/sh "$bin"; chmod +x "$bin"
sha=fedcba9876543210fedcba9876543210fedcba98
fail() { echo "FAIL: $*" >&2; exit 1; }

tools/swap-bench-release.py "$bin" "$fx" "$tmp/out.json" "$sha" >/dev/null
python3 - "$fx" "$tmp/out.json" "$bin" "$sha" <<'PY'
import hashlib, json, re, subprocess, sys
fx, out, binp, sha = sys.argv[1:]
a, b = open(fx).read(), open(out).read()
ja, jb = json.loads(a), json.loads(b)
ver = open("VERSION").read().strip()
digest = hashlib.sha256(open(binp, "rb").read()).hexdigest()
bid = re.search(r"Build ID:\s*([0-9a-f]+)", subprocess.run(["readelf", "-n", binp], capture_output=True, text=True).stdout).group(1)
assert jb["version"] == ver == "0.1.23.0", jb["version"]
assert jb["build_sha"] == sha
assert jb["binaries"]["room-bench"] == {"sha256": digest, "build_id": bid}
assert jb["binaries"]["room-recorder"] == ja["binaries"]["room-recorder"]
assert list(jb) == list(ja) and list(jb["binaries"]) == list(ja["binaries"]) and list(jb["binaries"]["room-bench"]) == list(ja["binaries"]["room-bench"])
# byte for byte: the room-recorder line, and every line other than version, build_sha and the room-bench line
la, lb = a.split("\n"), b.split("\n")
assert len(la) == len(lb)
diff = [i for i in range(len(la)) if la[i] != lb[i]]
assert [la[i].split('"')[1] for i in diff] == ["version", "build_sha", "room-bench"], diff
rec = [l for l in lb if '"room-recorder"' in l][0]
assert rec == [l for l in la if '"room-recorder"' in l][0] and "  " in rec.split(":")[0] + "  "
PY
# 40-hex input is accepted too
sed 's/"0123456789ab"/"0123456789abcdef0123456789abcdef01234567"/' "$fx" > "$tmp/in40.json"
tools/swap-bench-release.py "$bin" "$tmp/in40.json" "$tmp/out40.json" "$sha" >/dev/null || fail "40-hex input refused"
# refusals write nothing
refuse() { rm -f "$tmp/r.json"; if tools/swap-bench-release.py "$bin" "$1" "$tmp/r.json" "${2:-$sha}" >/dev/null 2>&1; then fail "$3 accepted"; fi; [ ! -e "$tmp/r.json" ] || fail "$3 wrote output"; }
sed 's/"0123456789ab"/"0123456789"/' "$fx" > "$tmp/in10.json";  refuse "$tmp/in10.json" "$sha" "10-hex input sha"
sed 's/, "build_id": "aabb[0-9a-f]*"//' "$fx" > "$tmp/noid.json"; refuse "$tmp/noid.json" "$sha" "shape change (build_id dropped)"
echo '{"version":"1"}' > "$tmp/bad.json";                      refuse "$tmp/bad.json" "$sha" "not a release.json"
refuse "$fx" "0123456789ab" "12-hex output sha"
# O27c: every binaries entry is validated (input and output), for each entry
for entry in room-bench room-recorder; do
    other=room-recorder; [ $entry = room-recorder ] && other=room-bench
    python3 - "$fx" "$entry" "$tmp" <<'PY'
import json, sys
fx, entry, tmp = sys.argv[1:]
text = open(fx).read()
doc = json.loads(text)
sha, bid = doc["binaries"][entry]["sha256"], doc["binaries"][entry]["build_id"]
for tag, old, new in (("short", sha, sha[:63]), ("upper", sha, "A" * 64), ("badid", bid, "zz" + bid[2:]), ("emptyid", bid, "")):
    assert old in text
    open("%s/bad-%s-%s.json" % (tmp, entry, tag), "w").write(text.replace(old, new))
PY
    for tag in short upper badid emptyid; do
        refuse "$tmp/bad-$entry-$tag.json" "$sha" "$entry $tag"
    done
done
# CRLF input stays CRLF; every changed line still ends CRLF, the room-recorder line is byte for byte the input's
sed 's/$/\r/' "$fx" > "$tmp/crlf.json"
tools/swap-bench-release.py "$bin" "$tmp/crlf.json" "$tmp/crlf-out.json" "$sha" >/dev/null || fail "CRLF input refused"
python3 - "$tmp/crlf.json" "$tmp/crlf-out.json" <<'PY'
import sys
a, b = open(sys.argv[1], "rb").read(), open(sys.argv[2], "rb").read()
assert a.count(b"\r\n") == a.count(b"\n") and b.count(b"\r\n") == b.count(b"\n") == a.count(b"\n"), "line endings changed"
rec = lambda d: [l for l in d.split(b"\n") if b'"room-recorder"' in l][0]
assert rec(a) == rec(b)
PY
# the checks are explicit, not asserts: python -O gives the same answers
python3 -O tools/swap-bench-release.py "$bin" "$fx" "$tmp/o.json" "$sha" >/dev/null || fail "-O run refused good input"
cmp -s "$tmp/o.json" "$tmp/out.json" || fail "-O output differs"
rm -f "$tmp/r.json"
if python3 -O tools/swap-bench-release.py "$bin" "$tmp/bad-room-recorder-short.json" "$tmp/r.json" "$sha" >/dev/null 2>&1; then fail "-O accepted a short sha256"; fi
[ ! -e "$tmp/r.json" ] || fail "-O wrote output"
echo "swap-bench-release: all checks passed"
