#!/bin/sh
# test-gaming.sh — GLX/Vulkan rendering throughput, Present cadence and KMS
# direct scanout for fullscreen clients.
#
#   test-gaming.sh --display :N [--mode nested|kms] [--log SERVER_LOG]
#                  [--game-cmd 'CMD ...'] [--duration SEC]
#
# glxinfo -B reports the GLX renderer/extension surface; glxgears measures
# GLX swap throughput; vkcube drives a Vulkan WSI swapchain; optional vkmark
# runs its benchmarks; in KMS direct-probe presents fullscreen dma-bufs on the
# primary plane and checks Flip cadence. --game-cmd runs any game command for
# --duration while watching for changing frames, then terminates its process
# group (use it for an already installed game binary, not `steam -applaunch`).

set -eu

DAILY_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$DAILY_DIR/lib.sh"
TAG=test-gaming

DISPLAY_ARG=${DOMINUX_DAILY_DISPLAY:-${DISPLAY:-}}
MODE=${DOMINUX_DAILY_MODE:-nested}
SERVER_LOG=${DOMINUX_DAILY_SERVER_LOG:-}
GAME_CMD=${DOMINUX_TEST_GAME_CMD:-}
DURATION=5

while [ $# -gt 0 ]; do
    case $1 in
        --display) [ $# -ge 2 ] || die "--display needs a value"; DISPLAY_ARG=$2; shift 2 ;;
        --mode) [ $# -ge 2 ] || die "--mode needs a value"; MODE=$2; shift 2 ;;
        --log) [ $# -ge 2 ] || die "--log needs a value"; SERVER_LOG=$2; shift 2 ;;
        --game-cmd) [ $# -ge 2 ] || die "--game-cmd needs a value"; GAME_CMD=$2; shift 2 ;;
        --duration) [ $# -ge 2 ] || die "--duration needs a value"; DURATION=$2; shift 2 ;;
        -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) die "unknown argument: $1" ;;
    esac
done

[ -n "$DISPLAY_ARG" ] || die "no display (pass --display :N or set DISPLAY)"
require_display "$DISPLAY_ARG"
need_cmd timeout "coreutils timeout is required"
need_cmd glxinfo "pacman -S mesa-utils"
need_cmd glxgears "pacman -S mesa-utils"
need_cmd vkcube "pacman -S vulkan-tools"
ensure_probe capture-probe

OUT_DIR=${DOMINUX_DAILY_OUT:-$DAILY_DIR/out}
mkdir -p "$OUT_DIR"
FAILURES=0
OFFSET=0
if [ -n "$SERVER_LOG" ] && [ -f "$SERVER_LOG" ]; then
    OFFSET=$(record_offset "$SERVER_LOG")
fi

REFRESH=$(refresh_hz_of "$DISPLAY_ARG" || true)
if [ -n "$REFRESH" ]; then log "refresh from xrandr: ${REFRESH} Hz"; fi

# ---- glxinfo -B ----
log "glxinfo -B"
if ! glxinfo -B >"$OUT_DIR/gaming-glxinfo.log" 2>&1; then
    cat "$OUT_DIR/gaming-glxinfo.log"
    warn "glxinfo failed"
    FAILURES=$((FAILURES + 1))
else
    grep -E '^(OpenGL vendor|OpenGL renderer|OpenGL version|OpenGL core profile version|direct rendering|server glx vendor|server glx version)' \
        "$OUT_DIR/gaming-glxinfo.log" || true
    if ! grep -q '^OpenGL renderer string:' "$OUT_DIR/gaming-glxinfo.log"; then
        warn "glxinfo reported no OpenGL renderer"
        FAILURES=$((FAILURES + 1))
    fi
fi

# ---- glxgears, vsynced and unlocked ----

