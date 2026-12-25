#!/bin/sh
# test-vsync.sh — Present MSC cadence, target_msc pacing, divisor alignment and
# optional direct-scanout flip cadence on a running dominux display.
#
#   test-vsync.sh --display :N [--mode nested|kms] [--log SERVER_LOG]
#                 [--frames N] [--refresh HZ] [--tolerance PCT]
#                 [--max-drops N] [--max-late N]
#
# Exit 0 = pass, 1 = fail, 77 = skip. Nested mode has a synthetic timer clock,
# so strict tear-free thresholds are only applied in KMS mode.

set -eu

DAILY_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$DAILY_DIR/lib.sh"
TAG=test-vsync

DISPLAY_ARG=${DOMINUX_DAILY_DISPLAY:-${DISPLAY:-}}
MODE=${DOMINUX_DAILY_MODE:-nested}
SERVER_LOG=${DOMINUX_DAILY_SERVER_LOG:-}
FRAMES=120
REFRESH=
TOLERANCE=
MAX_DROPS=
MAX_LATE=

while [ $# -gt 0 ]; do
    case $1 in
        --display) [ $# -ge 2 ] || die "--display needs a value"; DISPLAY_ARG=$2; shift 2 ;;
        --mode) [ $# -ge 2 ] || die "--mode needs a value"; MODE=$2; shift 2 ;;
        --log) [ $# -ge 2 ] || die "--log needs a value"; SERVER_LOG=$2; shift 2 ;;
        --frames) [ $# -ge 2 ] || die "--frames needs a value"; FRAMES=$2; shift 2 ;;
        --refresh) [ $# -ge 2 ] || die "--refresh needs a value"; REFRESH=$2; shift 2 ;;
        --tolerance) [ $# -ge 2 ] || die "--tolerance needs a value"; TOLERANCE=$2; shift 2 ;;
        --max-drops) [ $# -ge 2 ] || die "--max-drops needs a value"; MAX_DROPS=$2; shift 2 ;;
        --max-late) [ $# -ge 2 ] || die "--max-late needs a value"; MAX_LATE=$2; shift 2 ;;
        -h|--help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) die "unknown argument: $1" ;;
    esac
done

[ -n "$DISPLAY_ARG" ] || die "no display (pass --display :N or set DISPLAY)"
require_display "$DISPLAY_ARG"
ensure_probe cadence-probe

if [ -z "$REFRESH" ]; then
    REFRESH=$(refresh_hz_of "$DISPLAY_ARG" || true)
fi
if [ "$MODE" = kms ]; then
    TOLERANCE=${TOLERANCE:-5}
    MAX_DROPS=${MAX_DROPS:-0}
    MAX_LATE=${MAX_LATE:-0}
else
    TOLERANCE=${TOLERANCE:-25}
    MAX_DROPS=${MAX_DROPS:-2}
    MAX_LATE=${MAX_LATE:-8}
    log "nested mode: cadence clock is timer-driven, using relaxed thresholds (tol=${TOLERANCE}% drops=${MAX_DROPS} late=${MAX_LATE})"
fi

OUT_DIR=${DOMINUX_DAILY_OUT:-$DAILY_DIR/out}
mkdir -p "$OUT_DIR"
CADENCE_LOG="$OUT_DIR/vsync-cadence.log"
DIRECT_LOG="$OUT_DIR/vsync-direct.log"
OFFSET=0
if [ -n "$SERVER_LOG" ] && [ -f "$SERVER_LOG" ]; then
    OFFSET=$(record_offset "$SERVER_LOG")
fi

failures=0
set -- --frames "$FRAMES" --tolerance "$TOLERANCE" --max-drops "$MAX_DROPS" --max-late "$MAX_LATE"
if [ -n "$REFRESH" ]; then
    set -- "$@" --refresh-hz "$REFRESH"
fi
log "cadence-probe $*"
if "$DAILY_BUILD/cadence-probe" "$@" >"$CADENCE_LOG" 2>&1; then
    cat "$CADENCE_LOG"
else
    cat "$CADENCE_LOG"
    warn "cadence-probe failed"
    failures=$((failures + 1))
fi

if [ "$MODE" = kms ]; then
    if optional_probe direct-probe; then
        set -- --frames "$FRAMES" --tolerance "$TOLERANCE" --max-drops "$MAX_DROPS" --max-late "$MAX_LATE"
        if [ -n "$REFRESH" ]; then
            set -- "$@" --refresh-hz "$REFRESH"
        fi
        if [ -n "$SERVER_LOG" ] && [ -f "$SERVER_LOG" ]; then
            set -- "$@" --log "$SERVER_LOG" --require-log
        fi
        log "direct-probe $*"
        direct_status=0
        "$DAILY_BUILD/direct-probe" "$@" >"$DIRECT_LOG" 2>&1 || direct_status=$?
        cat "$DIRECT_LOG"
        if [ "$direct_status" -eq 77 ]; then
            log "SKIP: direct scanout cadence ($(grep -m1 '^SKIP:' "$DIRECT_LOG" || true))"
        elif [ "$direct_status" -ne 0 ]; then
            warn "direct-probe failed with status $direct_status"
            failures=$((failures + 1))
        fi
    else
        log "SKIP: direct scanout cadence (direct-probe unavailable; gbm headers missing)"
    fi
else
    log "SKIP: direct scanout cadence (requires real KMS, not nested)"
fi

if [ -n "$SERVER_LOG" ] && [ -f "$SERVER_LOG" ]; then
    new_log=$(log_since "$SERVER_LOG" "$OFFSET" || true)
    if printf '%s\n' "$new_log" | grep -q 'present failed'; then
        warn "server logged present failures during the vsync test:"
        printf '%s\n' "$new_log" | grep 'present failed' >&2 || true
        failures=$((failures + 1))
    fi
    if printf '%s\n' "$new_log" | grep -q 'slow tick'; then
        warn "server logged slow ticks during the vsync test:"
        printf '%s\n' "$new_log" | grep 'slow tick' | tail -n 5 >&2 || true
    fi
fi

if [ "$failures" -eq 0 ]; then
    printf 'DAILY RESULT vsync PASS\n'
    exit 0
fi
printf 'DAILY RESULT vsync FAIL failures=%d\n' "$failures"
exit 1
