#!/bin/sh
# build-release.sh — reproducible, checksummed dominux release pipeline.
#
# Every command is traced into <out>/build.log, the decisions and hashes are
# written to <out>/audit.log. The release artifact is one compiled executable:
# the runtime, the CLI, the server and every asset are inside it, so there is no
# tree to assemble and nothing to extract before running it.
set -eu
umask 022

PROG=${PROG:-build-release}
CALLER_PWD=$(pwd)
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd -P)
JSREX_ROOT=${JSREX_ROOT:-$(CDPATH= cd -- "$ROOT/../.." && pwd -P)}
CARGO=${CARGO:-cargo}

die() {
    echo "$PROG: $*" >&2
    exit 1
}

usage() {
    cat <<'EOF'
usage: scripts/build-release.sh [options]

  --version V       release version (default: src/version.js)
  --arch A          target arch label (default: x86_64; must match the host)
  --out DIR         output directory (default: dist/release)
  --rig             also build a bootable kernel + initramfs tarball alongside
  --no-runtime      accepted for compatibility; the artifact never ships jsrex
  --sign            sign the binary and SHA256SUMS with minisign (fail closed)
  --features LIST   native features to build/stage (default: wayland popup audio bt icon)
  --all-modules     stage every rt: module instead of only the ones dominux imports
  --no-network      verify pinned vendor sources offline and set CARGO_NET_OFFLINE
  --no-strip        keep debug symbols (larger, less reproducible binary)
  --allow-dirty     build from a dirty git tree
  -h, --help        this text

environment:
  SOURCE_DATE_EPOCH         override the commit timestamp (integer seconds)
  DOMINUX_FEATURES          default native feature list (--features overrides)
  DOMINUX_MINISIGN_KEY      secret key path used by --sign (never copied)
  DOMINUX_RELEASE_NOTES     notes string for latest.json
  DOMINUX_RELEASE_REPO      GitHub owner/repo for artifact URLs (default: hakt0r/dominux)
  DOMINUX_KERNEL_SHA256     kernel tarball SHA-256 for a cold --rig build
  DOMINUX_REBUILD_SHADERS   set to 1 to regenerate src/backend/vk/spirv.js
  JSREX_ROOT                jsrex source root (default: two levels above this repo)
  CARGO                     cargo command (default: cargo)
EOF
}

audit() {
    if [ -n "${AUDIT_LOG:-}" ]; then
        printf '%s\n' "$*" >>"$AUDIT_LOG"
    fi
    printf '%s\n' "$*"
}

run() {
    audit "RUN: $*"
    "$@"
}

feature_selected() {
    case " $FEATURES " in
        *" $1 "*) return 0 ;;
    esac
    return 1
}

find_native_lib() {
    dir=$1
    name=$2
    aliases=$3
    for cand in $name $(printf '%s' "$aliases" | tr ',' ' '); do
        if [ -f "$dir/$cand" ] || [ -L "$dir/$cand" ]; then
            printf '%s\n' "$dir/$cand"
            return 0
        fi
    done
    return 1
}

validate_features() {
    manifest=$1
    [ -f "$manifest" ] || die "missing $manifest"
    available=$(jq -r '.libraries[] | select(.feature != "shim") | .feature' "$manifest" | sort -u | tr '\n' ' ')
    for feature in $FEATURES; do
        case " $available " in
            *" $feature "*) ;;
            *) die "unknown native feature '$feature' (available: $(printf '%s' "$available" | sed 's/ $//'))" ;;
        esac
    done
}

strip_js_comments() {
    file=$1
    awk '
        BEGIN { in_block = 0 }
        {
            line = $0
            out = ""
            while (length(line) > 0) {
                if (in_block) {
                    at = index(line, "*/")
                    if (at == 0) { line = ""; break }
                    line = substr(line, at + 2)
                    in_block = 0
                    continue
                }
                at_line = index(line, "//")
                at_block = index(line, "/*")
                if (at_block > 0 && (at_line == 0 || at_block < at_line)) {
                    out = out substr(line, 1, at_block - 1)
                    line = substr(line, at_block + 2)
                    in_block = 1
                    continue
                }
                if (at_line > 0) {
                    out = out substr(line, 1, at_line - 1)
                    line = ""
                    break
                }
                out = out line
                line = ""
            }
            print out
        }
    ' "$file"
}

import_specifiers() {
    file=$1
    strip_js_comments "$file" | tr '\n' ' ' | \
        grep -oE "(from|import)[[:space:]]*\(?[[:space:]]*['\"][^'\"]+['\"]" 2>/dev/null | \
        sed -E "s/.*['\"]([^'\"]+)['\"]/\1/" || true
}

