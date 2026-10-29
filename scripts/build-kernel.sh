#!/bin/sh
set -eu

die() {
    echo "build-kernel: $*" >&2
    exit 1
}

usage() {
    cat <<'EOF'
usage: build-kernel.sh [--version VERSION] [--jobs N] [--out DIR] --sha256 HEX

Downloads linux-$VERSION.tar.xz from cdn.kernel.org, verifies its SHA256,
merges kernel/dominux.config over `make tinyconfig`, builds bzImage, then copies
bzImage and .config to DIR (default kernel/out).

--sha256 is required on first use. Without it, an already cached tarball is
accepted only when kernel/cache/linux-$VERSION.tar.xz.sha256 records the digest.
EOF
}

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
CALLER_PWD=$(pwd)
VERSION=6.12.9
JOBS=
OUT="$ROOT/kernel/out"
SHA256=

while [ $# -gt 0 ]; do
    case $1 in
        --version)
            [ $# -ge 2 ] || die "--version needs a value"
            VERSION=$2
            shift 2
            ;;
        --jobs)
            [ $# -ge 2 ] || die "--jobs needs a value"
            JOBS=$2
            shift 2
            ;;
        --out)
            [ $# -ge 2 ] || die "--out needs a value"
            OUT=$2
            shift 2
            ;;
        --sha256)
            [ $# -ge 2 ] || die "--sha256 needs a value"
            SHA256=$2
            shift 2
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

[ -n "$VERSION" ] || die "--version must not be empty"
case $OUT in
    /*) ;;
    *) OUT="$CALLER_PWD/$OUT" ;;
esac

if [ -z "$JOBS" ]; then
    if command -v nproc >/dev/null 2>&1; then
        JOBS=$(nproc)
    else
        JOBS=1
    fi
fi
case $JOBS in
    ''|*[!0-9]*) die "--jobs must be a positive integer" ;;
esac
[ "$JOBS" -gt 0 ] || die "--jobs must be a positive integer"

sha256_of() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | cut -d' ' -f1
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 "$1" | cut -d' ' -f1
    else
        die "need sha256sum or shasum"
    fi
}

normalize() {
    printf '%s\n' "$1" | tr 'A-Z' 'a-z'
}

CACHE="$ROOT/kernel/cache"
TARBALL="$CACHE/linux-$VERSION.tar.xz"
SIDECAR="$TARBALL.sha256"
FRAGMENT="$ROOT/kernel/dominux.config"
BUILD="$ROOT/kernel/build"

if [ -n "$SHA256" ]; then
    EXPECTED=$(normalize "$SHA256")
elif [ -f "$TARBALL" ] && [ -f "$SIDECAR" ]; then
    EXPECTED=$(normalize "$(sed -n '1p' "$SIDECAR")")
else
    die "refusing to build: pass --sha256 or keep a verified tarball at $TARBALL"
fi
case $EXPECTED in
    *[!0-9a-f]*) die "--sha256 must be 64 hex characters" ;;
esac
[ ${#EXPECTED} -eq 64 ] || die "--sha256 must be 64 hex characters"

if [ ! -f "$TARBALL" ]; then
    mkdir -p "$CACHE"
    URL="https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-$VERSION.tar.xz"
    PART="$TARBALL.part"
    rm -f "$PART"
    if command -v curl >/dev/null 2>&1; then
        curl -fL --retry 3 -o "$PART" "$URL" || die "download failed: $URL"
    elif command -v wget >/dev/null 2>&1; then
        wget -O "$PART" "$URL" || die "download failed: $URL"
    else
        die "need curl or wget to download $URL"
    fi
    mv "$PART" "$TARBALL"
fi

ACTUAL=$(normalize "$(sha256_of "$TARBALL")")
if [ "$ACTUAL" != "$EXPECTED" ]; then
    die "sha256 mismatch for $TARBALL: expected $EXPECTED, got $ACTUAL"
fi
mkdir -p "$CACHE"
printf '%s\n' "$EXPECTED" >"$SIDECAR"

[ -f "$FRAGMENT" ] || die "missing fragment: $FRAGMENT"

if [ -z "${CC:-}" ] && command -v gcc >/dev/null 2>&1; then
    major=$(gcc -dumpversion | cut -d. -f1)
    case $major in
        ''|*[!0-9]*) major=0 ;;
    esac
    if [ "$major" -ge 15 ] && command -v gcc-14 >/dev/null 2>&1; then
        CC=gcc-14
        export CC
        HOSTCC=gcc-14
        export HOSTCC
    fi
fi
MAKE_ARGS=
if [ -n "${CC:-}" ]; then
    MAKE_ARGS="CC=$CC"
fi
if [ -n "${HOSTCC:-}" ]; then
    MAKE_ARGS="$MAKE_ARGS HOSTCC=$HOSTCC"
fi

rm -rf "$BUILD"
mkdir -p "$BUILD"
tar -xJf "$TARBALL" -C "$BUILD" --strip-components=1 || die "cannot extract $TARBALL"
cd "$BUILD" || die "cannot enter $BUILD"

make $MAKE_ARGS tinyconfig || die "make tinyconfig failed"
sh scripts/kconfig/merge_config.sh -m .config "$FRAGMENT" || die "merge_config failed"
make $MAKE_ARGS olddefconfig || die "make olddefconfig failed"
make $MAKE_ARGS -j"$JOBS" || die "kernel build failed"

mkdir -p "$OUT"
cp arch/x86/boot/bzImage "$OUT/bzImage" || die "cannot copy bzImage"
cp .config "$OUT/.config" || die "cannot copy .config"
echo "build-kernel: $OUT/bzImage"
