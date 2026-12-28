#!/bin/sh
# build-standalone.sh — compile the current checkout into one standalone binary.
#
# Uses the same manifest-driven native/notices/module staging helpers as
# build-release.sh, but compiles with an existing jsrex runtime instead of
# building the Rust workspace.
set -eu
umask 022

PROG=build-standalone
CALLER_PWD=$(pwd)
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd -P)
JSREX_ROOT=${JSREX_ROOT:-$(CDPATH= cd -- "$ROOT/../.." && pwd -P)}
DOMINUX_STAGE_LIBRARY=1 . "$SCRIPT_DIR/build-release.sh"

JSREX=${JSREX:-jsrex}
OUT=${OUT:-$ROOT/dist/standalone}
VERSION=
FEATURES=${DOMINUX_FEATURES:-}
ALL_MODULES=0
NO_NETWORK=0
STRIP=1
MODULES_DIR=${MODULES_DIR:-}

usage() {
    cat <<'EOF'
usage: scripts/build-standalone.sh [options]

  --version V        version stamped into the tree (default: src/version.js)
  --out DIR          output directory (default: dist/standalone)
  --jsrex PATH       jsrex compiler binary (default: $JSREX or jsrex on PATH)
  --features LIST    native features to stage (default: wayland popup audio bt icon)
  --all-modules      stage every rt: module instead of only the ones dominux imports
  --no-network       verify pinned vendor sources offline and set CARGO_NET_OFFLINE
  --modules-dir DIR  prebuilt jsrex modules directory (default: next to the jsrex binary)
  --no-strip         keep debug symbols (larger binary)
  -h, --help         this text

environment:
  JSREX              jsrex compiler binary
  JSREX_ROOT         jsrex source root (default: two levels above this repo)
  OUT                output directory
  MODULES_DIR        prebuilt jsrex modules directory
  DOMINUX_FEATURES   default native feature list
  SOURCE_DATE_EPOCH  override the build timestamp (integer seconds)
  JREX_BUILD_ID      build id recorded in an empty modules manifest
  CARGO_NET_OFFLINE  set to true by --no-network
EOF
}

while [ $# -gt 0 ]; do
    case $1 in
        --version)
            [ $# -ge 2 ] || die "--version needs a value"
            VERSION=$2
            shift 2
            ;;
        --version=*) VERSION=${1#--version=}; shift ;;
        --out)
            [ $# -ge 2 ] || die "--out needs a value"
            OUT=$2
            shift 2
            ;;
        --out=*) OUT=${1#--out=}; shift ;;
        --jsrex)
            [ $# -ge 2 ] || die "--jsrex needs a value"
            JSREX=$2
            shift 2
            ;;
        --jsrex=*) JSREX=${1#--jsrex=}; shift ;;
        --features)
            [ $# -ge 2 ] || die "--features needs a value"
            FEATURES=$2
            shift 2
            ;;
        --features=*) FEATURES=${1#--features=}; shift ;;
        --all-modules)
            ALL_MODULES=1
            shift
            ;;
        --no-network)
            NO_NETWORK=1
            shift
            ;;
        --modules-dir)
            [ $# -ge 2 ] || die "--modules-dir needs a value"
            MODULES_DIR=$2
            shift 2
            ;;
        --modules-dir=*) MODULES_DIR=${1#--modules-dir=}; shift ;;
        --no-strip)
            STRIP=0
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            die "unknown argument: $1"
            ;;
    esac
done

FEATURES=$(printf '%s' "$FEATURES" | tr ',' ' ')
if [ -z "$(printf '%s' "$FEATURES" | tr -d ' ')" ]; then
    FEATURES="wayland popup audio bt icon"
fi
FEATURES=$(printf '%s' "$FEATURES" | tr -s ' ')
export DOMINUX_FEATURES="$FEATURES"

if [ -z "$VERSION" ]; then
    VERSION=$(sed -n "s/^export const VERSION = '\([^']*\)'.*/\1/p" "$ROOT/src/version.js" | sed -n '1p')
fi
[ -n "$VERSION" ] || die "cannot determine version (pass --version)"
case $VERSION in
    *[!0-9A-Za-z._+-]*) die "version contains unsafe characters: $VERSION" ;;
esac

if [ -n "${SOURCE_DATE_EPOCH:-}" ]; then
    sde=$SOURCE_DATE_EPOCH
else
    sde=$(git -C "$ROOT" log -1 --format=%ct 2>/dev/null || printf '0')
fi
case $sde in
    ''|*[!0-9]*) die "SOURCE_DATE_EPOCH must be an integer number of seconds" ;;
esac
export SOURCE_DATE_EPOCH="$sde"
export LC_ALL=C