normalize_path() {
    printf '%s\n' "$1" | awk -F/ '
        {
            n = 0
            for (i = 1; i <= NF; i++) {
                if ($i == "" || $i == ".") continue
                if ($i == "..") { if (n > 0) n--; continue }
                parts[++n] = $i
            }
            out = ""
            for (i = 1; i <= n; i++) out = out (i > 1 ? "/" : "") parts[i]
            print out
        }'
}

runtime_file_for() {
    spec=$1
    jsroot=$2
    case $spec in
        rt:ui/webview) rel=js/rt/ui/webview_window.js ;;
        rt:ui/gpui) rel=js/rt/ui/gpui.js ;;
        rt:*)
            rest=${spec#rt:}
            case $rest in
                *.js) rel="js/rt/$rest" ;;
                *) rel="js/rt/$rest.js" ;;
            esac
            ;;
        *) return 1 ;;
    esac
    if [ -f "$jsroot/$rel" ]; then
        printf '%s\n' "$rel"
        return 0
    fi
    return 1
}

collect_module_specs() {
    cms_root=$1
    cms_jsroot=$2
    cms_work=$(mktemp -d 2>/dev/null || mktemp -d -t dominux-specs)
    : >"$cms_work/queue"
    : >"$cms_work/seen_specs"
    : >"$cms_work/seen_files"
    : >"$cms_work/specs"
    for cms_dir in "$cms_root/src" "$cms_root/tools" "$cms_root/scripts" "$cms_root/contrib"; do
        [ -d "$cms_dir" ] || continue
        find "$cms_dir" -type f \( -name '*.js' -o -name '*.mjs' \) >"$cms_work/appfiles"
        while IFS= read -r cms_file; do
            [ -n "$cms_file" ] || continue
            if grep -q 'navigator\.gpu' "$cms_file" 2>/dev/null; then
                printf 'S rt:gpu\n' >>"$cms_work/queue"
            fi
            for cms_spec in $(import_specifiers "$cms_file"); do
                case $cms_spec in
                    rt:*) printf 'S %s\n' "$cms_spec" >>"$cms_work/queue" ;;
                esac
            done
        done <"$cms_work/appfiles"
    done
    cms_index=1
    while : ; do
        cms_line=$(sed -n "${cms_index}p" "$cms_work/queue")
        cms_index=$((cms_index + 1))
        [ -n "$cms_line" ] || break
        cms_kind=${cms_line%% *}
        cms_value=${cms_line#* }
        [ -n "$cms_value" ] || continue
        if [ "$cms_kind" = S ]; then
            if grep -Fxq "$cms_value" "$cms_work/seen_specs"; then continue; fi
            printf '%s\n' "$cms_value" >>"$cms_work/seen_specs"
            printf '%s\n' "$cms_value" >>"$cms_work/specs"
            if [ "$cms_value" = rt:ui/gpui ]; then
                printf 'S rt:gpui\n' >>"$cms_work/queue"
            fi
            if cms_rel=$(runtime_file_for "$cms_value" "$cms_jsroot"); then
                if ! grep -Fxq "$cms_rel" "$cms_work/seen_files"; then
                    printf 'F %s\n' "$cms_rel" >>"$cms_work/queue"
                fi
            fi
            continue
        fi
        if grep -Fxq "$cms_value" "$cms_work/seen_files"; then continue; fi
        printf '%s\n' "$cms_value" >>"$cms_work/seen_files"
        for cms_target in $(import_specifiers "$cms_jsroot/$cms_value"); do
            case $cms_target in
                rt:*) printf 'S %s\n' "$cms_target" >>"$cms_work/queue" ;;
                ./*|../*|/*)
                    cms_base=$(dirname "$cms_value")
                    case $cms_target in
                        /*) cms_cleaned=${cms_target#/} ;;
                        *) cms_cleaned="$cms_base/$cms_target" ;;
                    esac
                    cms_relnorm=$(normalize_path "$cms_cleaned")
                    if [ -f "$cms_jsroot/$cms_relnorm" ]; then
                        printf 'F %s\n' "$cms_relnorm" >>"$cms_work/queue"
                    fi
                    ;;
            esac
        done
    done
    sort -u "$cms_work/specs"
    rm -rf "$cms_work"
}

prune_modules() {
    dir=$1
    root=$2
    jsroot=$3
    all_modules=${4:-0}
    [ -f "$dir/modules.manifest" ] || return 0
    spec_work=$(mktemp -d 2>/dev/null || mktemp -d -t dominux-modules)
    if [ "$all_modules" -eq 1 ]; then
        awk '$1 ~ /^rt:/ { print $1 }' "$dir/modules.manifest" | sort -u >"$spec_work/specs"
    else
        collect_module_specs "$root" "$jsroot" >"$spec_work/specs"
        printf 'rt:web\n' >>"$spec_work/specs"
        sort -u "$spec_work/specs" -o "$spec_work/specs"
    fi
    awk -v specfile="$spec_work/specs" '
        BEGIN { while ((getline line < specfile) > 0) want[line] = 1 }
        { lines[++n] = $0 }
        END {
            for (i = 1; i <= n; i++) {
                split(lines[i], f, " ")
                if (f[1] ~ /^rt:/ && (f[1] in want)) keptspec[f[1]] = 1
            }
            for (i = 1; i <= n; i++) {
                split(lines[i], f, " ")
                if (lines[i] ~ /^#/ || lines[i] ~ /^build /) { print lines[i]; continue }
                if (f[1] == "package") {
                    ok = 1
                    for (j = 3; j <= length(f); j++) if (!(f[j] in keptspec)) ok = 0
                    if (ok) print lines[i]
                    continue
                }
                if (f[1] ~ /^rt:/ && (f[1] in keptspec)) print lines[i]
            }
        }' "$dir/modules.manifest" >"$dir/modules.manifest.pruned"
    mv -f "$dir/modules.manifest.pruned" "$dir/modules.manifest"
    for file in "$dir"/*; do
        [ -f "$file" ] || continue
        base=${file##*/}
        [ "$base" = modules.manifest ] && continue
        if ! awk -v file="$base" '$1 ~ /^rt:/ && $2 == file { found = 1 } END { exit found ? 0 : 1 }' "$dir/modules.manifest"; then
            rm -f "$file"
        fi
    done
    find "$dir" -name '*.debug' -delete
    rm -rf "$spec_work"
}

