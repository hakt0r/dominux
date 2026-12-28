#!/bin/sh
# Reproducibility gate: build native twice with a fixed SOURCE_DATE_EPOCH and
# compare the SHA-256 of every built shared object.
set -eu
umask 022

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd -P)
NATIVE=${NATIVE_DIR:-$ROOT/native}
FIXED_EPOCH=${SOURCE_DATE_EPOCH:-1700000000}
FEATURES=${FEATURES:-}

usage() {
    cat <<'EOF'
usage: scripts/repro-native.sh [options]

  --features LIST   native features to build (default: Makefile default)
  --epoch SECONDS   timestamp to export as SOURCE_DATE_EPOCH (default: 1700000000)
  -h, --help        this text

environment:
  SOURCE_DATE_EPOCH  fixed timestamp unless --epoch is given
  FEATURES           native feature list
  NATIVE_DIR         native source directory (default: native)
EOF
}

while [ $# -gt 0 ]; do
    case $1 in
        --features)
            [ $# -ge 2 ] || { echo "repro-native: --features needs a value" >&2; exit 2; }
            FEATURES=$2
            shift 2
            ;;
        --features=*) FEATURES=${1#--features=}; shift ;;
        --epoch)
            [ $# -ge 2 ] || { echo "repro-native: --epoch needs a value" >&2; exit 2; }
            FIXED_EPOCH=$2
            shift 2
            ;;
        --epoch=*) FIXED_EPOCH=${1#--epoch=}; shift ;;
        -h|--help) usage; exit 0 ;;
        *) echo "repro-native: unknown argument: $1" >&2; exit 2 ;;
    esac
done

case $FIXED_EPOCH in
    ''|*[!0-9]*) echo "repro-native: SOURCE_DATE_EPOCH must be an integer" >&2; exit 2 ;;
esac
[ -d "$NATIVE" ] || { echo "repro-native: missing native directory: $NATIVE" >&2; exit 1; }

command -v make >/dev/null 2>&1 || { echo "repro-native: make is required" >&2; exit 1; }
command -v sha256sum >/dev/null 2>&1 || { echo "repro-native: sha256sum is required" >&2; exit 1; }

TMP=$(mktemp -d 2>/dev/null || mktemp -d -t dominux-repro)
trap 'rm -rf "$TMP"' EXIT HUP INT TERM

WORK_NATIVE=$TMP/native
cp -a "$NATIVE" "$WORK_NATIVE"
rm -rf "$WORK_NATIVE/build" "$WORK_NATIVE"/*.so "$WORK_NATIVE"/*.so.*

export LC_ALL=C
export SOURCE_DATE_EPOCH="$FIXED_EPOCH"

hash_build() {
    pass=$1
    : >"$TMP/hashes.$pass"
    for lib in "$WORK_NATIVE"/libdominux*.so; do
        [ -f "$lib" ] && [ ! -L "$lib" ] || continue
        hash=$(sha256sum "$lib" | awk '{print $1}')
        printf '%s  %s\n' "$hash" "${lib##*/}" >>"$TMP/hashes.$pass"
    done
    if [ ! -s "$TMP/hashes.$pass" ]; then
        echo "repro-native: no native libraries were built" >&2
        exit 1
    fi
    sort "$TMP/hashes.$pass" -o "$TMP/hashes.$pass"
}

for pass in 1 2; do
    make -C "$WORK_NATIVE" clean >/dev/null
    if [ -n "$FEATURES" ]; then
        make -C "$WORK_NATIVE" FEATURES="$FEATURES" >/dev/null
    else
        make -C "$WORK_NATIVE" >/dev/null
    fi
    hash_build "$pass"
done

if cmp -s "$TMP/hashes.1" "$TMP/hashes.2"; then
    echo "repro-native: ok (SOURCE_DATE_EPOCH=$FIXED_EPOCH)"
    cat "$TMP/hashes.1"
    exit 0
fi
echo "repro-native: FAIL: builds differ" >&2
diff -u "$TMP/hashes.1" "$TMP/hashes.2" >&2 || true
exit 1
