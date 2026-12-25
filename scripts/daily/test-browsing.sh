#!/bin/sh
# test-browsing.sh — Firefox and Chromium page render, scroll and video playback
# on a running dominux display.
#
#   test-browsing.sh --display :N [--mode nested|kms] [--log SERVER_LOG]
#                    [--browsers firefox,chromium] [--timeout SEC]
#
# A local HTTP server serves three pages: a green page with animated blocks
# (render), a tall coloured page (scroll via XTEST wheel), and a muted looping
# WebM video. Each phase launches a fresh browser with a throw-away profile and
# a dedicated process group that is cleaned up.

set -eu

DAILY_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$DAILY_DIR/lib.sh"
TAG=test-browsing

DISPLAY_ARG=${DOMINUX_DAILY_DISPLAY:-${DISPLAY:-}}
MODE=${DOMINUX_DAILY_MODE:-nested}
SERVER_LOG=${DOMINUX_DAILY_SERVER_LOG:-}
BROWSERS=auto
BROWSER_TIMEOUT=45

while [ $# -gt 0 ]; do
    case $1 in
        --display) [ $# -ge 2 ] || die "--display needs a value"; DISPLAY_ARG=$2; shift 2 ;;
        --mode) [ $# -ge 2 ] || die "--mode needs a value"; MODE=$2; shift 2 ;;
        --log) [ $# -ge 2 ] || die "--log needs a value"; SERVER_LOG=$2; shift 2 ;;
        --browsers) [ $# -ge 2 ] || die "--browsers needs a value"; BROWSERS=$2; shift 2 ;;
        --timeout) [ $# -ge 2 ] || die "--timeout needs a value"; BROWSER_TIMEOUT=$2; shift 2 ;;
        -h|--help) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) die "unknown argument: $1" ;;
    esac
done

[ -n "$DISPLAY_ARG" ] || die "no display (pass --display :N or set DISPLAY)"
require_display "$DISPLAY_ARG"
need_cmd python3 "needed for the local HTTP server"
need_cmd ffmpeg "needed for the browser video clip"
ensure_probe capture-probe
ensure_probe xtest-probe

OUT_DIR=${DOMINUX_DAILY_OUT:-$DAILY_DIR/out}
mkdir -p "$OUT_DIR"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/dominux-browsing.XXXXXX")
SITE="$WORK/site"
mkdir -p "$SITE"
HTTP_PID=
BROWSER_PID=
BROWSER_PIDFILE=
cleanup() {
    if [ -n "${BROWSER_PIDFILE:-}" ]; then kill_pidfile "$BROWSER_PIDFILE"; fi
    if [ -n "$BROWSER_PID" ]; then kill_group "$BROWSER_PID"; fi
    if [ -n "$HTTP_PID" ]; then kill_group "$HTTP_PID"; fi
    rm -rf "$WORK"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

FAILURES=0
OFFSET=0
if [ -n "$SERVER_LOG" ] && [ -f "$SERVER_LOG" ]; then
    OFFSET=$(record_offset "$SERVER_LOG")
fi

FIREFOX=
CHROMIUM=
have_cmd firefox && FIREFOX=$(command -v firefox)
have_cmd chromium && CHROMIUM=$(command -v chromium)
[ -n "$CHROMIUM" ] || { have_cmd chromium-browser && CHROMIUM=$(command -v chromium-browser); } || true
if [ "$BROWSERS" = auto ]; then
    BROWSERS=
    [ -n "$FIREFOX" ] && BROWSERS="$BROWSERS firefox"
    [ -n "$CHROMIUM" ] && BROWSERS="$BROWSERS chromium"
    BROWSERS=${BROWSERS# }
else
    BROWSERS=$(printf '%s' "$BROWSERS" | tr ',' ' ')
fi
[ -n "$BROWSERS" ] || die "no Firefox or Chromium found (pacman -S firefox chromium)"

for name in $BROWSERS; do
    case $name in
        firefox) [ -n "$FIREFOX" ] || die "browser '$name' requested but firefox is not installed" ;;
        chromium) [ -n "$CHROMIUM" ] || die "browser '$name' requested but chromium is not installed" ;;
        *) die "unknown browser '$name' (use firefox or chromium)" ;;
    esac
done

