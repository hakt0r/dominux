#!/bin/sh
# build-probes.sh — compile the daily-driver C probes into an output directory.
#
#   scripts/daily/build-probes.sh [--out DIR] [--only NAME] [--force]
#
# Required probes: cadence-probe fence-probe update-probe alpha-probe
# cursor-probe xtest-probe capture-probe enter-probe fd-cycle. direct-probe
# needs gbm headers, xfixes-probe needs libXfixes/libXxf86vm headers, xi2-probe
# needs libXi headers, shape-probe needs libXext headers (libXtst enables the
# click-through check) and uinput-probe needs linux/uinput.h; when unavailable
# they are reported SKIP and the exit stays 0.

set -eu

DAILY_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
OUT=${DOMINUX_DAILY_BUILD:-$DAILY_DIR/build}
ONLY=
FORCE=0

while [ $# -gt 0 ]; do
    case $1 in
        --out)
            [ $# -ge 2 ] || { echo "build-probes: --out needs a value" >&2; exit 1; }
            OUT=$2
            shift 2
            ;;
        --only)
            [ $# -ge 2 ] || { echo "build-probes: --only needs a name" >&2; exit 1; }
            ONLY=$2
            shift 2
            ;;
        --force)
            FORCE=1
            shift
            ;;
        -h|--help)
            sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'
            exit 0
            ;;
        *)
            echo "build-probes: unknown argument: $1" >&2
            exit 1
            ;;
    esac
done

CC=${CC:-cc}
command -v "$CC" >/dev/null 2>&1 || { echo "build-probes: no C compiler ($CC)" >&2; exit 1; }
mkdir -p "$OUT"

X11_CFLAGS=
X11_LIBS=-lX11
if command -v pkg-config >/dev/null 2>&1 && pkg-config --exists x11; then
    X11_CFLAGS=$(pkg-config --cflags x11)
    X11_LIBS=$(pkg-config --libs x11)
fi

# Compile NAME with fixed extra flags. Returns 0 on success.
compile() {
    name=$1
    shift
    src="$DAILY_DIR/$name.c"
    target="$OUT/$name"
    [ -f "$src" ] || { echo "build-probes: missing $src" >&2; return 1; }
    if [ "$FORCE" -eq 0 ] && [ -x "$target" ] && [ "$target" -nt "$src" ] && [ "$target" -nt "$DAILY_DIR/probe_common.h" ]; then
        echo "build-probes: ok $name (cached)"
        return 0
    fi
    tmp="$OUT/.$name.tmp.$$"
    rm -f "$tmp"
    # shellcheck disable=SC2086
    if "$CC" -O2 -Wall -Wextra -I"$DAILY_DIR" $X11_CFLAGS -o "$tmp" "$src" $X11_LIBS "$@"; then
        chmod 0755 "$tmp"
        mv -f "$tmp" "$target"
        echo "build-probes: ok $name"
        return 0
    fi
    rm -f "$tmp"
    return 1
}

XEXT_CFLAGS=
XEXT_LIBS=
HAVE_XSHM=0
if command -v pkg-config >/dev/null 2>&1 && pkg-config --exists xext; then
    XEXT_CFLAGS=$(pkg-config --cflags xext)
    XEXT_LIBS=$(pkg-config --libs xext)
    HAVE_XSHM=1
fi

GBM_OK=0
if command -v pkg-config >/dev/null 2>&1 && pkg-config --exists gbm; then
    GBM_CFLAGS=$(pkg-config --cflags gbm)
    GBM_LIBS=$(pkg-config --libs gbm)
    GBM_OK=1
fi

XFIXES_OK=0
if command -v pkg-config >/dev/null 2>&1 && pkg-config --exists xfixes && pkg-config --exists xxf86vm; then
    XFIXES_CFLAGS=$(pkg-config --cflags xfixes xxf86vm)
    XFIXES_LIBS=$(pkg-config --libs xfixes xxf86vm)
    XFIXES_OK=1
