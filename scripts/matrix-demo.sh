#!/bin/sh
# matrix-demo — boot the nested dominux server, apply the Matrix theme, launch a
# fixed cast, then capture a desktop tour and interaction before/after pairs.
#
#   scripts/matrix-demo.sh [--display N] [--skip-browser] [--keep]
#
# Screenshots land in $DOMINUX_SCREENS (default /tmp/dominux-screens). The server log, per-capture GetImage
# histograms and the generated wallpaper/page/terminal stay under
# /tmp/vq-matrix-demo-N. Requires podman, localhost/dominux-apps:latest,
# python3 with Pillow and a host DISPLAY the nested window can open on (:0).

set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
JSREX="$ROOT/../../target/release/jsrex"
IMAGE=localhost/dominux-apps:latest
SCREENS=${DOMINUX_SCREENS:-/tmp/dominux-screens}
HOST_DISPLAY=${DISPLAY:-:0}
DISPLAY_NUM=
BROWSER=1
KEEP=0
WORK=
SERVER_PID=

die() { printf 'matrix-demo: %s\n' "$*" >&2; exit 1; }
note() { printf 'matrix-demo: %s\n' "$*"; }

while [ $# -gt 0 ]; do
    case $1 in
        --display) [ $# -ge 2 ] || die "--display needs a value"; DISPLAY_NUM=$2; shift 2 ;;
        --skip-browser) BROWSER=0; shift ;;
        --keep) KEEP=1; shift ;;
        -h|--help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) die "unknown argument: $1" ;;
    esac
done

pick_display() {
    number=${DISPLAY_NUM:-81}
    while [ -e "/tmp/.X${number}-lock" ] || [ -e "/tmp/.X11-unix/X${number}" ]; do
        number=$((number + 1))
    done
    printf '%s' "$number"
}
container_name() { printf 'vq-%s-%s' "$1" "$DISPLAY_NUM"; }
host_do() { DISPLAY=":$DISPLAY_NUM" "$@"; }
i3_msg() { podman exec "$(container_name i3)" i3-msg "$1" >/dev/null 2>&1 || true; }
run_app() {
    name=$1
    shift
    podman rm -f "$name" >/dev/null 2>&1 || true
    podman run -d --name "$name" --network none --ipc=host \
        -v /tmp/.X11-unix:/tmp/.X11-unix -v "$WORK:/theme:ro" \
        -e DISPLAY=":$DISPLAY_NUM" -e HOME=/tmp -e NO_AT_BRIDGE=1 -e GDK_CORE_DEVICE_EVENTS=1 \
        "$IMAGE" "$@" >/dev/null
}

