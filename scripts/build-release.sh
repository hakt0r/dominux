#!/bin/sh
# build-release.sh — reproducible, checksummed dominux release pipeline.
#
# Every command is traced into <out>/build.log, the decisions and hashes are
# written to <out>/audit.log, and the tarball is assembled with fixed mtimes,
# ownership and a sorted member list so two runs over the same tree produce the
# same SHA-256.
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
  --rig             also build the kernel and initramfs via the existing scripts
  --no-runtime      omit bin/jsrex (the standalone CLI/server do not need it)
  --sign            sign the tarball and SHA256SUMS with minisign (fail closed)
  --no-strip        keep debug symbols (larger, less reproducible tarball)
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

command -v tar >/dev/null 2>&1 || die "tar is required"
command -v gzip >/dev/null 2>&1 || die "gzip is required"
command -v sha256sum >/dev/null 2>&1 || die "sha256sum is required"
command -v stat >/dev/null 2>&1 || die "stat is required"
tar --version | sed -n '1p' | grep -q 'GNU tar' || die "GNU tar is required for reproducible archives"
gzip --version | sed -n '1p' | grep -q 'gzip' || die "gzip is required for reproducible archives"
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

audit "commit:           $commit"
audit "dirty:            $dirty"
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

run make -C "$ROOT/native"

shim_src=$ROOT/native/libdominux.so.1
[ -f "$shim_src" ] || shim_src=$ROOT/native/libdominux.so
[ -f "$shim_src" ] || die "native shim not built: $ROOT/native/libdominux.so.1"
shim_real=$(readlink -f "$shim_src" 2>/dev/null || printf '%s' "$shim_src")
[ -f "$shim_real" ] || die "cannot resolve native shim: $shim_src"

NAME="dominux-$VERSION-linux-$ARCH"
STAGE=$OUT/$NAME
run rm -rf "$STAGE"
run mkdir -p "$STAGE/bin" "$STAGE/lib" "$STAGE/share/dominux"
run install -m 0755 "$JSREX_BIN" "$STAGE/bin/jsrex"
run install -m 0755 "$shim_real" "$STAGE/lib/libdominux.so.1"
run ln -s libdominux.so.1 "$STAGE/lib/libdominux.so"

if [ "$STRIP" -eq 1 ]; then
    command -v strip >/dev/null 2>&1 || die "strip is not installed (pass --no-strip)"
    run strip -s "$STAGE/bin/jsrex"
    run strip -s "$STAGE/lib/libdominux.so.1"
else
    audit "strip:            skipped (--no-strip)"
fi

COMPILE_TREE=$OUT/.compile-tree
run rm -rf "$COMPILE_TREE"
run mkdir -p "$COMPILE_TREE/contrib"
run cp -a "$ROOT/src" "$ROOT/tools" "$ROOT/scripts" "$ROOT/systemd" "$COMPILE_TREE/"
run cp -a "$ROOT/contrib/theme" "$ROOT/contrib/wallpaper" "$ROOT/contrib/apps" "$COMPILE_TREE/contrib/"
run cp -a "$ROOT/LICENSE" "$ROOT/README.md" "$COMPILE_TREE/"
run "$STAGE/bin/jsrex" compile "$COMPILE_TREE/scripts/standalone.js" --out "$STAGE/bin/dominux" --root "$COMPILE_TREE"
run "$STAGE/bin/jsrex" compile "$COMPILE_TREE/src/main.js" --out "$STAGE/bin/dominux-server" --root "$COMPILE_TREE"
run chmod 0755 "$STAGE/bin/dominux" "$STAGE/bin/dominux-server"
if [ "$RIG" -eq 1 ]; then WITH_RUNTIME=1; fi
if [ "$WITH_RUNTIME" -eq 0 ]; then
    run rm -f "$STAGE/bin/jsrex"
    audit "runtime:          omitted (--no-runtime)"
fi

audit "COPY: src scripts tools systemd docs contrib -> share/dominux (excluding build junk)"
audit "RUN: tar -C $ROOT -cf - --exclude=... src scripts tools systemd docs contrib | tar -C $STAGE/share/dominux -xf -"
( cd "$ROOT" && tar -cf - \
    --exclude='*/__pycache__' \
    --exclude='*/__pycache__/*' \
    --exclude='*.pyc' \
    --exclude='*.log' \
    src scripts tools systemd docs contrib ) | tar -C "$STAGE/share/dominux" -xf -

run install -m 0644 "$ROOT/LICENSE" "$STAGE/share/dominux/LICENSE"
run install -m 0644 "$ROOT/README.md" "$STAGE/share/dominux/README.md"

if [ "$WITH_RUNTIME" -eq 1 ]; then
    RUNTIME_NOTE='- runtime:  bin/jsrex (used by the initramfs rig)'
else
    RUNTIME_NOTE='- runtime:  omitted (standalone CLI/server only)'
fi

cat > "$STAGE/README.md" <<EOF
# dominux $VERSION

Vulkan-only X11 server for Linux, packaged for $ARCH.