stage_modules_from() {
    src=$1
    dst=$2
    root=$3
    jsroot=$4
    all_modules=${5:-0}
    [ -f "$src/modules.manifest" ] || die "missing modules.manifest in $src"
    run rm -rf "$dst"
    run mkdir -p "$dst"
    run cp -a "$src/." "$dst/"
    prune_modules "$dst" "$root" "$jsroot" "$all_modules"
}

stage_native_libraries() {
    tree=$1
    manifest=$2
    entries=$(mktemp 2>/dev/null || mktemp -t dominux-libs)
    jq -r '.libraries[] | [.name, .feature, (.required|tostring), (.aliases|join(","))] | @tsv' \
        "$manifest" >"$entries" || { rm -f "$entries"; die "cannot read $manifest"; }
    TAB=$(printf '\t')
    staged_libs=
    run mkdir -p "$tree/native"
    while IFS="$TAB" read -r lib_name lib_feature lib_required lib_aliases; do
        [ -n "$lib_name" ] || continue
        if [ "$lib_feature" != shim ] && ! feature_selected "$lib_feature"; then
            audit "native:           $lib_name skipped (feature '$lib_feature' not selected)"
            continue
        fi
        if ! lib_src=$(find_native_lib "$ROOT/native" "$lib_name" "$lib_aliases"); then
            if [ "$lib_required" = true ]; then
                rm -f "$entries"
                die "required native library not built: $lib_name"
            fi
            audit "native:           $lib_name skipped (not built)"
            continue
        fi
        lib_real=$(readlink -f "$lib_src" 2>/dev/null || printf '%s' "$lib_src")
        if [ ! -f "$lib_real" ]; then
            rm -f "$entries"
            die "cannot resolve native library: $lib_src"
        fi
        lib_dest=$tree/native/$lib_name
        run install -m 0755 "$lib_real" "$lib_dest"
        if [ "$STRIP" -eq 1 ]; then
            run strip --strip-unneeded "$lib_dest"
        fi
        staged_libs="$staged_libs $lib_name"
        audit "native:           staged $lib_name ($lib_feature)"
    done <"$entries"
    rm -f "$entries"
    [ -n "$staged_libs" ] || die "no native libraries staged"
    run install -m 0644 "$manifest" "$tree/native/libs.manifest"
}