wait_window() {
    tries=${2:-100}
    index=0
    while [ "$index" -lt "$tries" ]; do
        if host_do xdotool search --name "$1" >/dev/null 2>&1; then return 0; fi
        sleep 0.25
        index=$((index + 1))
    done
    return 1
}
capture() {
    python3 "$ROOT/scripts/xwdump.py" --socket "/tmp/.X11-unix/X$DISPLAY_NUM" \
        --out "$WORK/$1.ppm" >"$WORK/xwdump-$1.log" 2>&1
    python3 - "$WORK/$1.ppm" "$SCREENS/$1.png" <<'PY'
import sys
from PIL import Image
Image.open(sys.argv[1]).save(sys.argv[2])
PY
    note "captured $SCREENS/$1.png"
}
cleanup() {
    [ "$KEEP" -eq 1 ] && { note "keeping :$DISPLAY_NUM pid $SERVER_PID"; return 0; } || true
    for tool in i3 term browser xterm2 xeyes; do podman rm -f "$(container_name "$tool")" >/dev/null 2>&1 || true; done
    [ -n "$SERVER_PID" ] && kill "$SERVER_PID" >/dev/null 2>&1 || true
    sleep 1
    [ -n "$SERVER_PID" ] && kill -9 "$SERVER_PID" >/dev/null 2>&1 || true
    rm -f "/tmp/.X${DISPLAY_NUM}-lock" "/tmp/.X11-unix/X${DISPLAY_NUM}"
}
generate_wallpaper() {
    python3 - "$WORK/wallpaper.ppm" <<'PY'
import random, sys
w, h = 1280, 800
random.seed(42)
px = [[(0, 0, 0)] * w for _ in range(h)]
for i in range(0, w, 40):
    for y in range(h): px[y][i] = (0, 28, 10)
for i in range(0, h, 40):
    for x in range(w): px[i][x] = (0, 28, 10)
for _ in range(180):
    x = random.randrange(w); length = random.randrange(40, 260); start = random.randrange(-length, h)
    for step in range(length):
        y = start + step
        if 0 <= y < h:
            heat = step / length
            c = (180, 255, 190) if heat > .86 else (0, 255, 65) if heat > .6 else (0, int(40 + 150 * heat), int(10 + 30 * heat))
            px[y][x] = c
            if random.random() < .25 and x + 1 < w: px[y][x + 1] = tuple(v // 3 for v in c)
with open(sys.argv[1], 'wb') as f:
    f.write(b'P6\n%d %d\n255\n' % (w, h))
    for y in range(h):
        row = bytearray(w * 3)
        for x in range(w): row[x * 3:x * 3 + 3] = bytes(px[y][x])
        f.write(row)
PY
}
generate_cast_files() {
    cp "$ROOT/rootfs/apps/matrix-i3.conf" "$WORK/matrix-i3.conf"
    cp "$ROOT/rootfs/apps/matrix-i3status.conf" "$WORK/matrix-i3status.conf"
    cat >"$WORK/rain.sh" <<'EOF'
#!/bin/sh
while :; do
    printf '%s  follow the white rabbit\n' "$(date '+%H:%M:%S')"
    sleep 2
done
EOF
    chmod 0755 "$WORK/rain.sh"
    python3 - "$WORK" <<'PY'
import pathlib, sys, urllib.parse
html = """<!doctype html><html><head><meta charset="utf-8"><title>Wake up, Neo - Matrix</title><style>
html,body{margin:0;background:#000;color:#00ff41;font:16px/1.55 "DejaVu Sans Mono",monospace}
body{padding:2rem}h1{margin:0 0 1rem;font-size:2rem;letter-spacing:.22em;text-shadow:0 0 10px #00ff41}
pre{color:#00cc33;line-height:1.25}.wake{color:#eaffea}.path{color:#00aa22}
</style></head><body><h1>WAKE UP, NEO ...</h1><p class="wake">The Matrix has you.</p><pre>
01001000 01100101 01101100 01101100 01101111
10110100 00101101 11010010 00110101 00101001
01010100 01101000 01100101 01110010 01100101
</pre><p class="wake">$ whoami<br>neo</p><p>Follow the white rabbit.</p>
<p class="path">There is no spoon.</p></body></html>"""
work = pathlib.Path(sys.argv[1])
(work / 'page.html').write_text(html)
(work / 'page.url').write_text('data:text/html;charset=utf-8,' + urllib.parse.quote(html))
PY
    cat >"$WORK/terminal.py" <<'PY'
import os, pty, sys, gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gtk, Gdk, GLib
CSS = b"""window, textview, textview text { background-color: #000000; color: #00ff41;
 font-family: 'DejaVu Sans Mono'; font-size: 12pt; }"""
pid, fd = pty.fork()
if pid == 0: os.execvp('sh', ['sh', '-c', '/theme/rain.sh & exec bash --norc -i'])
window = Gtk.Window(title=sys.argv[1] if len(sys.argv) > 1 else 'matrix-term')
view = Gtk.TextView(); view.set_editable(False); view.set_cursor_visible(False)
view.set_monospace(True); view.set_wrap_mode(Gtk.WrapMode.CHAR); window.add(view)
window.set_default_size(700, 600)
provider = Gtk.CssProvider(); provider.load_from_data(CSS)
Gtk.StyleContext.add_provider_for_screen(window.get_screen(), provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
buffer = view.get_buffer()
def append(text):
    buffer.insert(buffer.get_end_iter(), text)
    view.scroll_mark_onscreen(buffer.create_mark(None, buffer.get_end_iter(), False))
    return False
def on_output(fd, condition):
    data = os.read(fd, 4096)
    if data: GLib.idle_add(append, data.decode('utf-8', 'replace'))
    return bool(data)
def on_key(widget, event):
    name = Gdk.keyval_name(event.keyval)
    if name == 'Return': os.write(fd, b'\r'); return True
    if name == 'BackSpace': os.write(fd, b'\x7f'); return True
    if event.string: os.write(fd, event.string.encode()); return True
    return False
GLib.io_add_watch(fd, GLib.IO_IN, on_output)
window.connect('key-press-event', on_key); window.connect('destroy', Gtk.main_quit)
window.show_all(); Gtk.main()
PY
    chmod 0644 "$WORK/terminal.py"
}
start_server() {
    rm -f "/tmp/.X${DISPLAY_NUM}-lock" "/tmp/.X11-unix/X${DISPLAY_NUM}"
    DISPLAY=$HOST_DISPLAY DOMINUX_DUMP_FRAME="$WORK/frames/frame.ppm" DOMINUX_DUMP_EVERY=1 \
        "$JSREX" run "$ROOT/src/main.js" -- ":$DISPLAY_NUM" -noauth -nested \
        >"$WORK/server.log" 2>&1 &
    SERVER_PID=$!
    for index in $(seq 1 40); do [ -S "/tmp/.X11-unix/X$DISPLAY_NUM" ] && return 0; sleep 0.1; done
    die "server did not create X$DISPLAY_NUM (see $WORK/server.log)"
}

start_i3() {
    podman run -d --name "$(container_name i3)" --network none --ipc=host \
        -v /tmp/.X11-unix:/tmp/.X11-unix -v "$WORK:/theme:ro" \
        -e DISPLAY=":$DISPLAY_NUM" -e HOME=/tmp \
        "$IMAGE" i3 -c /theme/matrix-i3.conf >/dev/null
    sleep 1
    running=$(podman inspect -f '{{.State.Running}}' "$(container_name i3)" 2>/dev/null || printf false)
    [ "$running" = true ] || die "i3 exited (podman logs $(container_name i3))"
}
set_wallpaper() {
    if command -v feh >/dev/null 2>&1; then
        host_do feh --no-fehbg --bg-fill "$WORK/wallpaper.ppm" >/dev/null 2>&1 \
            || note "feh could not set the PPM (MIT-SHM); falling back to a solid root"
    fi
    host_do xsetroot -solid '#001500' >/dev/null 2>&1 || note "xsetroot failed"
}

start_cast() {
    run_app "$(container_name term)" python3 /theme/terminal.py matrix-term
    wait_window 'matrix-term' 100 || note "terminal did not map"
    if [ "$BROWSER" -eq 1 ]; then
        page_url=$(cat "$WORK/page.url")
        run_app "$(container_name browser)" chromium --no-sandbox --test-type --disable-dev-shm-usage \
            --user-data-dir=/tmp/vq-chromium --no-first-run --no-default-browser-check \
            --window-size=900,650 "$page_url"
        wait_window 'Wake up, Neo' 150 || note "chromium did not map"
    fi
}

tour_desktop() {
    sleep 3
    capture 01-desktop
}

tour_pointer_and_typing() {
    podman exec "$(container_name i3)" xdotool mousemove 8 8 >/dev/null 2>&1 || true
    sleep 0.3
    capture 02-pointer-before
    podman exec "$(container_name i3)" xdotool mousemove 250 400 >/dev/null 2>&1 || true
    sleep 0.3
    capture 03-pointer-after
    podman exec "$(container_name term)" pkill -f rain.sh >/dev/null 2>&1 || true
    podman exec "$(container_name i3)" xdotool click 1 >/dev/null 2>&1 || true
    i3_msg '[title="matrix-term"] focus'
    sleep 0.5
    podman exec "$(container_name i3)" xdotool type --delay 90 'echo wake up, neo' >/dev/null 2>&1 || true
    podman exec "$(container_name i3)" xdotool key Return >/dev/null 2>&1 || true
    sleep 1
    capture 04-terminal-typing
}

tour_browser() {
    [ "$BROWSER" -eq 1 ] || return 0
    i3_msg '[title="Wake up, Neo.*"] focus'
    sleep 0.5
    capture 05-browser-page
}

tour_workspace() {
    i3_msg '[title="matrix-term"] move container to workspace 2'
    i3_msg 'workspace 2'
    sleep 1.2
    capture 06-workspace-2
    i3_msg 'workspace 1'
    sleep 0.8
}

tour_resize() {
    [ "$BROWSER" -eq 1 ] || return 0
    i3_msg '[title="Wake up, Neo.*"] focus'
    i3_msg 'floating enable'
    i3_msg 'resize set 820 620'
    i3_msg 'move position 160 90'
    sleep 1.2
    capture 07-browser-resized
}

tour_window_lifecycle() {
    run_app "$(container_name xeyes)" xclock -geometry 320x240
    wait_window 'xclock' 60 || note "xclock did not map"
    sleep 1
    capture 09-window-opened
    podman rm -f "$(container_name xeyes)" >/dev/null 2>&1 || true
    sleep 1.2
    capture 10-window-closed
}

main() {
    note "host display $HOST_DISPLAY, nested display :$DISPLAY_NUM"
    WORK=/tmp/vq-matrix-demo-$DISPLAY_NUM
    rm -rf "$WORK"
    mkdir -p "$WORK/frames" "$SCREENS"
    rm -f "$SCREENS"/[0-9][0-9]-*.png
    [ -x "$JSREX" ] || die "missing jsrex binary at $JSREX"
    podman image exists "$IMAGE" || die "missing image $IMAGE"
    trap cleanup EXIT INT TERM
    generate_wallpaper
    generate_cast_files
    start_server
    start_i3
    set_wallpaper
    start_cast
    tour_desktop
    tour_pointer_and_typing
    tour_browser
    tour_workspace
    tour_resize
    tour_window_lifecycle
    note "done; server log: $WORK/server.log"
}

DISPLAY_NUM=$(pick_display)
main
