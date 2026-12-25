#!/bin/sh
# test-input.sh — XKB layout (de/deadacute), pointer Enter/Leave crossings,
# XFixes cursor/region replies and the XFree86 VidMode mode line.
#
#   test-input.sh --display :N [--mode nested|kms] [--log SERVER_LOG]

set -eu

DAILY_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$DAILY_DIR/lib.sh"
TAG=test-input

DISPLAY_ARG=${DOMINUX_DAILY_DISPLAY:-${DISPLAY:-}}
MODE=${DOMINUX_DAILY_MODE:-nested}
SERVER_LOG=${DOMINUX_DAILY_SERVER_LOG:-}

while [ $# -gt 0 ]; do
    case $1 in
        --display) [ $# -ge 2 ] || die "--display needs a value"; DISPLAY_ARG=$2; shift 2 ;;
        --mode) [ $# -ge 2 ] || die "--mode needs a value"; MODE=$2; shift 2 ;;
        --log) [ $# -ge 2 ] || die "--log needs a value"; SERVER_LOG=$2; shift 2 ;;
        -h|--help) sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) die "unknown argument: $1" ;;
    esac
done

[ -n "$DISPLAY_ARG" ] || die "no display (pass --display :N or set DISPLAY)"
require_display "$DISPLAY_ARG"
ensure_probe enter-probe

OUT_DIR=${DOMINUX_DAILY_OUT:-$DAILY_DIR/out}
mkdir -p "$OUT_DIR"
PROJECT=$(CDPATH= cd -- "$DAILY_DIR/../.." && pwd)
OFFSET=0
if [ -n "$SERVER_LOG" ] && [ -f "$SERVER_LOG" ]; then
    OFFSET=$(record_offset "$SERVER_LOG")
fi

failures=0

expected_layout() {
    [ -f /etc/default/keyboard ] || return 1
    grep -q 'XKBLAYOUT="de"' /etc/default/keyboard || return 1
    grep -q 'XKBVARIANT="deadacute"' /etc/default/keyboard
}

find_xkbprobe() {
    for candidate in "${DOMINUX_XKB_SOURCE:-}" "$PROJECT/scripts/xkbprobe.c" \
        "$HOME/dominux-src/scripts/xkbprobe.c" "$DAILY_DIR/xkbprobe.c"; do
        if [ -n "$candidate" ] && [ -f "$candidate" ]; then
            printf '%s\n' "$candidate"
            return 0
        fi
    done
    return 1
}

run_keyboard() {
    if ! have_cmd cc || ! have_cmd pkg-config || ! pkg-config --exists xkbcommon-x11 xcb; then
        log "SKIP: keyboard xkbprobe (libxkbcommon-x11/libxcb headers missing)"
        return 0
    fi
    if ! expected_layout; then
        log "SKIP: keyboard de/deadacute (probe expects /etc/default/keyboard XKBLAYOUT=de XKBVARIANT=deadacute)"
        return 0
    fi
    probe_src=$(find_xkbprobe || true)
    if [ -z "$probe_src" ]; then
        log "SKIP: keyboard xkbprobe source not found (set DOMINUX_XKB_SOURCE)"
        return 0
    fi
    logfile="$OUT_DIR/input-keyboard.log"
    log "xkbprobe"
    status=0
    if cc -O2 -Wall -Wextra -o "$OUT_DIR/xkbprobe" "$probe_src" -lxkbcommon-x11 -lxkbcommon -lxcb \
            >"$OUT_DIR/input-keyboard-build.log" 2>&1; then
        "$OUT_DIR/xkbprobe" "$DISPLAY_ARG" >"$logfile" 2>&1 || status=$?
    else
        status=1
        cat "$OUT_DIR/input-keyboard-build.log" >"$logfile"
    fi
    cat "$logfile"
    if [ "$status" -ne 0 ]; then
        warn "xkbprobe failed (status=$status)"
        failures=$((failures + 1))
    fi
    if [ -n "$SERVER_LOG" ] && [ -f "$SERVER_LOG" ]; then
        if ! grep -q '"layout":"de"' "$SERVER_LOG"; then
            warn "server log has no de layout line"
            failures=$((failures + 1))
        fi
        if ! grep -q '"variant":"deadacute"' "$SERVER_LOG"; then
            warn "server log has no deadacute variant line"
            failures=$((failures + 1))
        fi
    fi
}

run_probe() {
    label=$1
    shift
    logfile="$OUT_DIR/input-$label.log"
    log "$label"
    status=0
    "$@" >"$logfile" 2>&1 || status=$?
    cat "$logfile"
    if [ "$status" -eq 77 ]; then
        log "SKIP: $label ($(grep -m1 '^SKIP:' "$logfile" || true))"
        return 0
    fi
    if [ "$status" -ne 0 ]; then
        warn "$label failed (status=$status)"
        failures=$((failures + 1))
    fi
    return 0
}

run_keyboard
run_probe enter "$DAILY_BUILD/enter-probe"

if optional_probe xfixes-probe; then
    run_probe xfixes "$DAILY_BUILD/xfixes-probe"
else
    log "SKIP: xfixes/vidmode probe (libXfixes/xf86vmode headers missing)"
fi

if [ -n "$SERVER_LOG" ] && [ -f "$SERVER_LOG" ]; then
    new_log=$(log_since "$SERVER_LOG" "$OFFSET" || true)
    if printf '%s\n' "$new_log" | grep -q 'present failed'; then
        warn "server logged present failures during the input test:"
        printf '%s\n' "$new_log" | grep 'present failed' >&2 || true
        failures=$((failures + 1))
    fi
fi

if [ "$failures" -eq 0 ]; then
    printf 'DAILY RESULT input PASS\n'
    exit 0
fi
printf 'DAILY RESULT input FAIL failures=%d\n' "$failures"
exit 1