# ---- generate a muted WebM clip with a codec both browsers can play ----
VIDEO_FILE=
if ffmpeg -hide_banner -loglevel error -f lavfi -i testsrc2=size=640x360:rate=30 \
        -t 5 -c:v libvpx-vp9 -b:v 600k -pix_fmt yuv420p "$SITE/clip.webm" >"$WORK/gen.log" 2>&1; then
    VIDEO_FILE=clip.webm
elif ffmpeg -hide_banner -loglevel error -f lavfi -i testsrc2=size=640x360:rate=30 \
        -t 5 -c:v libvpx -b:v 600k -pix_fmt yuv420p "$SITE/clip.webm" >"$WORK/gen.log" 2>&1; then
    VIDEO_FILE=clip.webm
elif ffmpeg -hide_banner -loglevel error -f lavfi -i testsrc2=size=640x360:rate=30 \
        -t 5 -c:v libx264 -pix_fmt yuv420p -preset ultrafast -movflags +faststart "$SITE/clip.mp4" >>"$WORK/gen.log" 2>&1; then
    VIDEO_FILE=clip.mp4
else
    cat "$WORK/gen.log" >&2
    die "could not generate a browser video clip"
fi

cat > "$SITE/page.html" <<'HTML'
<!doctype html>
<html><head><meta charset="utf-8"><title>dominux daily render</title>
<style>
html,body{margin:0;width:100%;height:100%;background:#00ff00;overflow:hidden}
#title{position:absolute;left:0;top:0;width:100%;height:65%;font:700 64px sans-serif;color:#000;background:#00ff00}
#box{position:absolute;left:10%;top:72%;width:60%;height:22%;background:#0000ff}
</style></head>
<body><div id="title">DOMINUX DAILY RENDER TEST</div><div id="box"></div>
<script>
const box = document.getElementById('box');
let n = 0;
setInterval(() => {
  n++;
  box.style.background = (n % 2) ? '#0000ff' : '#ff0000';
  box.style.width = (((n % 5) * 10) + 20) + '%';
}, 150);
</script></body></html>
HTML

cat > "$SITE/long.html" <<'HTML'
<!doctype html>
<html><head><meta charset="utf-8"><title>dominux daily scroll</title>
<style>
html,body{margin:0;background:#000;color:#fff;font:700 48px sans-serif}
section{width:100%;height:80vh;display:flex;align-items:center;justify-content:center}
#s1{background:#ff0000}#s2{background:#0000ff}#s3{background:#00c800}
</style></head>
<body><section id="s1">SECTION ONE</section><section id="s2">SECTION TWO</section>
<section id="s3">SECTION THREE</section><section id="s1">SECTION FOUR</section>
<section id="s2">SECTION FIVE</section></body></html>
HTML

cat > "$SITE/video.html" <<HTML
<!doctype html>
<html><head><meta charset="utf-8"><title>dominux daily video</title>
<style>
html,body{margin:0;width:100%;height:100%;background:#000;overflow:hidden}
video{position:absolute;left:10%;top:15%;width:80%;height:70%;background:#000}
</style></head>
<body><video id="v" muted autoplay loop playsinline preload="auto">
<source src="$VIDEO_FILE" type="video/$( [ "${VIDEO_FILE##*.}" = webm ] && printf webm || printf mp4 )">
</video>
<script>document.getElementById('v').play().catch(() => {});</script>
</body></html>
HTML

PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')
python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$SITE" >"$WORK/http.log" 2>&1 &
HTTP_PID=$!
waited=0
while [ "$waited" -lt 50 ]; do
    if python3 -c 'import socket,sys; s=socket.socket(); s.settimeout(0.2); s.connect(("127.0.0.1", int(sys.argv[1]))); s.close()' "$PORT" 2>/dev/null; then
        break
    fi
    sleep 0.1
    waited=$((waited + 1))
done
if [ "$waited" -ge 50 ]; then
    tail_log "$WORK/http.log" 20
    die "local HTTP server did not start on port $PORT"
fi
BASE="http://127.0.0.1:$PORT"

launch_browser() {
    which=$1
    profile=$2
    url=$3
    logfile=$4
    pidfile=$5
    mkdir -p "$profile"
    if [ "$which" = firefox ]; then
        cat > "$profile/user.js" <<'JS'
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("browser.startup.homepage_override.mstone", "ignore");
user_pref("browser.aboutwelcome.enabled", false);
user_pref("browser.sessionstore.resume_from_crash", false);
user_pref("media.autoplay.default", 0);
user_pref("media.autoplay.blocking_policy", 0);
user_pref("datareporting.policy.dataSubmissionEnabled", false);
user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);
JS
        spawn_session "$pidfile" "$logfile" \
            env -u WAYLAND_DISPLAY MOZ_ENABLE_WAYLAND=0 GDK_BACKEND=x11 \
            "$FIREFOX" --no-remote --profile "$profile" --width 1000 --height 700 "$url"
    else
        extra=
        [ "$(id -u)" -eq 0 ] && extra=--no-sandbox
        spawn_session "$pidfile" "$logfile" \
            env -u WAYLAND_DISPLAY GDK_BACKEND=x11 "$CHROMIUM" --user-data-dir="$profile" \
            --ozone-platform=x11 --no-first-run --no-default-browser-check --disable-default-apps --disable-sync \
            --disable-dev-shm-usage --autoplay-policy=no-user-gesture-required \
            --window-size=1000,700 --window-position=0,0 $extra --app="$url"
    fi
    BROWSER_PID=$SPAWNED_PID
    BROWSER_PIDFILE=$pidfile
}

stop_browser() {
    if [ -n "${BROWSER_PIDFILE:-}" ]; then
        kill_pidfile "$BROWSER_PIDFILE"
        BROWSER_PIDFILE=
    fi
    if [ -n "${BROWSER_PID:-}" ]; then
        kill_group "$BROWSER_PID"
        BROWSER_PID=
    fi
}

browser_alive() {
    [ -n "${BROWSER_PID:-}" ] && kill -0 "$BROWSER_PID" 2>/dev/null
}

phase_render() {
    which=$1
    logfile="$OUT_DIR/browsing-$which-render.log"
    pidfile="$WORK/$which-render.pid"
    profile="$WORK/profile-$which-render"
    log "$which render phase"
    launch_browser "$which" "$profile" "$BASE/page.html" "$logfile" "$pidfile"
    sleep 0.8
    if ! "$DAILY_BUILD/capture-probe" wait-color --color 0,255,0 --min-pixels 5000 \
            --timeout "$((BROWSER_TIMEOUT * 1000))" --interval 200 >"$OUT_DIR/browsing-$which-render-wait.log" 2>&1; then
        cat "$OUT_DIR/browsing-$which-render-wait.log"
        "$DAILY_BUILD/capture-probe" snapshot --out "$OUT_DIR/browsing-$which-render.ppm" >/dev/null 2>&1 || true
        tail_log "$logfile" 30
        warn "$which did not render the green test page"
        FAILURES=$((FAILURES + 1))
        stop_browser
        return 1
    fi
    if ! "$DAILY_BUILD/capture-probe" watch --duration 1800 --interval 150 \
            --require-change --require-color 0,255,0 --min-pixels 5000 \
            >"$OUT_DIR/browsing-$which-render-watch.log" 2>&1; then
        cat "$OUT_DIR/browsing-$which-render-watch.log"
        warn "$which page did not animate"
        FAILURES=$((FAILURES + 1))
    else
        cat "$OUT_DIR/browsing-$which-render-watch.log"
        printf 'BROWSING %s render ok\n' "$which"
    fi
    if ! browser_alive; then
        tail_log "$logfile" 30
        warn "$which exited during the render phase"
        FAILURES=$((FAILURES + 1))
    fi
    stop_browser
    return 0
}

phase_scroll() {
    which=$1
    logfile="$OUT_DIR/browsing-$which-scroll.log"
    pidfile="$WORK/$which-scroll.pid"
    profile="$WORK/profile-$which-scroll"
    log "$which scroll phase"
    launch_browser "$which" "$profile" "$BASE/long.html" "$logfile" "$pidfile"
    sleep 0.8
    if ! "$DAILY_BUILD/capture-probe" wait-color --color 255,0,0 --min-pixels 3000 \
            --timeout "$((BROWSER_TIMEOUT * 1000))" --interval 200 >"$OUT_DIR/browsing-$which-scroll-wait.log" 2>&1; then
        cat "$OUT_DIR/browsing-$which-scroll-wait.log"
        "$DAILY_BUILD/capture-probe" snapshot --out "$OUT_DIR/browsing-$which-scroll.ppm" >/dev/null 2>&1 || true
        tail_log "$logfile" 30
        warn "$which did not render the long page"
        FAILURES=$((FAILURES + 1))
        stop_browser
        return 1
    fi
    "$DAILY_BUILD/capture-probe" snapshot --out "$WORK/$which-before.ppm" >/dev/null
    "$DAILY_BUILD/xtest-probe" scroll 500 400 down 24 >"$OUT_DIR/browsing-$which-scroll-input.log" 2>&1 || true
    if ! "$DAILY_BUILD/capture-probe" wait-color --color 0,0,255 --min-pixels 3000 \
            --timeout 6000 --interval 200 >"$OUT_DIR/browsing-$which-scroll-blue.log" 2>&1; then
        cat "$OUT_DIR/browsing-$which-scroll-blue.log"
        "$DAILY_BUILD/capture-probe" snapshot --out "$OUT_DIR/browsing-$which-scroll.ppm" >/dev/null 2>&1 || true
        warn "$which did not scroll to the blue section (wheel scroll failed)"
        FAILURES=$((FAILURES + 1))
    else
        "$DAILY_BUILD/capture-probe" snapshot --out "$WORK/$which-after.ppm" >/dev/null
        if cmp -s "$WORK/$which-before.ppm" "$WORK/$which-after.ppm"; then
            cp "$WORK/$which-before.ppm" "$OUT_DIR/browsing-$which-scroll-before.ppm" 2>/dev/null || true
            cp "$WORK/$which-after.ppm" "$OUT_DIR/browsing-$which-scroll-after.ppm" 2>/dev/null || true
            warn "$which screen did not change after scrolling"
            FAILURES=$((FAILURES + 1))
        else
            printf 'BROWSING %s scroll ok\n' "$which"
        fi
    fi
    if ! browser_alive; then
        tail_log "$logfile" 30
        warn "$which exited during the scroll phase"
        FAILURES=$((FAILURES + 1))
    fi
    stop_browser
    return 0
}

phase_video() {
    which=$1
    logfile="$OUT_DIR/browsing-$which-video.log"
    pidfile="$WORK/$which-video.pid"
    profile="$WORK/profile-$which-video"
    log "$which video phase"
    launch_browser "$which" "$profile" "$BASE/video.html" "$logfile" "$pidfile"
    sleep 1.5
    if ! "$DAILY_BUILD/capture-probe" watch --duration 4000 --interval 200 \
            --require-change --min-nonblack-pct 1 \
            >"$OUT_DIR/browsing-$which-video-watch.log" 2>&1; then
        cat "$OUT_DIR/browsing-$which-video-watch.log"
        "$DAILY_BUILD/capture-probe" snapshot --out "$OUT_DIR/browsing-$which-video.ppm" >/dev/null 2>&1 || true
        tail_log "$logfile" 30
        warn "$which did not display a playing video"
        FAILURES=$((FAILURES + 1))
    else
        cat "$OUT_DIR/browsing-$which-video-watch.log"
        printf 'BROWSING %s video ok\n' "$which"
    fi
    if ! browser_alive; then
        tail_log "$logfile" 30
        warn "$which exited during the video phase"
        FAILURES=$((FAILURES + 1))
    fi
    stop_browser
    return 0
}

for browser in $BROWSERS; do
    phase_render "$browser" || true
    phase_scroll "$browser" || true
    phase_video "$browser" || true
done

if [ -n "$SERVER_LOG" ] && [ -f "$SERVER_LOG" ]; then
    new_log=$(log_since "$SERVER_LOG" "$OFFSET" || true)
    if printf '%s\n' "$new_log" | grep -Eq 'present failed|composition failed'; then
        warn "server logged present/composition failures during browsing:"
        printf '%s\n' "$new_log" | grep -E 'present failed|composition failed' >&2 || true
        FAILURES=$((FAILURES + 1))
    fi
fi

if [ "$FAILURES" -eq 0 ]; then
    printf 'DAILY RESULT browsing PASS\n'
    exit 0
fi
printf 'DAILY RESULT browsing FAIL failures=%d\n' "$FAILURES"
exit 1
