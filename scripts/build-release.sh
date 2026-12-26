#!/bin/sh
# build-release.sh — reproducible, checksummed dominux release pipeline.
#
# Every command is traced into <out>/build.log, the decisions and hashes are
# written to <out>/audit.log. The release artifact is one compiled executable:
# the runtime, the CLI, the server and every asset are inside it, so there is no
# tree to assemble and nothing to extract before running it.
set -eu
umask 022

CALLER_PWD=$(pwd)
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd -P)
JSREX_ROOT=${JSREX_ROOT:-$(CDPATH= cd -- "$ROOT/../.." && pwd -P)}
CARGO=${CARGO:-cargo}

die() {
    echo "build-release: $*" >&2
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
  --no-strip        keep debug symbols (larger, less reproducible binary)
  --allow-dirty     build from a dirty git tree
  -h, --help        this text

environment:
  SOURCE_DATE_EPOCH         override the commit timestamp (integer seconds)
  DOMINUX_MINISIGN_KEY      secret key path used by --sign (never copied)
  DOMINUX_RELEASE_NOTES     notes string for latest.json
  DOMINUX_KERNEL_SHA256     kernel tarball SHA-256 for a cold --rig build
  DOMINUX_REBUILD_SHADERS   set to 1 to regenerate src/backend/vk/spirv.js
  JSREX_ROOT                jsrex source root (default: two levels above this repo)
  CARGO                     cargo command (default: cargo)
EOF
}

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
if [ "$RIG" -eq 1 ]; then
    command -v tar >/dev/null 2>&1 || die "tar is required by --rig"
    tar --version | sed -n '1p' | grep -q 'GNU tar' || die "GNU tar is required for reproducible archives"
fi
[ -f "$JSREX_ROOT/Cargo.toml" ] || die "jsrex workspace not found: $JSREX_ROOT/Cargo.toml"
[ -f "$ROOT/scripts/standalone.js" ] || die "missing compile entry: $ROOT/scripts/standalone.js"

AUDIT_LOG=$OUT/audit.log
: > "$AUDIT_LOG"

audit() {
    printf '%s\n' "$*" >>"$AUDIT_LOG"
    printf '%s\n' "$*"
}