fi

XI_OK=0
if command -v pkg-config >/dev/null 2>&1 && pkg-config --exists xi; then
    XI_CFLAGS=$(pkg-config --cflags xi)
    XI_LIBS=$(pkg-config --libs xi)
    XI_OK=1
fi

XTST_OK=0
if command -v pkg-config >/dev/null 2>&1 && pkg-config --exists xtst; then
    XTST_CFLAGS=$(pkg-config --cflags xtst)
    XTST_LIBS=$(pkg-config --libs xtst)
    XTST_OK=1
fi

failed=0

build_capture() {
    if [ "$HAVE_XSHM" -eq 1 ]; then
        # shellcheck disable=SC2086
        if "$CC" -O2 -Wall -Wextra -I"$DAILY_DIR" $X11_CFLAGS $XEXT_CFLAGS -DHAVE_XSHM \
            -o "$OUT/.capture-probe.tmp.$$" "$DAILY_DIR/capture-probe.c" $X11_LIBS $XEXT_LIBS; then
            chmod 0755 "$OUT/.capture-probe.tmp.$$"
            mv -f "$OUT/.capture-probe.tmp.$$" "$OUT/capture-probe"
            echo "build-probes: ok capture-probe (xshm)"
            return 0
        fi
        rm -f "$OUT/.capture-probe.tmp.$$"
        echo "build-probes: WARN: capture-probe with XShm failed; retrying without MIT-SHM" >&2
    fi
    compile capture-probe || return 1
}

build_direct() {
    if [ "$GBM_OK" -eq 0 ]; then
        echo "build-probes: skip direct-probe (gbm pkg-config missing; install mesa/pkgconf)"
        return 0
    fi
    # shellcheck disable=SC2086
    tmp="$OUT/.direct-probe.tmp.$$"
    rm -f "$tmp"
    # shellcheck disable=SC2086
    if "$CC" -O2 -Wall -Wextra -I"$DAILY_DIR" $X11_CFLAGS $GBM_CFLAGS \
        -o "$tmp" "$DAILY_DIR/direct-probe.c" $X11_LIBS $GBM_LIBS -lm; then
        chmod 0755 "$tmp"
        mv -f "$tmp" "$OUT/direct-probe"
        echo "build-probes: ok direct-probe"
        return 0
    fi
    rm -f "$tmp"
    echo "build-probes: skip direct-probe (gbm compile failed; install mesa/libgbm headers)" >&2
    return 0
}

build_xfixes() {
    if [ "$XFIXES_OK" -eq 0 ]; then
        echo "build-probes: skip xfixes-probe (libXfixes/xf86vmode pkg-config missing)"
        return 0
    fi
    tmp="$OUT/.xfixes-probe.tmp.$$"
    rm -f "$tmp"
    # shellcheck disable=SC2086
    if "$CC" -O2 -Wall -Wextra -I"$DAILY_DIR" $X11_CFLAGS $XFIXES_CFLAGS \
        -o "$tmp" "$DAILY_DIR/xfixes-probe.c" $X11_LIBS $XFIXES_LIBS; then
        chmod 0755 "$tmp"
        mv -f "$tmp" "$OUT/xfixes-probe"
        echo "build-probes: ok xfixes-probe"
        return 0
    fi
    rm -f "$tmp"
    echo "build-probes: skip xfixes-probe (compile failed; install libxfixes/xf86vmode headers)" >&2
    return 0
}