run_glxgears_timeout() {
    label=$1
    seconds=$2
    shift 2
    logfile="$OUT_DIR/gaming-glxgears-$label.log"
    status=0
    env "$@" timeout "$((seconds + 1))s" glxgears -geometry 800x600 >"$logfile" 2>&1 || status=$?
    if [ "$status" -ne 0 ] && [ "$status" -ne 124 ]; then
        cat "$logfile"
        warn "glxgears ($label) exited with status $status"
        FAILURES=$((FAILURES + 1))
        return 1
    fi
    line=$(awk '/frames in/ { last=$0 } END { print last }' "$logfile")
    if [ -z "$line" ]; then
        cat "$logfile"
        warn "glxgears ($label) printed no frame count"
        FAILURES=$((FAILURES + 1))
        return 1
    fi
    frames=$(printf '%s' "$line" | awk '{print $1}')
    fps=$(printf '%s' "$line" | awk '{for (i=1;i<=NF;i++) if ($i=="FPS") {print $(i-1); exit}}')
    printf 'GAMING glxgears-%s %s\n' "$label" "$line"
    if [ "${fps:-0}" = "0" ] || [ "${frames:-0}" = "0" ]; then
        warn "glxgears ($label) reported zero frames"
        FAILURES=$((FAILURES + 1))
    fi
    return 0
}

run_glxgears_timeout synced 7 vblank_mode=1
run_glxgears_timeout unlocked 5 vblank_mode=0

# ---- vkcube ----
VKCUBE_LOG="$OUT_DIR/gaming-vkcube.log"
set +e
VKCUBE_START=$(date +%s)
timeout 30s vkcube --c 240 --width 800 --height 600 >"$VKCUBE_LOG" 2>&1
VKCUBE_STATUS=$?
VKCUBE_END=$(date +%s)
set -e
if [ "$VKCUBE_STATUS" -ne 0 ]; then
    if grep -Eqi 'usage|unknown|unrecognized|invalid option' "$VKCUBE_LOG"; then
        warn "vkcube rejected -c/--width/--height; retrying with default arguments"
        set +e
        VKCUBE_START=$(date +%s)
        timeout 8s vkcube >"$VKCUBE_LOG" 2>&1
        VKCUBE_STATUS=$?
        VKCUBE_END=$(date +%s)
        set -e
        if [ "$VKCUBE_STATUS" -ne 0 ] && [ "$VKCUBE_STATUS" -ne 124 ]; then
            cat "$VKCUBE_LOG"
            warn "vkcube failed with status $VKCUBE_STATUS"
            FAILURES=$((FAILURES + 1))
        else
            printf 'GAMING vkcube fallback elapsed_s=%s status=%s\n' "$((VKCUBE_END - VKCUBE_START))" "$VKCUBE_STATUS"
        fi
    else
        cat "$VKCUBE_LOG"
        warn "vkcube failed with status $VKCUBE_STATUS"
        FAILURES=$((FAILURES + 1))
    fi
else
    elapsed=$((VKCUBE_END - VKCUBE_START))
    if [ "$elapsed" -lt 1 ]; then elapsed=1; fi
    fps=$((240 / elapsed))
    printf 'GAMING vkcube frames=240 elapsed_s=%s fps~=%s\n' "$elapsed" "$fps"
    grep -Ei 'fps|frame|device|gpu' "$VKCUBE_LOG" | tail -n 5 || true
    if [ -n "$REFRESH" ] && [ "$MODE" = kms ]; then
        min=$(awk -v r="$REFRESH" 'BEGIN { printf "%d", r * 0.25 }')
        if [ "$fps" -lt "$min" ]; then
            warn "vkcube average ${fps} fps is below 25% of the ${REFRESH} Hz refresh"
            FAILURES=$((FAILURES + 1))
        fi
    fi
fi

# ---- vkmark (optional) ----
if have_cmd vkmark; then
    log "vkmark"
    VKMARK_LOG="$OUT_DIR/gaming-vkmark.log"
    set +e
    timeout 30s vkmark >"$VKMARK_LOG" 2>&1
    status=$?
    set -e
    tail -n 20 "$VKMARK_LOG" || true
    if [ "$status" -ne 0 ] && [ "$status" -ne 124 ]; then
        warn "vkmark exited with status $status"
        FAILURES=$((FAILURES + 1))
    fi
