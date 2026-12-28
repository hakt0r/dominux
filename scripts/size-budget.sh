#!/bin/sh
# Enforce native size caps from native/budget.json.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd -P)
NATIVE=$ROOT/native
MANIFEST=$NATIVE/libs.manifest
BUDGET=$NATIVE/budget.json
DIR=$NATIVE
LOG=
RELEASE_GZ=${RELEASE_GZ:-}

usage() {
    cat <<'EOF'
usage: scripts/size-budget.sh [options]

  --dir DIR          native directory holding the built .so files (default: native)
  --release FILE     also check a release .gz against the soft/hard caps
  --log FILE         append size audit lines to FILE
  -h, --help         this text
EOF
}

while [ $# -gt 0 ]; do
    case $1 in
        --dir)
            [ $# -ge 2 ] || { echo "size-budget: --dir needs a value" >&2; exit 2; }
            DIR=$2
            shift 2
            ;;
        --dir=*) DIR=${1#--dir=}; shift ;;
        --release)
            [ $# -ge 2 ] || { echo "size-budget: --release needs a value" >&2; exit 2; }
            RELEASE_GZ=$2
            shift 2
            ;;
        --release=*) RELEASE_GZ=${1#--release=}; shift ;;
        --log)
            [ $# -ge 2 ] || { echo "size-budget: --log needs a value" >&2; exit 2; }
            LOG=$2
            shift 2
            ;;
        --log=*) LOG=${1#--log=}; shift ;;
        -h|--help) usage; exit 0 ;;
        *) echo "size-budget: unknown argument: $1" >&2; exit 2 ;;
    esac
done
if [ -n "${AUDIT_LOG:-}" ] && [ -z "$LOG" ]; then LOG=$AUDIT_LOG; fi
case $DIR in
    /*) ;;
    *) DIR=$ROOT/$DIR ;;
esac

command -v jq >/dev/null 2>&1 || { echo "size-budget: jq is required" >&2; exit 1; }
[ -f "$BUDGET" ] || { echo "size-budget: missing $BUDGET" >&2; exit 1; }
[ -f "$MANIFEST" ] || { echo "size-budget: missing $MANIFEST" >&2; exit 1; }
jq -e '.version == 1 and (.libraries | type == "object")' "$BUDGET" >/dev/null || {
    echo "size-budget: invalid $BUDGET" >&2
    exit 1
}

TMP=$(mktemp -d 2>/dev/null || mktemp -d -t dominux-size)
trap 'rm -rf "$TMP"' EXIT HUP INT TERM

errors=0
fail() {
    echo "size-budget: FAIL: $*" >&2
    errors=$((errors + 1))
}

emit() {
    printf '%s\n' "$*"
    if [ -n "$LOG" ]; then
        printf '%s\n' "$*" >>"$LOG"
    fi
}

find_lib() {
    dir=$1
    name=$2
    aliases=$3
    for cand in $name $(printf '%s' "$aliases" | tr ',' ' '); do
        if [ -L "$dir/$cand" ] || [ -f "$dir/$cand" ]; then
            printf '%s\n' "$dir/$cand"
            return 0
        fi
    done
    return 1
}

default_cap=$(jq -r '.default_feature_bytes // 0' "$BUDGET")
total_cap=$(jq -r '.total_native_bytes // 0' "$BUDGET")
vendor_cap=$(jq -r '.vendor_static_bytes // 0' "$BUDGET")

jq -r '.libraries[] | [.name, (.aliases|join(",")), (.required|tostring)] | @tsv' "$MANIFEST" >"$TMP/libs"
TAB=$(printf '\t')
total=0
while IFS="$TAB" read -r name aliases required; do
    [ -n "$name" ] || continue
    if ! path=$(find_lib "$DIR" "$name" "$aliases"); then
        if [ "$required" = true ]; then
            fail "$name: required library is missing in $DIR"
        else
            echo "size-budget: skip $name (not built)"
        fi
        continue
    fi
    size=$(stat -Lc %s "$path")
    total=$((total + size))
    cap=$(jq -r --arg n "$name" '.libraries[$n] // empty' "$BUDGET")
    if [ -z "$cap" ]; then cap=$default_cap; fi
    if [ "$cap" -le 0 ]; then
        fail "$name: no size cap configured"
        continue
    fi
    if [ "$size" -gt "$cap" ]; then
        fail "$name: $size bytes exceeds budget $cap bytes"
    else
        emit "size: $name size=$size cap=$cap ok"
    fi
done <"$TMP/libs"

if [ "$total_cap" -gt 0 ]; then
    if [ "$total" -gt "$total_cap" ]; then
        fail "total native .so bytes $total exceeds budget $total_cap"
    else
        emit "size: native total=$total cap=$total_cap ok"
    fi
fi

if [ "$vendor_cap" -gt 0 ]; then
    {
        find "$NATIVE" -type f -name '*.a' 2>/dev/null || true
        if [ "$DIR" != "$NATIVE" ]; then
            find "$DIR" -type f -name '*.a' 2>/dev/null || true
        fi
    } | sort -u >"$TMP/archives"
    while IFS= read -r archive; do
        [ -n "$archive" ] || continue
        size=$(stat -c %s "$archive")
        if [ "$size" -gt "$vendor_cap" ]; then
            fail "${archive##*/}: $size bytes exceeds vendor static cap $vendor_cap bytes"
        fi
    done <"$TMP/archives"
fi

if [ -n "$RELEASE_GZ" ]; then
    if [ ! -f "$RELEASE_GZ" ]; then
        fail "release gz missing: $RELEASE_GZ"
    else
        size=$(stat -c %s "$RELEASE_GZ")
        soft=$(jq -r '.release_gz_soft_bytes // 0' "$BUDGET")
        hard=$(jq -r '.release_gz_hard_bytes // 0' "$BUDGET")
        if [ "$hard" -gt 0 ] && [ "$size" -gt "$hard" ]; then
            fail "release gz $size bytes exceeds hard cap $hard bytes"
        elif [ "$soft" -gt 0 ] && [ "$size" -gt "$soft" ]; then
            echo "size-budget: warning: release gz $size bytes exceeds soft cap $soft bytes" >&2
            emit "size: release-gz size=$size soft=$soft hard=$hard warning"
        else
            emit "size: release-gz size=$size soft=$soft hard=$hard ok"
        fi
    fi
fi

if [ "$errors" -ne 0 ]; then
    echo "size-budget: $errors problem(s) found" >&2
    exit 1
fi
echo "size-budget: ok"