- version:  $VERSION
- arch:     $ARCH
- commit:   $commit
- built:    $built_at
- launcher: bin/dominux (standalone)
- server:   bin/dominux-server (standalone)
$RUNTIME_NOTE
- shim:     lib/libdominux.so.1
- sources:  share/dominux/
- docs:     share/dominux/docs/RELEASE.md

Verify with SHA256SUMS and share/dominux/manifest.json.
EOF

BOOT_JSON='[]'
if [ "$RIG" -eq 1 ]; then
    run mkdir -p "$STAGE/boot"
    if [ -n "${DOMINUX_KERNEL_SHA256:-}" ]; then
        run sh "$ROOT/scripts/build-kernel.sh" --sha256 "$DOMINUX_KERNEL_SHA256" --out "$ROOT/kernel/out"
    else
        run sh "$ROOT/scripts/build-kernel.sh" --out "$ROOT/kernel/out"
    fi
    run install -m 0644 "$ROOT/kernel/out/bzImage" "$STAGE/boot/bzImage"
    run sh "$ROOT/scripts/make-initramfs.sh" --jsrex "$STAGE/bin/jsrex" --out "$STAGE/boot/initramfs.cpio.gz"
    BOOT_JSON='["boot/bzImage", "boot/initramfs.cpio.gz"]'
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

FILES_LIST=$OUT/.release-files
( cd "$STAGE" && find . \( -type f -o -type l \) -print | LC_ALL=C sort ) > "$FILES_LIST"

files_tmp=$OUT/.release-files.json
: > "$files_tmp"
first=1
while IFS= read -r rel; do
    rel=${rel#./}
    path=$STAGE/$rel
    digest_line=$(sha256sum "$path") || die "sha256sum failed: $rel"
    digest=${digest_line%% *}
    size=$(stat -L -c %s "$path") || die "stat failed: $rel"
    mode=$(stat -L -c %a "$path") || die "stat failed: $rel"
    case $mode in
        ???) mode=0$mode ;;
    esac
    if [ -L "$path" ]; then
        target=$(readlink "$path")
        entry=$(printf '{"path":"%s","sha256":"%s","mode":"%s","size":%s,"type":"symlink","target":"%s"}' \
            "$(json_escape "$rel")" "$digest" "$mode" "$size" "$(json_escape "$target")")
    else
        entry=$(printf '{"path":"%s","sha256":"%s","mode":"%s","size":%s}' \
            "$(json_escape "$rel")" "$digest" "$mode" "$size")
    fi
    if [ "$first" -eq 1 ]; then
        first=0
    else
        printf ',\n' >>"$files_tmp"
    fi
    printf '    %s' "$entry" >>"$files_tmp"
done < "$FILES_LIST"

manifest=$STAGE/share/dominux/manifest.json
{
    printf '{\n'
    printf '  "schema": 1,\n'
    printf '  "version": "%s",\n' "$(json_escape "$VERSION")"
    printf '  "arch": "%s",\n' "$(json_escape "$ARCH")"
    printf '  "commit": "%s",\n' "$commit"
    if [ "$dirty" -eq 1 ]; then
        printf '  "dirty": true,\n'
    else
        printf '  "dirty": false,\n'
    fi
    printf '  "sourceDateEpoch": %s,\n' "$sde"
    printf '  "builtAt": "%s",\n' "$built_at"
    printf '  "tools": {\n'
    printf '    "cargo": "%s",\n' "$(json_escape "$cargo_version")"
    printf '    "rustc": "%s",\n' "$(json_escape "$rustc_version")"
    printf '    "cc": "%s",\n' "$(json_escape "$cc_version")"
    printf '    "ld": "%s",\n' "$(json_escape "$ld_version")"
    printf '    "git": "%s",\n' "$(json_escape "$git_version")"
    printf '    "make": "%s",\n' "$(json_escape "$make_version")"
    printf '    "tar": "%s",\n' "$(json_escape "$tar_version")"
    printf '    "gzip": "%s",\n' "$(json_escape "$gzip_version")"
    printf '    "strip": "%s",\n' "$(json_escape "$strip_version")"
    printf '    "sh": "%s"\n' "$(json_escape "$shell_version")"
    printf '  },\n'
    printf '  "layout": {\n'
    printf '    "prefix": ".",\n'
    if [ "$WITH_RUNTIME" -eq 1 ]; then
        printf '    "bin": ["bin/dominux", "bin/dominux-server", "bin/jsrex"],\n'
    else
        printf '    "bin": ["bin/dominux", "bin/dominux-server"],\n'
    fi
    printf '    "lib": ["lib/libdominux.so", "lib/libdominux.so.1"],\n'
    printf '    "share": "share/dominux",\n'
    printf '    "manifest": "share/dominux/manifest.json",\n'
    printf '    "boot": %s,\n' "$BOOT_JSON"
    printf '    "readme": "README.md"\n'
    printf '  },\n'
    printf '  "files": [\n'
    cat "$files_tmp"
    printf '\n  ]\n'
    printf '}\n'
} > "$manifest"

if command -v jq >/dev/null 2>&1; then
    jq -e . "$manifest" >/dev/null || die "generated manifest is not valid JSON"
fi