build_xi2() {
    if [ "$XI_OK" -eq 0 ]; then
        echo "build-probes: skip xi2-probe (libXi pkg-config missing)"
        return 0
    fi
    tmp="$OUT/.xi2-probe.tmp.$$"
    rm -f "$tmp"
    # shellcheck disable=SC2086
    if "$CC" -O2 -Wall -Wextra -I"$DAILY_DIR" $X11_CFLAGS $XI_CFLAGS \
        -o "$tmp" "$DAILY_DIR/xi2-probe.c" $X11_LIBS $XI_LIBS; then
        chmod 0755 "$tmp"
        mv -f "$tmp" "$OUT/xi2-probe"
        echo "build-probes: ok xi2-probe"
        return 0
    fi
    rm -f "$tmp"
    echo "build-probes: skip xi2-probe (compile failed; install libxi headers)" >&2
    return 0
}

build_shape() {
    if [ "$HAVE_XSHM" -eq 0 ]; then
        echo "build-probes: skip shape-probe (xext pkg-config missing; install libxext headers)"
        return 0
    fi
    tmp="$OUT/.shape-probe.tmp.$$"
    rm -f "$tmp"
    shape_extra=
    shape_libs=
    if [ "$XTST_OK" -eq 1 ]; then
        shape_extra="$XTST_CFLAGS -DHAVE_XTEST"
        shape_libs=$XTST_LIBS
    fi
    # shellcheck disable=SC2086
    if "$CC" -O2 -Wall -Wextra -I"$DAILY_DIR" $X11_CFLAGS $XEXT_CFLAGS $shape_extra \
        -o "$tmp" "$DAILY_DIR/shape-probe.c" $X11_LIBS $XEXT_LIBS $shape_libs; then
        chmod 0755 "$tmp"
        mv -f "$tmp" "$OUT/shape-probe"
        echo "build-probes: ok shape-probe"
        return 0
    fi
    rm -f "$tmp"
    echo "build-probes: skip shape-probe (compile failed; install libxext headers)" >&2
    return 0
}

build_uinput() {
    if ! printf '#include <linux/uinput.h>\n' | "$CC" -E -x c - >/dev/null 2>&1; then
        echo "build-probes: skip uinput-probe (linux/uinput.h missing)"
        return 0
    fi
    tmp="$OUT/.uinput-probe.tmp.$$"
    rm -f "$tmp"
    if "$CC" -O2 -Wall -Wextra -I"$DAILY_DIR" -o "$tmp" "$DAILY_DIR/uinput-probe.c"; then
        chmod 0755 "$tmp"
        mv -f "$tmp" "$OUT/uinput-probe"
        echo "build-probes: ok uinput-probe"
        return 0
    fi
    rm -f "$tmp"
    echo "build-probes: skip uinput-probe (compile failed)" >&2
    return 0
}

build_one() {
    name=$1
    case $name in
        cadence-probe) compile cadence-probe -lm || failed=1 ;;
        fence-probe) compile fence-probe || failed=1 ;;
        update-probe) compile update-probe || failed=1 ;;
        alpha-probe) compile alpha-probe || failed=1 ;;
        cursor-probe) compile cursor-probe || failed=1 ;;
        xtest-probe) compile xtest-probe || failed=1 ;;
        enter-probe) compile enter-probe || failed=1 ;;
        fd-cycle) compile fd-cycle || failed=1 ;;
        capture-probe) build_capture || failed=1 ;;
        direct-probe) build_direct ;;
        xfixes-probe) build_xfixes ;;
        xi2-probe) build_xi2 ;;
        shape-probe) build_shape ;;
        uinput-probe) build_uinput ;;
        *) echo "build-probes: unknown probe: $name" >&2; failed=1 ;;
    esac
}

if [ -n "$ONLY" ]; then
    build_one "$ONLY"
else
    for name in cadence-probe fence-probe update-probe alpha-probe cursor-probe xtest-probe \
        enter-probe fd-cycle capture-probe direct-probe xfixes-probe xi2-probe shape-probe uinput-probe; do
        build_one "$name"
    done
fi

if [ "$failed" -ne 0 ]; then
    echo "build-probes: FAILED (X11 headers/libX11 are required; e.g. pacman -S --needed libx11)" >&2
    exit 1
fi
exit 0