stage_release_docs() {
    tree=$1
    [ -f "$ROOT/THIRD_PARTY_NOTICES.md" ] || die "missing THIRD_PARTY_NOTICES.md"
    [ -f "$JSREX_ROOT/third-party-notices.md" ] || die "missing jsrex notices: $JSREX_ROOT/third-party-notices.md"
    run mkdir -p "$tree/native/vendor" "$tree/jsrex"
    run install -m 0644 "$ROOT/THIRD_PARTY_NOTICES.md" "$tree/THIRD_PARTY_NOTICES.md"
    if [ -f "$ROOT/native/vendor/manifest.json" ]; then
        run install -m 0644 "$ROOT/native/vendor/manifest.json" "$tree/native/vendor/manifest.json"
    fi
    if [ -d "$ROOT/native/vendor" ]; then
        for vendor_dir in "$ROOT"/native/vendor/*/; do
            [ -d "$vendor_dir" ] || continue
            vendor_base=${vendor_dir%/}
            vendor_base=${vendor_base##*/}
            for vendor_file in "$vendor_dir"LICENSE "$vendor_dir"LICENSE.* "$vendor_dir"NOTICE \
                "$vendor_dir"NOTICE.* "$vendor_dir"SOURCE "$vendor_dir"README.md; do
                [ -f "$vendor_file" ] || continue
                run mkdir -p "$tree/native/vendor/$vendor_base"
                run install -m 0644 "$vendor_file" "$tree/native/vendor/$vendor_base/${vendor_file##*/}"
            done
        done
    fi
    run install -m 0644 "$JSREX_ROOT/third-party-notices.md" "$tree/jsrex/third-party-notices.md"
    if [ -f "$JSREX_ROOT/LICENSE" ]; then
        run install -m 0644 "$JSREX_ROOT/LICENSE" "$tree/jsrex/LICENSE"
    fi
    run install -m 0644 "$ROOT/LICENSE" "$tree/LICENSE"
    if [ -f "$ROOT/README.md" ]; then
        run install -m 0644 "$ROOT/README.md" "$tree/README.md"
    fi
}

if [ "${DOMINUX_STAGE_LIBRARY:-0}" = "1" ]; then
    return 0 2>/dev/null || exit 0
fi

# The logging wrapper needs --out before the full parse, so scan once up front.
# The original "$@" is still intact here; the child re-runs this script with it.
out_pre=$ROOT/dist/release
prev=
for arg in "$@"; do
    if [ "$prev" = --out ]; then
        out_pre=$arg
        prev=
        continue
    fi
    case $arg in
        --out) prev=--out ;;
        --out=*) out_pre=${arg#--out=} ;;
        -h|--help) usage; exit 0 ;;
    esac
