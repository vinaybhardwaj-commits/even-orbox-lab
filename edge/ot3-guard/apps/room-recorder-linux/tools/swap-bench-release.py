#!/usr/bin/env python3
"""O27b. release.json for a bench-only swap: new room-bench on a box whose room-recorder stays as it is.

    tools/swap-bench-release.py NEW_ROOM_BENCH INPUT_RELEASE_JSON OUTPUT [SHA]

Writes OUTPUT from INPUT_RELEASE_JSON with exactly four values changed: version (the VERSION file), build_sha (SHA, 40 hex,
default git HEAD: the deployed commit), and the room-bench entry's sha256 and build_id (from NEW_ROOM_BENCH). Every other byte
of INPUT is kept, so key order, layout and the room-recorder entry are byte for byte the input's. The input's build_sha may be
12 or 40 hex. It refuses (writes nothing) if the input is not that shape, if any binaries entry breaks ReleaseIdentity's rules
(sha256 = 64 lowercase hex, build_id if present = non-empty lowercase hex; checked on the input and again on the output), or if a change of shape would be needed (the input's
room-bench entry has a build_id and the new binary has none, or the reverse). Run from the package root.
"""
import hashlib, json, os, re, subprocess, sys

HEX = re.compile(r"[0-9a-f]+")


def die(msg):
    sys.exit("swap-bench-release: " + msg)


def check(cond, msg):
    # Explicit, so it still runs under python -O.
    if not cond:
        die(msg)


def check_binaries(doc, where):
    """ReleaseIdentity.parse's rules for every binaries entry."""
    table = doc.get("binaries")
    check(isinstance(table, dict), "%s: binaries is not an object" % where)
    for name, entry in table.items():
        check(isinstance(entry, dict), "%s: binaries.%s is not an object" % (where, name))
        digest = entry.get("sha256")
        check(isinstance(digest, str) and len(digest) == 64 and HEX.fullmatch(digest),
              "%s: binaries.%s.sha256 is not 64 lowercase hex" % (where, name))
        if entry.get("build_id") is not None:
            bid = entry["build_id"]
            check(isinstance(bid, str) and bid != "" and HEX.fullmatch(bid),
                  "%s: binaries.%s.build_id is not non-empty lowercase hex" % (where, name))


def build_id(path):
    try:
        out = subprocess.run(["readelf", "-n", path], capture_output=True, text=True).stdout
    except OSError:
        return None
    m = re.search(r"Build ID:\s*([0-9a-f]+)", out)
    return m.group(1) if m else None


def entry_span(data, name):
    m = re.search(rb'"%s"\s*:\s*\{' % re.escape(name.encode()), data)
    check(m, "no %s entry" % name)
    end = data.index(b"}", m.end())
    check(b"{" not in data[m.end():end], "%s entry is not a flat object" % name)
    return m.start(), end + 1


def sub_value(segment, key, new):
    pat = re.compile(rb'("%s"\s*:\s*")([^"]*)(")' % re.escape(key.encode()))
    check(len(pat.findall(segment)) == 1, "expected exactly one %s" % key)
    return pat.sub(lambda m: m.group(1) + new.encode() + m.group(3), segment, count=1)


def main(argv):
    check(len(argv) in (4, 5), "usage: swap-bench-release.py NEW_ROOM_BENCH INPUT_RELEASE_JSON OUTPUT [SHA]")
    binary, src, dst = argv[1:4]
    sha = argv[4] if len(argv) == 5 else subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    check(len(sha) == 40 and HEX.fullmatch(sha), "build sha is not 40 lowercase hex")
    version = open("VERSION").read().strip()
    check(re.match(r"^\d+(\.\d+){0,3}$", version), "VERSION is not numeric")
    check(os.access(binary, os.X_OK), "%s is not an executable" % binary)
    data = open(src, "rb").read()
    try:
        doc = json.loads(data)
        old_sha = doc["build_sha"]
        bench = doc["binaries"]["room-bench"]
        shape_ok = (isinstance(doc["version"], str) and isinstance(old_sha, str)
                    and isinstance(doc["binaries"]["room-recorder"], dict) and isinstance(bench, dict))
    except (ValueError, KeyError, TypeError, AttributeError):
        shape_ok = False
    check(shape_ok, "input is not a release.json with version, build_sha and binaries.room-bench/room-recorder")
    check(len(old_sha) in (12, 40) and HEX.fullmatch(old_sha), "input build_sha is neither 12 nor 40 lowercase hex")
    check_binaries(doc, "input")
    new_digest = hashlib.sha256(open(binary, "rb").read()).hexdigest()
    new_id = build_id(binary)
    check(("build_id" in bench) == (new_id is not None),
          "room-bench build_id presence differs between input and new binary; that would change the shape")

    top = data.index(b'"binaries"')
    head = data[:top]
    head = sub_value(head, "version", version)
    head = sub_value(head, "build_sha", sha)
    rest = data[top:]
    s, e = entry_span(rest, "room-bench")
    seg = sub_value(rest[s:e], "sha256", new_digest)
    if new_id is not None:
        seg = sub_value(seg, "build_id", new_id)
    out = head + rest[:s] + seg + rest[e:]

    # Verify before moving into place: same rules on the output, same keys in the same order, only the four values
    # differ, room-recorder bytes identical.
    try:
        new = json.loads(out)
    except ValueError:
        die("output is not JSON")
    check_binaries(new, "output")
    check(list(new) == list(doc) and list(new["binaries"]) == list(doc["binaries"])
          and list(new["binaries"]["room-bench"]) == list(bench), "output key order differs from input")
    check(new["binaries"]["room-recorder"] == doc["binaries"]["room-recorder"], "room-recorder entry changed")
    out_rest = out[len(head):]
    rs, rend = entry_span(rest, "room-recorder")
    ns, nend = entry_span(out_rest, "room-recorder")
    check(rest[rs:rend] == out_rest[ns:nend], "room-recorder bytes changed")
    check(new["version"] == version and new["build_sha"] == sha, "output version or build_sha wrong")
    with open(dst + ".tmp", "wb") as f:
        f.write(out)
    os.replace(dst + ".tmp", dst)
    print("swap-bench-release: wrote %s (%s %s)" % (dst, version, sha))


main(sys.argv)