run() {
    audit "RUN: $*"
    "$@"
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

run "$CARGO" build --release --bin jsrex --manifest-path "$JSREX_ROOT/Cargo.toml" --locked

target_dir=${CARGO_TARGET_DIR:-$JSREX_ROOT/target}
JSREX_BIN=$target_dir/release/jsrex
[ -f "$JSREX_BIN" ] || die "cargo did not produce $JSREX_BIN"

MODULES_STAGE=$OUT/.modules
run rm -rf "$MODULES_STAGE"
run sh -c 'cd "$1" && JREX_BUILD_ID="$2" sh scripts/modules.sh release "$3"' sh "$JSREX_ROOT" "$build_id" "$MODULES_STAGE"
MODULES_DIR=$MODULES_STAGE/modules
[ -f "$MODULES_DIR/modules.manifest" ] || die "modules.sh did not produce modules.manifest"
module_count=$(grep -c '^rt:' "$MODULES_DIR/modules.manifest" || true)
audit "modules:          $module_count native modules (build $build_id)"

run make -C "$ROOT/native"

shim_src=$ROOT/native/libdominux.so.1
[ -f "$shim_src" ] || shim_src=$ROOT/native/libdominux.so
[ -f "$shim_src" ] || die "native shim not built: $ROOT/native/libdominux.so.1"
shim_real=$(readlink -f "$shim_src" 2>/dev/null || printf '%s' "$shim_src")
[ -f "$shim_real" ] || die "cannot resolve native shim: $shim_src"
wl_src=$ROOT/native/libdominux-wl.so.1
[ -f "$wl_src" ] || die "wayland host not built: $ROOT/native/libdominux-wl.so.1"
wl_real=$(readlink -f "$wl_src" 2>/dev/null || printf '%s' "$wl_src")
[ -f "$wl_real" ] || die "cannot resolve wayland host: $wl_src"

NAME="dominux-$VERSION-linux-$ARCH"
ARTIFACT=$OUT/$NAME
COMPILE_TREE=$OUT/.compile-tree
run rm -rf "$COMPILE_TREE" "$ARTIFACT"
run mkdir -p "$COMPILE_TREE/contrib" "$COMPILE_TREE/native"
run cp -a "$ROOT/src" "$ROOT/tools" "$ROOT/scripts" "$ROOT/systemd" "$COMPILE_TREE/"
run cp -a "$ROOT/contrib/theme" "$ROOT/contrib/wallpaper" "$ROOT/contrib/apps" "$ROOT/contrib/bundle" "$COMPILE_TREE/contrib/"
stamp_version "$COMPILE_TREE/src/version.js"
audit "version:          embedded $VERSION"
run install -m 0755 "$shim_real" "$COMPILE_TREE/native/libdominux.so.1"
run install -m 0755 "$wl_real" "$COMPILE_TREE/native/libdominux-wl.so.1"
run cp -a "$ROOT/LICENSE" "$ROOT/README.md" "$COMPILE_TREE/"
run mkdir -p "$COMPILE_TREE/modules"
run cp -a "$MODULES_DIR/." "$COMPILE_TREE/modules/"
run find "$COMPILE_TREE/modules" -name '*.debug' -delete
run install -m 0755 "$JSREX_BIN" "$OUT/.jsrex-compiler"

if [ "$STRIP" -eq 1 ]; then
    command -v strip >/dev/null 2>&1 || die "strip is not installed (pass --no-strip)"
    run strip -s "$OUT/.jsrex-compiler"
    audit "strip:            the runtime is stripped before the app is appended"
else
    audit "strip:            skipped (--no-strip)"
fi

run "$OUT/.jsrex-compiler" compile "$COMPILE_TREE/scripts/standalone.js" --out "$ARTIFACT" --root "$COMPILE_TREE"
run chmod 0755 "$ARTIFACT"
run rm -rf "$COMPILE_TREE" "$OUT/.jsrex-compiler" "$MODULES_STAGE"
[ -s "$ARTIFACT" ] || die "compile did not produce $ARTIFACT"
embedded=$("$ARTIFACT" version </dev/null 2>/dev/null | sed -n '1p')
[ "$embedded" = "$VERSION" ] || die "artifact reports '$embedded', expected '$VERSION'"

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

artifact_digest_line=$(sha256sum "$RELEASE") || die "sha256sum failed: $RELEASE"
artifact_digest=${artifact_digest_line%% *}
artifact_size=$(stat -c %s "$RELEASE")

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
url=https://dominux.hktr.de/releases/$NAME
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
audit "build log:        $OUT/build.log"
audit ""
audit "key commands:"
audit "  $CARGO build --release --bin jsrex --manifest-path $JSREX_ROOT/Cargo.toml --locked (JREX_BUILD_ID=$build_id)"
audit "  sh scripts/modules.sh release $OUT/.modules (JREX_BUILD_ID=$build_id)"
audit "  make -C $ROOT/native"
audit "  strip -s $OUT/.jsrex-compiler before compile (payload must stay appended) ($STRIP)"
audit "  $OUT/.jsrex-compiler compile scripts/standalone.js --out $ARTIFACT --root .compile-tree"
audit "  gzip -9n -c $ARTIFACT > $RELEASE"
if [ "$SIGN" -eq 1 ]; then
    audit "  minisign -Sm $RELEASE -s \$DOMINUX_MINISIGN_KEY"
    audit "  minisign -Sm $SUMS -s \$DOMINUX_MINISIGN_KEY"
fi
audit ""
audit "reproduce with: SOURCE_DATE_EPOCH=$sde sh scripts/build-release.sh"
audit "binary: $RELEASE"