done
case $out_pre in
    /*) ;;
    *) out_pre=$CALLER_PWD/$out_pre ;;
esac
mkdir -p "$out_pre"
out_pre=$(CDPATH= cd -- "$out_pre" && pwd -P)

if [ "${DOMINUX_RELEASE_LOGGED:-0}" != "1" ]; then
    export DOMINUX_RELEASE_LOGGED=1
    BUILD_LOG=$out_pre/build.log
    : > "$BUILD_LOG"
    status=$out_pre/.release-status
    rm -f "$status"
    rc=0
    { sh "$0" "$@" || rc=$?; printf '%s\n' "$rc" > "$status"; } 2>&1 | tee -a "$BUILD_LOG"
    rc=$(cat "$status" 2>/dev/null || printf '1')
    rm -f "$status"
    exit "$rc"
fi

set -x
export LC_ALL=C

VERSION=
ARCH=x86_64
OUT=
RIG=0
WITH_RUNTIME=1
SIGN=0
STRIP=1
ALLOW_DIRTY=0
FEATURES=${DOMINUX_FEATURES:-}
ALL_MODULES=0
NO_NETWORK=0

while [ $# -gt 0 ]; do
    case $1 in
        --version)
            [ $# -ge 2 ] || die "--version needs a value"
            VERSION=$2
            shift 2
            ;;
        --version=*) VERSION=${1#--version=}; shift ;;
        --arch)
            [ $# -ge 2 ] || die "--arch needs a value"
            ARCH=$2
            shift 2
            ;;
        --arch=*) ARCH=${1#--arch=}; shift ;;
        --out)
            [ $# -ge 2 ] || die "--out needs a value"
            OUT=$2
            shift 2
            ;;
        --out=*) OUT=${1#--out=}; shift ;;
        --rig)
            RIG=1
            shift
            ;;
        --no-runtime)
            WITH_RUNTIME=0
            shift
            ;;
        --sign)
            SIGN=1
            shift
            ;;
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
        --no-strip)
            STRIP=0
            shift
            ;;
        --allow-dirty)
            ALLOW_DIRTY=1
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
[ -n "$ARCH" ] || die "--arch must not be empty"
case $ARCH in
    *[!0-9A-Za-z._-]*) die "arch contains unsafe characters: $ARCH" ;;
esac
host_arch=$(uname -m)
[ "$ARCH" = "$host_arch" ] || die "refusing to label a $host_arch binary as $ARCH (cross builds are not supported)"

if [ -z "$OUT" ]; then
    OUT=$ROOT/dist/release
else
    case $OUT in
        /*) ;;
        *) OUT=$CALLER_PWD/$OUT ;;
    esac
fi
mkdir -p "$OUT"
OUT=$(CDPATH= cd -- "$OUT" && pwd -P)

if [ "$SIGN" -eq 1 ]; then
    command -v minisign >/dev/null 2>&1 || die "--sign: minisign is not installed"
    [ -n "${DOMINUX_MINISIGN_KEY:-}" ] || die "--sign: DOMINUX_MINISIGN_KEY is not set"
    [ -f "$DOMINUX_MINISIGN_KEY" ] || die "--sign: key file not found: $DOMINUX_MINISIGN_KEY"
fi

command -v sha256sum >/dev/null 2>&1 || die "sha256sum is required"
command -v gzip >/dev/null 2>&1 || die "gzip is required"
command -v stat >/dev/null 2>&1 || die "stat is required"
command -v jq >/dev/null 2>&1 || die "jq is required to read native/libs.manifest"
[ -f "$ROOT/native/libs.manifest" ] || die "missing native/libs.manifest"
validate_features "$ROOT/native/libs.manifest"
if [ "$STRIP" -eq 1 ]; then
    command -v strip >/dev/null 2>&1 || die "strip is not installed (pass --no-strip)"
fi
if [ "$RIG" -eq 1 ]; then
    command -v tar >/dev/null 2>&1 || die "tar is required by --rig"
    tar --version | sed -n '1p' | grep -q 'GNU tar' || die "GNU tar is required for reproducible archives"
fi
[ -f "$JSREX_ROOT/Cargo.toml" ] || die "jsrex workspace not found: $JSREX_ROOT/Cargo.toml"
[ -f "$ROOT/scripts/standalone.js" ] || die "missing compile entry: $ROOT/scripts/standalone.js"

AUDIT_LOG=$OUT/audit.log
: > "$AUDIT_LOG"

json_escape() {
    printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/	/\\t/g' -e 's/\r/\\r/g'
}

stamp_version() {
    file=$1
    tmp=$file.stamp
    sed "s/^export const VERSION = '.*'/export const VERSION = '$VERSION'/" "$file" >"$tmp" || die "cannot stamp $file"
    mv -f "$tmp" "$file"
}

json_escape_multiline() {
    sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e ':a' -e 'N' -e '$!ba' -e 's/\n/\\n/g'
}

tool_version() {
    tool=$1
    shift
    if command -v "$tool" >/dev/null 2>&1; then
        output=$("$@" </dev/null 2>/dev/null | sed -n '1p') || output=
        printf '%s' "${output:-unknown}"
    else
        printf 'missing'
    fi
}

cargo_version=$(tool_version "$CARGO" "$CARGO" --version)
rustc_version=$(tool_version rustc rustc --version)
cc_version=$(tool_version cc cc --version)
ld_version=$(tool_version ld ld --version)
git_version=$(tool_version git git --version)
make_version=$(tool_version make make --version)
tar_version=$(tool_version tar tar --version)
gzip_version=$(tool_version gzip gzip --version)
strip_version=$(tool_version strip strip --version)
shell_version=$(tool_version sh sh -c 'printf "%s" "$0"')

audit "dominux release audit"
audit "====================="
audit "repo:             $ROOT"
audit "jsrex root:       $JSREX_ROOT"
audit "version:          $VERSION"
audit "arch:             $ARCH"
audit "out:              $OUT"
audit "rig:              $RIG"
audit "strip:            $STRIP"
audit "sign:             $SIGN"
audit "allow-dirty:      $ALLOW_DIRTY"
audit "features:         $FEATURES"
audit "all-modules:      $ALL_MODULES"
audit "no-network:       $NO_NETWORK"

git -C "$ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "not a git repository: $ROOT"
commit=$(git -C "$ROOT" rev-parse HEAD)
dirty=0
if [ -n "$(git -C "$ROOT" status --porcelain)" ]; then
    [ "$ALLOW_DIRTY" -eq 1 ] || die "git tree is dirty; commit the tree or pass --allow-dirty"
    dirty=1
fi

if [ -n "${SOURCE_DATE_EPOCH:-}" ]; then
    sde=$SOURCE_DATE_EPOCH
else
    sde=$(git -C "$ROOT" log -1 --format=%ct)
fi
case $sde in
    ''|*[!0-9]*) die "SOURCE_DATE_EPOCH must be an integer number of seconds" ;;
esac
export SOURCE_DATE_EPOCH="$sde"
built_at=$(date -u -d "@$sde" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -r "$sde" +%Y-%m-%dT%H:%M:%SZ)

jsrex_commit=$(git -C "$JSREX_ROOT" rev-parse --short HEAD 2>/dev/null || printf dev)
if [ -n "$(git -C "$JSREX_ROOT" status --porcelain 2>/dev/null)" ]; then
    jsrex_dirty=1
else
    jsrex_dirty=0
fi
build_id=${JREX_BUILD_ID:-$jsrex_commit}
export JREX_BUILD_ID="$build_id"

audit "commit:           $commit"
audit "dirty:            $dirty"
audit "jsrexCommit:      $jsrex_commit (dirty=$jsrex_dirty)"
audit "buildId:          $build_id"
audit "sourceDateEpoch:  $sde"
audit "builtAt:          $built_at"
audit "tools:"
audit "  cargo:  $cargo_version"
audit "  rustc:  $rustc_version"
audit "  cc:     $cc_version"
audit "  ld:     $ld_version"
audit "  git:    $git_version"
audit "  make:   $make_version"
audit "  tar:    $tar_version"
audit "  gzip:   $gzip_version"
audit "  strip:  $strip_version"
audit "  sh:     $shell_version"

shaders_state=prebuilt
if [ ! -f "$ROOT/src/backend/vk/spirv.js" ] || [ "${DOMINUX_REBUILD_SHADERS:-0}" = "1" ]; then
    run sh "$ROOT/scripts/build-shaders.sh"
    shaders_state=regenerated
fi
audit "shaders:          $shaders_state (src/backend/vk/spirv.js)"

if [ "$NO_NETWORK" -eq 1 ]; then
    export CARGO_NET_OFFLINE=true
    run sh "$ROOT/scripts/vendor.sh" --verify --offline
    run "$CARGO" metadata --format-version 1 --offline --locked --manifest-path "$JSREX_ROOT/Cargo.toml" >/dev/null || \
        die "--no-network: cargo dependencies are missing offline (run once online or vendor them)"
    run "$CARGO" build --release --offline --bin jsrex --manifest-path "$JSREX_ROOT/Cargo.toml" --locked
else
    run sh "$ROOT/scripts/vendor.sh" --verify
    run "$CARGO" build --release --bin jsrex --manifest-path "$JSREX_ROOT/Cargo.toml" --locked
fi

target_dir=${CARGO_TARGET_DIR:-$JSREX_ROOT/target}
JSREX_BIN=$target_dir/release/jsrex
[ -f "$JSREX_BIN" ] || die "cargo did not produce $JSREX_BIN"

MODULES_STAGE=$OUT/.modules
run rm -rf "$MODULES_STAGE"
run sh -c 'cd "$1" && JREX_BUILD_ID="$2" sh scripts/modules.sh release "$3"' sh "$JSREX_ROOT" "$build_id" "$MODULES_STAGE"
MODULES_DIR=$MODULES_STAGE/modules
[ -f "$MODULES_DIR/modules.manifest" ] || die "modules.sh did not produce modules.manifest"
module_count_all=$(grep -c '^rt:' "$MODULES_DIR/modules.manifest" || true)
if [ "$ALL_MODULES" -eq 0 ]; then
    prune_modules "$MODULES_DIR" "$ROOT" "$JSREX_ROOT" 0
fi
module_count=$(grep -c '^rt:' "$MODULES_DIR/modules.manifest" || true)
audit "modules:          $module_count of $module_count_all native modules (build $build_id)"

if [ "$STRIP" -eq 1 ]; then
    run make -C "$ROOT/native" FEATURES="$FEATURES"
else
    run make -C "$ROOT/native" FEATURES="$FEATURES" STRIP=
fi

NAME="dominux-$VERSION-linux-$ARCH"
ARTIFACT=$OUT/$NAME
COMPILE_TREE=$OUT/.compile-tree
run rm -rf "$COMPILE_TREE" "$ARTIFACT"
run mkdir -p "$COMPILE_TREE/contrib" "$COMPILE_TREE/native/vendor" "$COMPILE_TREE/jsrex"
run cp -a "$ROOT/src" "$ROOT/tools" "$ROOT/scripts" "$ROOT/systemd" "$COMPILE_TREE/"
run cp -a "$ROOT/contrib/theme" "$ROOT/contrib/wallpaper" "$ROOT/contrib/apps" "$ROOT/contrib/bundle" "$COMPILE_TREE/contrib/"
stamp_version "$COMPILE_TREE/src/version.js"
audit "version:          embedded $VERSION"

stage_native_libraries "$COMPILE_TREE" "$ROOT/native/libs.manifest"
stage_release_docs "$COMPILE_TREE"
run mkdir -p "$COMPILE_TREE/modules"
run cp -a "$MODULES_DIR/." "$COMPILE_TREE/modules/"
run find "$COMPILE_TREE/modules" -name '*.debug' -delete
run install -m 0755 "$JSREX_BIN" "$OUT/.jsrex-compiler"

run sh "$ROOT/scripts/audit-native.sh" --dir "$COMPILE_TREE/native" --log "$AUDIT_LOG"
run sh "$ROOT/scripts/license-check.sh" --stage "$COMPILE_TREE" --log "$AUDIT_LOG"
run sh "$ROOT/scripts/size-budget.sh" --dir "$COMPILE_TREE/native" --log "$AUDIT_LOG"

native_bytes=0
for native_file in "$COMPILE_TREE"/native/libdominux*.so*; do
    [ -f "$native_file" ] || continue
    case $native_file in
        *.so.1|*.so)
            native_file_size=$(stat -c %s "$native_file")
            native_bytes=$((native_bytes + native_file_size))
            ;;
    esac
done
modules_bytes=0
for module_file in "$COMPILE_TREE/modules"/*; do
    [ -f "$module_file" ] || continue
    case ${module_file##*/} in
        *.so)
            module_file_size=$(stat -c %s "$module_file")
            modules_bytes=$((modules_bytes + module_file_size))
            ;;
    esac
