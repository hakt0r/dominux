#!/bin/sh
# test-fencing.sh — DRI3 fence pages, Present wait/idle fences, dma-buf import
# and damage/repaint updates.
#
#   test-fencing.sh --display :N [--mode nested|kms] [--log SERVER_LOG]
#
# Uses fence-probe (DRI3 FenceFromFD + PresentPixmap wait_fence/idle_fence),
# update-probe (DamageNotify + move/resize/unmap repaint) and, in KMS, the
# direct-probe dma-buf present (which exercises the dma-buf import/sync path).

set -eu

DAILY_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$DAILY_DIR/lib.sh"
TAG=test-fencing

DISPLAY_ARG=${DOMINUX_DAILY_DISPLAY:-${DISPLAY:-}}
MODE=${DOMINUX_DAILY_MODE:-nested}
SERVER_LOG=${DOMINUX_DAILY_SERVER_LOG:-}

while [ $# -gt 0 ]; do
    case $1 in
        --display) [ $# -ge 2 ] || die "--display needs a value"; DISPLAY_ARG=$2; shift 2 ;;
        --mode) [ $# -ge 2 ] || die "--mode needs a value"; MODE=$2; shift 2 ;;
        --log) [ $# -ge 2 ] || die "--log needs a value"; SERVER_LOG=$2; shift 2 ;;
        -h|--help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) die "unknown argument: $1" ;;
    esac
done

[ -n "$DISPLAY_ARG" ] || die "no display (pass --display :N or set DISPLAY)"
require_display "$DISPLAY_ARG"
ensure_probe fence-probe
ensure_probe update-probe

OUT_DIR=${DOMINUX_DAILY_OUT:-$DAILY_DIR/out}
mkdir -p "$OUT_DIR"
OFFSET=0
if [ -n "$SERVER_LOG" ] && [ -f "$SERVER_LOG" ]; then
    OFFSET=$(record_offset "$SERVER_LOG")
fi

failures=0

log "fence-probe"
FENCE_LOG="$OUT_DIR/fencing-fence.log"
if "$DAILY_BUILD/fence-probe" >"$FENCE_LOG" 2>&1; then
    cat "$FENCE_LOG"
else
    status=$?
    cat "$FENCE_LOG"
    warn "fence-probe failed (status=$status)"
    failures=$((failures + 1))
fi

log "update-probe"
UPDATE_LOG="$OUT_DIR/fencing-update.log"
if "$DAILY_BUILD/update-probe" >"$UPDATE_LOG" 2>&1; then
    cat "$UPDATE_LOG"
else
    status=$?
    cat "$UPDATE_LOG"
    warn "update-probe failed (status=$status)"
    failures=$((failures + 1))
fi

if [ "$MODE" = kms ]; then
    if optional_probe direct-probe; then
        log "direct-probe dma-buf import/sync"
        DMABUF_LOG="$OUT_DIR/fencing-dmabuf.log"
        set -- --frames 1
        if [ -n "$SERVER_LOG" ] && [ -f "$SERVER_LOG" ]; then
            set -- "$@" --log "$SERVER_LOG" --require-log
        fi
        direct_status=0
        "$DAILY_BUILD/direct-probe" "$@" >"$DMABUF_LOG" 2>&1 || direct_status=$?
        cat "$DMABUF_LOG"
        if [ "$direct_status" -eq 77 ]; then
            log "SKIP: dma-buf implicit fence path ($(grep -m1 '^SKIP:' "$DMABUF_LOG" || true))"
        elif [ "$direct_status" -ne 0 ]; then
            warn "direct-probe dma-buf check failed (status=$direct_status)"
            failures=$((failures + 1))
        fi
    else
        log "SKIP: dma-buf implicit fence path (direct-probe unavailable; install mesa/gbm headers)"
    fi
else
    log "SKIP: dma-buf implicit fence path (requires KMS + gbm; nested has no Vulkan dmabuf import)"
fi

if [ -n "$SERVER_LOG" ] && [ -f "$SERVER_LOG" ]; then
    new_log=$(log_since "$SERVER_LOG" "$OFFSET" || true)
    if printf '%s\n' "$new_log" | grep -Eq 'present failed|composition failed'; then
        warn "server logged present/composition failures during the fencing test:"
        printf '%s\n' "$new_log" | grep 'present failed\|composition failed' >&2 || true
        failures=$((failures + 1))
    fi
fi

if [ "$failures" -eq 0 ]; then
    printf 'DAILY RESULT fencing PASS\n'
    exit 0
fi
printf 'DAILY RESULT fencing FAIL failures=%d\n' "$failures"
exit 1
