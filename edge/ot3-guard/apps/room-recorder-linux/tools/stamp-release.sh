#!/bin/sh
# O27. Writes release.json beside the built binaries: version (the VERSION file), build_sha (git HEAD at build time) and,
# per binary, sha256 and build_id. It does not sign, package or publish anything.
#   tools/stamp-release.sh [BIN_DIR [SHA]]   default BIN_DIR: .build/release; default SHA: git HEAD
# SHA is for a build tree that has no .git (the c4 container copy): the caller passes the HEAD it synced from.
# Run from the package root (apps/room-recorder-linux) inside a git checkout; a build outside one is refused rather
# than stamped "unknown", so a stamped release.json always names a commit.
set -eu
bin_dir=${1:-.build/release}
version=$(tr -d ' \n' < VERSION)
sha=${2:-$(git rev-parse HEAD)}
case $sha in *[!0-9a-f]*|"") echo "stamp-release: no git HEAD" >&2; exit 1;; esac
[ ${#sha} -eq 40 ] || { echo "stamp-release: build sha is not 40 hex" >&2; exit 1; }
out="$bin_dir/release.json"
{
    printf '{\n  "version": "%s",\n  "build_sha": "%s",\n  "binaries": {' "$version" "$sha"
    sep=
    for name in room-bench room-recorder; do
        f="$bin_dir/$name"
        [ -x "$f" ] || { echo "stamp-release: $f is not built" >&2; exit 1; }
        digest=$(sha256sum "$f" | cut -d' ' -f1)
        id=$(readelf -n "$f" 2>/dev/null | sed -n 's/^ *Build ID: *\([0-9a-f]*\).*/\1/p' | head -1)
        printf '%s\n    "%s": { "sha256": "%s"' "$sep" "$name" "$digest"
        [ -n "$id" ] && printf ', "build_id": "%s"' "$id"
        printf ' }'
        sep=,
    done
    printf '\n  }\n}\n'
} > "$out.tmp"
mv "$out.tmp" "$out"
echo "stamp-release: wrote $out ($version $sha)"