done

if [ "$STRIP" -eq 1 ]; then
    run strip -s "$OUT/.jsrex-compiler"
    audit "strip:            the runtime and native libraries are stripped"
else
    audit "strip:            skipped (--no-strip)"
fi

run "$OUT/.jsrex-compiler" compile "$COMPILE_TREE/scripts/standalone.js" --out "$ARTIFACT" --root "$COMPILE_TREE"
run chmod 0755 "$ARTIFACT"
[ -s "$ARTIFACT" ] || die "compile did not produce $ARTIFACT"
module_err=$OUT/.module-load.err
if ! JSREX_MODULES="$COMPILE_TREE/modules" "$ARTIFACT" version </dev/null >/dev/null 2>"$module_err"; then
    die "compiled artifact failed to start with staged modules: $(sed -n '1p' "$module_err")"
fi
if grep -q 'jsrex module skipped' "$module_err"; then
    die "compiled artifact skipped staged modules: $(sed -n '1p' "$module_err")"
fi
rm -f "$module_err"
embedded=$(JSREX_MODULES="$COMPILE_TREE/modules" "$ARTIFACT" version </dev/null 2>/dev/null | sed -n '1p')
[ "$embedded" = "$VERSION" ] || die "artifact reports '$embedded', expected '$VERSION'"
run rm -rf "$COMPILE_TREE" "$OUT/.jsrex-compiler" "$MODULES_STAGE"
artifact_raw_size=$(stat -c %s "$ARTIFACT")

