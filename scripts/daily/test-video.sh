#!/bin/sh
# test-video.sh — normal SHM/PutImage playback and, on KMS, VAAPI hardware decode
# plus dma-buf presentation.
#
#   test-video.sh --display :N [--mode nested|kms] [--log SERVER_LOG]
#                 [--require-vaapi] [--duration SEC]
#
# ffplay with the SDL software X11 renderer exercises the PutImage/SHM path.
# VAAPI needs real KMS: ffmpeg verifies decode, mpv (when installed) plays with
# --hwdec=vaapi --vo=gpu so the decoded dmabuf is presented through DRI3/GL.

set -eu

DAILY_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$DAILY_DIR/lib.sh"
TAG=test-video

DISPLAY_ARG=${DOMINUX_DAILY_DISPLAY:-${DISPLAY:-}}
MODE=${DOMINUX_DAILY_MODE:-nested}
SERVER_LOG=${DOMINUX_DAILY_SERVER_LOG:-}
REQUIRE_VAAPI=0
DURATION=5

while [ $# -gt 0 ]; do
    case $1 in
        --display) [ $# -ge 2 ] || die "--display needs a value"; DISPLAY_ARG=$2; shift 2 ;;
        --mode) [ $# -ge 2 ] || die "--mode needs a value"; MODE=$2; shift 2 ;;
        --log) [ $# -ge 2 ] || die "--log needs a value"; SERVER_LOG=$2; shift 2 ;;
        --require-vaapi) REQUIRE_VAAPI=1; shift ;;
        --duration) [ $# -ge 2 ] || die "--duration needs a value"; DURATION=$2; shift 2 ;;
        -h|--help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) die "unknown argument: $1" ;;
    esac
done

[ -n "$DISPLAY_ARG" ] || die "no display (pass --display :N or set DISPLAY)"
require_display "$DISPLAY_ARG"
need_cmd ffmpeg "install ffmpeg (pacman -S ffmpeg)"
ensure_probe capture-probe

