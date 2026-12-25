#!/bin/sh
# test-artifacts.sh — pixel correctness, alpha, cursor trails, stale pixels and
# scanout transitions.
#
#   test-artifacts.sh --display :N [--mode nested|kms] [--log SERVER_LOG]
#
# capture-probe checks XGetImage/MIT-SHM readbacks and live frames, alpha-probe
# checks depth-32 blending, update-probe checks move/resize/unmap stale pixels,
# cursor-probe checks pointer trails (skipped when the cursor is on a
# hardware/proxied plane), and in KMS direct-probe checks direct-scanout
# transitions.

set -eu

DAILY_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$DAILY_DIR/lib.sh"
TAG=test-artifacts

DISPLAY_ARG=${DOMINUX_DAILY_DISPLAY:-${DISPLAY:-}}
MODE=${DOMINUX_DAILY_MODE:-nested}
SERVER_LOG=${DOMINUX_DAILY_SERVER_LOG:-}

while [ $# -gt 0 ]; do
    case $1 in
        --display) [ $# -ge 2 ] || die "--display needs a value"; DISPLAY_ARG=$2; shift 2 ;;
        --mode) [ $# -ge 2 ] || die "--mode needs a value"; MODE=$2; shift 2 ;;
        --log) [ $# -ge 2 ] || die "--log needs a value"; SERVER_LOG=$2; shift 2 ;;
        -h|--help) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) die "unknown argument: $1" ;;
    esac
done

[ -n "$DISPLAY_ARG" ] || die "no display (pass --display :N or set DISPLAY)"
require_display "$DISPLAY_ARG"
ensure_probe capture-probe
ensure_probe update-probe
ensure_probe alpha-probe
ensure_probe cursor-probe

OUT_DIR=${DOMINUX_DAILY_OUT:-$DAILY_DIR/out}
mkdir -p "$OUT_DIR"
OFFSET=0
if [ -n "$SERVER_LOG" ] && [ -f "$SERVER_LOG" ]; then
    OFFSET=$(record_offset "$SERVER_LOG")
fi

failures=0

run_probe() {
    label=$1
    shift
    logfile="$OUT_DIR/artifacts-$label.log"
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

run_probe capture "$DAILY_BUILD/capture-probe" capture
run_probe alpha "$DAILY_BUILD/alpha-probe"
run_probe update "$DAILY_BUILD/update-probe"
run_probe cursor "$DAILY_BUILD/cursor-probe"

if [ "$MODE" = kms ]; then
    if optional_probe direct-probe; then
        set -- "$DAILY_BUILD/direct-probe" --frames 1
        if [ -n "$SERVER_LOG" ] && [ -f "$SERVER_LOG" ]; then
            set -- "$@" --log "$SERVER_LOG" --require-log
        fi
        run_probe direct-scanout "$@"
    else
        log "SKIP: direct-scanout transitions (direct-probe unavailable; install mesa/gbm headers)"
    fi
else
    log "SKIP: direct-scanout transitions (requires real KMS, not nested)"
fi

if [ -n "$SERVER_LOG" ] && [ -f "$SERVER_LOG" ]; then
    new_log=$(log_since "$SERVER_LOG" "$OFFSET" || true)
    if printf '%s\n' "$new_log" | grep -Eq 'present failed|composition failed'; then
        warn "server logged present/composition failures during the artifacts test:"
        printf '%s\n' "$new_log" | grep 'present failed\|composition failed' >&2 || true
        failures=$((failures + 1))
    fi
fi

if [ "$failures" -eq 0 ]; then
    printf 'DAILY RESULT artifacts PASS\n'
    exit 0
fi
printf 'DAILY RESULT artifacts FAIL failures=%d\n' "$failures"
exit 1