RIG_TARBALL=
if [ "$RIG" -eq 1 ]; then
    run mkdir -p "$OUT/$NAME-rig/bin" "$OUT/$NAME-rig/boot"
    run install -m 0755 "$ARTIFACT" "$OUT/$NAME-rig/bin/dominux"
    if [ -n "${DOMINUX_KERNEL_SHA256:-}" ]; then
        run sh "$ROOT/scripts/build-kernel.sh" --sha256 "$DOMINUX_KERNEL_SHA256" --out "$ROOT/kernel/out"
    else
        run sh "$ROOT/scripts/build-kernel.sh" --out "$ROOT/kernel/out"
    fi
    run install -m 0644 "$ROOT/kernel/out/bzImage" "$OUT/$NAME-rig/boot/bzImage"
    run sh "$ROOT/scripts/make-initramfs.sh" --jsrex "$JSREX_BIN" --out "$OUT/$NAME-rig/boot/initramfs.cpio.gz"
    RIG_TARBALL=$OUT/$NAME-rig.tar.gz
    run rm -f "$RIG_TARBALL"
    tar -C "$OUT" --sort=name --mtime="@$sde" --owner=0 --group=0 --numeric-owner --format=gnu -cf - "$NAME-rig" | gzip -9n > "$RIG_TARBALL"
    [ -s "$RIG_TARBALL" ] || die "failed to create $RIG_TARBALL"
    kernel_sidecar=
    for sidecar in "$ROOT"/kernel/cache/*.tar.xz.sha256; do
        [ -f "$sidecar" ] || continue
        kernel_sidecar=$sidecar
        break
    done
    if [ -n "$kernel_sidecar" ]; then
        audit "kernel source:    $(sed -n '1p' "$kernel_sidecar") ($(basename "$kernel_sidecar"))"
    fi
fi

RELEASE=$ARTIFACT.gz
run rm -f "$RELEASE"
audit "RUN: gzip -9n -c $ARTIFACT > $RELEASE"
gzip -9n -c "$ARTIFACT" > "$RELEASE"
run rm -f "$ARTIFACT"
NAME=$NAME.gz
[ -s "$RELEASE" ] || die "failed to pack $RELEASE"
run sh "$ROOT/scripts/size-budget.sh" --release "$RELEASE" --log "$AUDIT_LOG"

artifact_digest_line=$(sha256sum "$RELEASE") || die "sha256sum failed: $RELEASE"
artifact_digest=${artifact_digest_line%% *}
artifact_size=$(stat -c %s "$RELEASE")
audit "size native=$native_bytes modules=$modules_bytes bundle=$artifact_raw_size binary=$artifact_size"

SUMS=$OUT/SHA256SUMS
printf '%s  %s\n' "$artifact_digest" "$NAME" > "$SUMS"
if [ -n "$RIG_TARBALL" ]; then
    printf '%s  %s\n' "$(sha256sum "$RIG_TARBALL" | awk '{print $1}')" "${RIG_TARBALL##*/}" >>"$SUMS"