OUT_DIR=${DOMINUX_DAILY_OUT:-$DAILY_DIR/out}
mkdir -p "$OUT_DIR"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/dominux-video.XXXXXX")
PLAYER_PID=
cleanup() {
    if [ -n "$PLAYER_PID" ]; then kill_group "$PLAYER_PID"; fi
    rm -rf "$WORK"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

spawn_session() {
    pidfile=$1
    logfile=$2
    shift 2
    rm -f "$pidfile"
    setsid sh -c 'echo $$ > "$1"; shift; exec "$@"' sh "$pidfile" "$@" >"$logfile" 2>&1 &
    PLAYER_PID=$!
    waited=0
    while [ ! -s "$pidfile" ] && [ "$waited" -lt 40 ]; do
        sleep 0.05
        waited=$((waited + 1))
    done
    if [ -s "$pidfile" ]; then
        pid=$(cat "$pidfile")
        if [ "$pid" != "$PLAYER_PID" ]; then PLAYER_PID=$pid; fi
    fi
    return 0
}

wait_player() {
    pidfile=$1
    limit=$2
    pid=$(cat "$pidfile" 2>/dev/null || true)
    [ -n "$pid" ] || return 0
    waited=0
    while kill -0 "$pid" 2>/dev/null && [ "$waited" -lt "$((limit * 10))" ]; do
        sleep 0.1
        waited=$((waited + 1))
    done
    if kill -0 "$pid" 2>/dev/null; then
        kill_group "$pid"
        PLAYER_PID=
        return 124
    fi
    status=0
    wait "$pid" 2>/dev/null || status=$?
    PLAYER_PID=
    return "$status"
}

failures=0
vaapi_skipped=0

log "generating test clip"
CLIP="$WORK/clip.mp4"
if ffmpeg -hide_banner -loglevel error -f lavfi -i testsrc2=size=640x360:rate=30 \
        -t "$DURATION" -c:v libx264 -pix_fmt yuv420p -preset ultrafast -movflags +faststart \
        "$CLIP" >"$WORK/gen.log" 2>&1; then
    :
elif ffmpeg -hide_banner -loglevel error -f lavfi -i testsrc2=size=640x360:rate=30 \
        -t "$DURATION" -c:v mpeg4 -qscale:v 4 "$CLIP" >"$WORK/gen.log" 2>&1; then
    warn "libx264 unavailable; generated an mpeg4 clip instead"
else
    cat "$WORK/gen.log" >&2
    die "could not generate a test clip with ffmpeg"
fi

# ---- 1. normal path: ffplay + SDL software X11 renderer (PutImage/SHM) ----
PLAYER_PIDFILE="$WORK/player.pid"
PLAYER_LOG="$WORK/player.log"
if have_cmd ffplay; then
    log "normal playback via ffplay (SDL software X11)"
    spawn_session "$PLAYER_PIDFILE" "$PLAYER_LOG" \
        env SDL_VIDEODRIVER=x11 SDL_RENDER_DRIVER=software \
        ffplay -loglevel error -autoexit -an -x 640 -y 360 -window_title dominux-daily "$CLIP"
elif have_cmd mpv; then
    log "normal playback via mpv --vo=x11"
    spawn_session "$PLAYER_PIDFILE" "$PLAYER_LOG" \
        mpv --no-config --really-quiet --no-audio --vo=x11 --length="$DURATION" "$CLIP"
else
    die "need ffplay (ffmpeg) or mpv for normal video playback"
fi
sleep 0.8
if ! "$DAILY_BUILD/capture-probe" watch --duration 2000 --interval 100 \
        --require-change --min-nonblack-pct 1 >"$OUT_DIR/video-normal-watch.log" 2>&1; then
    cat "$OUT_DIR/video-normal-watch.log"
    warn "no changing video frames observed during normal playback"
    failures=$((failures + 1))
else
    cat "$OUT_DIR/video-normal-watch.log"
fi
status=0
wait_player "$PLAYER_PIDFILE" $((DURATION + 8)) || status=$?
if [ "$status" -ne 0 ]; then
    cat "$PLAYER_LOG" >&2
    if [ "$status" -eq 124 ]; then
        warn "player did not exit after the clip ended"
    else
        warn "normal player exited with status $status"
    fi
    failures=$((failures + 1))
else
    log "video-normal ok"
fi

# ---- 2. ffmpeg x11grab captures the root via MIT-SHM GetImage ----
SIZE=$("$DAILY_BUILD/capture-probe" size 2>/dev/null | awk '/^SIZE / {print $2}')
if [ -n "$SIZE" ]; then
    log "ffmpeg x11grab capture ($SIZE)"
    if ! ffmpeg -hide_banner -loglevel error -f x11grab -video_size "$SIZE" \
            -i "$DISPLAY_ARG" -frames:v 5 -f null - >"$OUT_DIR/video-x11grab.log" 2>&1; then
        cat "$OUT_DIR/video-x11grab.log"
        warn "ffmpeg x11grab failed (MIT-SHM GetImage path)"
        failures=$((failures + 1))
    else
        log "x11grab capture ok"
    fi
fi

# ---- 3. VAAPI decode + dmabuf present (KMS only) ----
if [ "$MODE" != kms ]; then
    log "SKIP: VAAPI dmabuf present (nested server has no Vulkan dmabuf import; run in KMS mode)"
    vaapi_skipped=1
elif ! have_cmd vainfo; then
    warn "SKIP: VAAPI (vainfo not installed; pacman -S libva-utils)"
    vaapi_skipped=1
else
    if ! vainfo --display drm --device /dev/dri/renderD128 >"$WORK/vainfo.log" 2>&1; then
        if ! vainfo >"$WORK/vainfo.log" 2>&1; then
            cat "$WORK/vainfo.log" >&2
            warn "SKIP: VAAPI unavailable (install libva-nvidia-driver / vendor VA-API driver)"
            vaapi_skipped=1
            vaapi_ok=0
        else
            vaapi_ok=1
        fi
    else
        vaapi_ok=1
    fi
    if [ "${vaapi_ok:-0}" -eq 1 ]; then
        if ! grep -Eqi 'H264|MPEG2|VAProfile' "$WORK/vainfo.log"; then
            cat "$WORK/vainfo.log" >&2
            warn "vainfo reports no decode profiles"
            vaapi_skipped=1
            vaapi_ok=0
        fi
    fi
    if [ "${vaapi_ok:-0}" -eq 1 ]; then
        log "VAAPI decode via ffmpeg"
        if ! ffmpeg -hide_banner -loglevel error -vaapi_device /dev/dri/renderD128 \
                -hwaccel vaapi -hwaccel_output_format vaapi -i "$CLIP" -f null - \
                >"$OUT_DIR/video-vaapi-decode.log" 2>&1; then
            cat "$OUT_DIR/video-vaapi-decode.log"
            warn "ffmpeg VAAPI hardware decode failed"
            failures=$((failures + 1))
        else
            log "vaapi-decode ok"
        fi

        if have_cmd mpv; then
            log "VAAPI dmabuf present via mpv --hwdec=vaapi --vo=gpu"
            PLAYER_PIDFILE="$WORK/mpv.pid"
            PLAYER_LOG="$WORK/mpv.log"
            spawn_session "$PLAYER_PIDFILE" "$PLAYER_LOG" \
                mpv --no-config --no-audio --hwdec=vaapi --vo=gpu --msg-level=all=info \
                --length="$DURATION" "$CLIP"
            sleep 1.0
            if ! "$DAILY_BUILD/capture-probe" watch --duration 2000 --interval 100 \
                    --require-change --min-nonblack-pct 1 >"$OUT_DIR/video-vaapi-watch.log" 2>&1; then
                cat "$OUT_DIR/video-vaapi-watch.log"
                warn "no changing frames during VAAPI/mpv playback"
                failures=$((failures + 1))
            else
                cat "$OUT_DIR/video-vaapi-watch.log"
            fi
            status=0
            wait_player "$PLAYER_PIDFILE" $((DURATION + 8)) || status=$?
            if [ "$status" -ne 0 ]; then
                tail_log "$PLAYER_LOG" 40
                warn "mpv exited with status $status"
                failures=$((failures + 1))
            elif ! grep -Eqi 'vaapi|hardware decoding' "$PLAYER_LOG"; then
                tail_log "$PLAYER_LOG" 40
                warn "mpv did not report using VAAPI hardware decoding"
                failures=$((failures + 1))
            else
                log "vaapi-dmabuf-present ok"
            fi
        else
            warn "SKIP: mpv missing (pacman -S mpv); VAAPI decode verified, dmabuf presentation not exercised"
            vaapi_skipped=1
        fi
    fi
fi

if [ "$vaapi_skipped" -eq 1 ] && [ "$REQUIRE_VAAPI" -eq 1 ]; then
    warn "--require-vaapi was set and the VAAPI path could not be exercised"
    failures=$((failures + 1))
fi

if [ -n "$SERVER_LOG" ] && [ -f "$SERVER_LOG" ]; then
    if grep -Eq 'present failed|composition failed' "$SERVER_LOG"; then
        warn "server log contains present/composition failures (see $SERVER_LOG)"
    fi
fi

if [ "$failures" -eq 0 ]; then
    printf 'DAILY RESULT video PASS%s\n' "$([ "$vaapi_skipped" -eq 1 ] && printf ' (vaapi skipped)' || true)"
    exit 0
fi
printf 'DAILY RESULT video FAIL failures=%d\n' "$failures"
exit 1