case $OUT in
    /*) ;;
    *) OUT=$CALLER_PWD/$OUT ;;
esac
mkdir -p "$OUT" "$OUT/bin"
OUT=$(CDPATH= cd -- "$OUT" && pwd -P)
TREE=$OUT/.tree
AUDIT_LOG=$OUT/audit.log
: >"$AUDIT_LOG"

command -v jq >/dev/null 2>&1 || die "jq is required to read native/libs.manifest"
[ -f "$ROOT/native/libs.manifest" ] || die "missing native/libs.manifest"
validate_features "$ROOT/native/libs.manifest"
command -v strip >/dev/null 2>&1 || [ "$STRIP" -eq 0 ] || die "strip is not installed (pass --no-strip)"

if [ -x "$JSREX" ]; then
    JSREX_BIN=$JSREX
else
    JSREX_BIN=$(command -v "$JSREX" 2>/dev/null || true)
fi
[ -n "$JSREX_BIN" ] && [ -x "$JSREX_BIN" ] || die "jsrex compiler not found: $JSREX"
JSREX_REAL=$(readlink -f "$JSREX_BIN" 2>/dev/null || printf '%s' "$JSREX_BIN")

if [ -n "$MODULES_DIR" ]; then
    case $MODULES_DIR in
        /*) ;;
        *) MODULES_DIR=$CALLER_PWD/$MODULES_DIR ;;
    esac
fi

audit "dominux standalone audit"
audit "========================"
audit "repo:             $ROOT"
audit "jsrex root:       $JSREX_ROOT"
audit "jsrex:            $JSREX_REAL"
audit "version:          $VERSION"
audit "out:              $OUT"
audit "features:         $FEATURES"
audit "all-modules:      $ALL_MODULES"
audit "no-network:       $NO_NETWORK"
audit "sourceDateEpoch:  $sde"

if [ "$NO_NETWORK" -eq 1 ]; then
    export CARGO_NET_OFFLINE=true
    run sh "$ROOT/scripts/vendor.sh" --verify --offline
else
    run sh "$ROOT/scripts/vendor.sh" --verify
fi

modules_src=
if [ -n "$MODULES_DIR" ]; then
    [ -f "$MODULES_DIR/modules.manifest" ] || die "modules dir has no modules.manifest: $MODULES_DIR"
    modules_src=$MODULES_DIR
else
    candidate=$(dirname "$JSREX_REAL")/modules
    if [ -f "$candidate/modules.manifest" ]; then
        modules_src=$candidate
    else
        for candidate in "$JSREX_ROOT/target/release/modules" "$JSREX_ROOT/target/debug/modules"; do
            if [ -f "$candidate/modules.manifest" ]; then
                modules_src=$candidate
                break
            fi
        done
    fi
fi

run rm -rf "$TREE"
run mkdir -p "$TREE/contrib" "$TREE/native/vendor" "$TREE/jsrex" "$TREE/modules"
run cp -a "$ROOT/src" "$ROOT/tools" "$ROOT/scripts" "$ROOT/systemd" "$TREE/"
run cp -a "$ROOT/contrib/theme" "$ROOT/contrib/wallpaper" "$ROOT/contrib/apps" "$ROOT/contrib/bundle" "$TREE/contrib/"

stamp_version() {
    file=$1
    tmp=$file.stamp
    sed "s/^export const VERSION = '.*'/export const VERSION = '$VERSION'/" "$file" >"$tmp" || die "cannot stamp $file"
    mv -f "$tmp" "$file"
}
stamp_version "$TREE/src/version.js"
audit "version:          embedded $VERSION"

stage_native_libraries "$TREE" "$ROOT/native/libs.manifest"
stage_release_docs "$TREE"

if [ -n "$modules_src" ]; then
    stage_modules_from "$modules_src" "$TREE/modules" "$ROOT" "$JSREX_ROOT" "$ALL_MODULES"
    module_count=$(grep -c '^rt:' "$TREE/modules/modules.manifest" || true)
    audit "modules:          $module_count staged from $modules_src"
else
    build_id=${JREX_BUILD_ID:-}
    if [ -z "$build_id" ]; then
        case $JSREX_REAL in
            */target/debug/*) build_id=dev ;;
            *) build_id=$(git -C "$JSREX_ROOT" rev-parse --short HEAD 2>/dev/null || printf dev) ;;
        esac
    fi
    {
        printf '# jsrex modules v1\n'
        printf 'build %s\n' "$build_id"
    } >"$TREE/modules/modules.manifest"
    audit "modules:          0 staged (no prebuilt modules directory found)"
    printf '%s\n' "build-standalone: warning: no jsrex modules directory found; staging an empty manifest" >&2
fi

run sh "$ROOT/scripts/audit-native.sh" --dir "$TREE/native" --log "$AUDIT_LOG"
run sh "$ROOT/scripts/license-check.sh" --stage "$TREE" --log "$AUDIT_LOG"
run sh "$ROOT/scripts/size-budget.sh" --dir "$TREE/native" --log "$AUDIT_LOG"

COMPILER=$OUT/.jsrex-compiler
run install -m 0755 "$JSREX_BIN" "$COMPILER"
if [ "$STRIP" -eq 1 ]; then
    run strip -s "$COMPILER"
fi
run "$COMPILER" compile "$TREE/scripts/standalone.js" --out "$OUT/bin/dominux" --root "$TREE"
run chmod 0755 "$OUT/bin/dominux"
module_err=$OUT/.module-load.err
if ! JSREX_MODULES="$TREE/modules" "$OUT/bin/dominux" version </dev/null >/dev/null 2>"$module_err"; then
    die "compiled artifact failed to start with staged modules: $(sed -n '1p' "$module_err")"
fi
if grep -q 'jsrex module skipped' "$module_err"; then
    die "compiled artifact skipped staged modules: $(sed -n '1p' "$module_err")"
fi
rm -f "$module_err"
run rm -f "$COMPILER"
run rm -rf "$TREE"

artifact_size=$(stat -c %s "$OUT/bin/dominux")
artifact_hash=$(sha256sum "$OUT/bin/dominux" | awk '{print $1}')
audit "binary:           $OUT/bin/dominux"
audit "binary size:      $artifact_size bytes"
audit "binary sha256:    $artifact_hash"
audit "reproduce with: SOURCE_DATE_EPOCH=$sde sh scripts/build-standalone.sh"