fi

SIG_JSON=
if [ "$SIGN" -eq 1 ]; then
    audit "SIGN:             $RELEASE"
    run minisign -Sm "$RELEASE" -s "$DOMINUX_MINISIGN_KEY"
    run minisign -Sm "$SUMS" -s "$DOMINUX_MINISIGN_KEY"
    [ -f "$RELEASE.minisig" ] || die "--sign: minisign did not write $RELEASE.minisig"
    [ -f "$SUMS.minisig" ] || die "--sign: minisign did not write $SUMS.minisig"
    sig_escaped=$(json_escape_multiline < "$RELEASE.minisig")
    SIG_JSON=",\"minisign\":\"minisign\",\"sig\":\"$sig_escaped\""
else
    audit "sign:             skipped"
fi

LATEST=$OUT/latest.json
release_repo=${DOMINUX_RELEASE_REPO:-hakt0r/dominux}
url=https://github.com/$release_repo/releases/download/v$VERSION/$NAME
notes=${DOMINUX_RELEASE_NOTES:-dominux $VERSION ($ARCH), commit $commit}
printf '{"version":"%s","url":"%s","sha256":"%s","size":%s,"builtAt":"%s","commit":"%s","notes":"%s"%s}\n' \
    "$(json_escape "$VERSION")" "$(json_escape "$url")" "$artifact_digest" "$artifact_size" \
    "$built_at" "$commit" "$(json_escape "$notes")" "$SIG_JSON" > "$LATEST"

if command -v jq >/dev/null 2>&1; then
    jq -e . "$LATEST" >/dev/null || die "generated latest.json is not valid JSON"
fi

audit ""
audit "audit summary"
audit "-------------"
audit "version:          $VERSION"
audit "arch:             $ARCH"
audit "commit:           $commit (dirty=$dirty)"
audit "sourceDateEpoch:  $sde ($built_at)"
audit "binary:           $RELEASE"
audit "binary size:      $artifact_size bytes"
audit "binary sha256:    $artifact_digest"
audit "sha256sums:       $SUMS"
audit "latest:           $LATEST"
audit "artifact url:     $url"
audit "build log:        $OUT/build.log"
audit ""
audit "key commands:"
audit "  $CARGO build --release --bin jsrex --manifest-path $JSREX_ROOT/Cargo.toml --locked (JREX_BUILD_ID=$build_id)"
audit "  sh scripts/modules.sh release $OUT/.modules (JREX_BUILD_ID=$build_id)"
audit "  make -C $ROOT/native FEATURES=\"$FEATURES\" (STRIP=$STRIP)"
audit "  scripts/audit-native.sh --dir .compile-tree/native --log audit.log"
audit "  scripts/license-check.sh --stage .compile-tree --log audit.log"
audit "  scripts/size-budget.sh --dir .compile-tree/native --log audit.log"
audit "  scripts/size-budget.sh --release $RELEASE --log audit.log"
audit "  strip -s $OUT/.jsrex-compiler before compile (payload must stay appended) ($STRIP)"
audit "  $OUT/.jsrex-compiler compile scripts/standalone.js --out $ARTIFACT --root .compile-tree"
audit "  JSREX_MODULES=.compile-tree/modules $ARTIFACT version  # verifies staged modules load"
audit "  gzip -9n -c $ARTIFACT > $RELEASE"
if [ "$SIGN" -eq 1 ]; then
    audit "  minisign -Sm $RELEASE -s \$DOMINUX_MINISIGN_KEY"
    audit "  minisign -Sm $SUMS -s \$DOMINUX_MINISIGN_KEY"
fi
audit ""
audit "reproduce with: SOURCE_DATE_EPOCH=$sde sh scripts/build-release.sh"
audit "binary: $RELEASE"