TARBALL=$OUT/$NAME.tar.gz
run rm -f "$TARBALL"
audit "RUN: tar -C $OUT --sort=name --mtime=@$sde --owner=0 --group=0 --numeric-owner --format=gnu -cf - $NAME | gzip -9n > $TARBALL"
tar -C "$OUT" --sort=name --mtime="@$sde" --owner=0 --group=0 --numeric-owner --format=gnu -cf - "$NAME" | gzip -9n > "$TARBALL"
[ -s "$TARBALL" ] || die "failed to create $TARBALL"

tar_digest_line=$(sha256sum "$TARBALL") || die "sha256sum failed: $TARBALL"
tar_digest=${tar_digest_line%% *}
tar_size=$(stat -c %s "$TARBALL")

( cd "$STAGE" && find . \( -type f -o -type l \) -print | LC_ALL=C sort ) > "$OUT/.release-sums-files"

SUMS=$OUT/SHA256SUMS
: > "$SUMS"
printf '%s  %s\n' "$tar_digest" "$NAME.tar.gz" >>"$SUMS"
while IFS= read -r rel; do
    rel=${rel#./}
    digest_line=$(sha256sum "$STAGE/$rel") || die "sha256sum failed: $rel"
    digest=${digest_line%% *}
    printf '%s  %s/%s\n' "$digest" "$NAME" "$rel" >>"$SUMS"
done < "$OUT/.release-sums-files"

SIG_JSON=
if [ "$SIGN" -eq 1 ]; then
    audit "SIGN:             $TARBALL"
    run minisign -Sm "$TARBALL" -s "$DOMINUX_MINISIGN_KEY"
    run minisign -Sm "$SUMS" -s "$DOMINUX_MINISIGN_KEY"
    [ -f "$TARBALL.minisig" ] || die "--sign: minisign did not write $TARBALL.minisig"
    [ -f "$SUMS.minisig" ] || die "--sign: minisign did not write $SUMS.minisig"
    sig_escaped=$(json_escape_multiline < "$TARBALL.minisig")
    SIG_JSON=",\"minisign\":\"minisign\",\"sig\":\"$sig_escaped\""
else
    audit "sign:             skipped"
fi

LATEST=$OUT/latest.json
url=https://dominux.hktr.de/releases/$NAME.tar.gz
notes=${DOMINUX_RELEASE_NOTES:-dominux $VERSION ($ARCH), commit $commit}
printf '{"version":"%s","url":"%s","sha256":"%s","size":%s,"builtAt":"%s","commit":"%s","notes":"%s"%s}\n' \
    "$(json_escape "$VERSION")" "$(json_escape "$url")" "$tar_digest" "$tar_size" \
    "$built_at" "$commit" "$(json_escape "$notes")" "$SIG_JSON" > "$LATEST"

if command -v jq >/dev/null 2>&1; then
    jq -e . "$LATEST" >/dev/null || die "generated latest.json is not valid JSON"
fi

file_count=$(wc -l < "$FILES_LIST" | tr -d ' ')
manifest_digest_line=$(sha256sum "$manifest") || die "sha256sum failed: $manifest"
manifest_digest=${manifest_digest_line%% *}

audit ""
audit "audit summary"
audit "-------------"
audit "version:          $VERSION"
audit "arch:             $ARCH"
audit "commit:           $commit (dirty=$dirty)"
audit "sourceDateEpoch:  $sde ($built_at)"
audit "stage:            $STAGE"
audit "files:            $file_count"
audit "manifest:         $manifest"
audit "manifest sha256:  $manifest_digest"
audit "tarball:          $TARBALL"
audit "tarball size:     $tar_size bytes"
audit "tarball sha256:   $tar_digest"
audit "sha256sums:       $SUMS"
audit "latest:           $LATEST"
audit "build log:        $OUT/build.log"
audit ""
audit "key commands:"
audit "  $CARGO build --release --bin jsrex --manifest-path $JSREX_ROOT/Cargo.toml --locked"
audit "  make -C $ROOT/native"
audit "  $STAGE/bin/jsrex compile $COMPILE_TREE/scripts/standalone.js --out $STAGE/bin/dominux --root $COMPILE_TREE"
audit "  $STAGE/bin/jsrex compile $COMPILE_TREE/src/main.js --out $STAGE/bin/dominux-server --root $COMPILE_TREE"
audit "  strip -s $STAGE/bin/jsrex before compile (payload must stay appended) ($STRIP)"
audit "  tar -C $OUT --sort=name --mtime=@$sde --owner=0 --group=0 --numeric-owner --format=gnu -cf - $NAME | gzip -9n"
if [ "$SIGN" -eq 1 ]; then
    audit "  minisign -Sm $TARBALL -s \$DOMINUX_MINISIGN_KEY"
    audit "  minisign -Sm $SUMS -s \$DOMINUX_MINISIGN_KEY"
fi
audit ""
audit "reproduce with: SOURCE_DATE_EPOCH=$sde sh scripts/build-release.sh"
audit "tarball: $TARBALL"

rm -f "$FILES_LIST" "$files_tmp" "$OUT/.release-sums-files"
rm -rf "$COMPILE_TREE"