else
    log "SKIP: vkmark not installed (optional; pacman -S vkmark)"
fi

# ---- direct scanout fullscreen ----
if [ "$MODE" = kms ]; then
    if optional_probe direct-probe; then
        set -- "$DAILY_BUILD/direct-probe" --frames 120 --tolerance 8
        if [ -n "$REFRESH" ]; then set -- "$@" --refresh-hz "$REFRESH"; fi
        if [ -n "$SERVER_LOG" ] && [ -f "$SERVER_LOG" ]; then set -- "$@" --log "$SERVER_LOG" --require-log; fi
        log "direct-probe $*"
        DLOG="$OUT_DIR/gaming-direct.log"
        direct_status=0
        "$@" >"$DLOG" 2>&1 || direct_status=$?
        cat "$DLOG"
        if [ "$direct_status" -eq 77 ]; then
            log "SKIP: direct scanout ($(grep -m1 '^SKIP:' "$DLOG" || true))"
        elif [ "$direct_status" -ne 0 ]; then
            warn "direct-probe failed (status=$direct_status)"
            FAILURES=$((FAILURES + 1))
        fi
    else
        log "SKIP: direct scanout (direct-probe unavailable; install mesa/gbm headers)"
    fi
else
    log "SKIP: direct scanout (requires KMS, not nested)"
fi

# ---- optional game command ----
if [ -n "$GAME_CMD" ]; then
    log "observing game command for ${DURATION}s: $GAME_CMD"
    GAME_PIDFILE="$OUT_DIR/gaming-game.pid"
    GAME_LOG="$OUT_DIR/gaming-game.log"
    spawn_session "$GAME_PIDFILE" "$GAME_LOG" sh -c "$GAME_CMD"
    game_pid=$SPAWNED_PID
    sleep 1
    if ! kill -0 "$game_pid" 2>/dev/null; then
        warn "game command exited before observation:"
        tail_log "$GAME_LOG" 30
        FAILURES=$((FAILURES + 1))
    fi
    if ! "$DAILY_BUILD/capture-probe" watch --duration "$((DURATION * 1000))" --interval 200 \
            --require-change --min-nonblack-pct 1 >"$OUT_DIR/gaming-game-watch.log" 2>&1; then
        cat "$OUT_DIR/gaming-game-watch.log"
        warn "game did not produce changing visible frames"
        FAILURES=$((FAILURES + 1))
    else
        cat "$OUT_DIR/gaming-game-watch.log"
    fi
    if kill -0 "$game_pid" 2>/dev/null; then
        stop_spawned
        log "game process group stopped"
    else
        status=0
        wait "$game_pid" 2>/dev/null || status=$?
        stop_spawned
        if [ "$status" -ne 0 ]; then
            tail_log "$GAME_LOG" 30
            warn "game exited with status $status"
            FAILURES=$((FAILURES + 1))
        else
            log "game exited cleanly"
        fi
    fi
    rm -f "$GAME_PIDFILE"
else
    log "SKIP: Steam/game observation (pass --game-cmd 'COMMAND' for a game binary; see docs/DAILY-DRIVER.md for Steam)"
fi

if [ -n "$SERVER_LOG" ] && [ -f "$SERVER_LOG" ]; then
    new_log=$(log_since "$SERVER_LOG" "$OFFSET" || true)
    if printf '%s\n' "$new_log" | grep -Eq 'present failed|composition failed'; then
        warn "server logged present/composition failures during gaming:"
        printf '%s\n' "$new_log" | grep -E 'present failed|composition failed' >&2 || true
        FAILURES=$((FAILURES + 1))
    fi
fi

if [ "$FAILURES" -eq 0 ]; then
    printf 'DAILY RESULT gaming PASS\n'
    exit 0
fi
printf 'DAILY RESULT gaming FAIL failures=%d\n' "$FAILURES"
exit 1
