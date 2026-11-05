#!/bin/sh
# One command for the full two-stage dominux boot in QEMU/KVM.
#
#   scripts/sessioncheck.sh [--keep] [--display gtk|sdl|vnc=...|none]
#                           [--gpu venus-client|venus|virtio]
#                           [--no-build] [--splash-hold SEC] [--memory MB]
#                           [--password STR] [--transport auto|gpu|putimage]
#                           [--video MODE] [--apps-rootfs DIR] [--evidence DIR]
#
# It kills stale QEMUs, builds the shim and an initramfs with the app rootfs,
# stages the test-only PAM/greeter/session (scripts/session-stage.sh), boots
# headful, and drives the real two-stage boot over QMP:
#
#   1. the stock server and splash are captured before any client maps;
#   2. the real graphical greeter (src/greeter/main.js behind a CLI wrapper)
#      runs outside the chroot on the same display, a password is typed over
#      QMP, and its one JSON line is checked;
#   3. the chroot runs the real `dominux session --attach :0 --session dominux`,
#      so i3, the dominux bar (workspaces/title/clock/gauges), the dominux
#      launcher daemon and a real shell all start through the shipped CLI. The
#      session then opens the launcher with super+d for a second frame.
#
# --gpu venus-client (the default) adds a plain virtio-gpu as card0, which owns
# the console and QMP screendumps, and a venus-capable virtio-gpu-gl as card1,
# whose ICD lets the chroot bar create a wgpu device and allocate an exportable
# dma-buf. The server and greeter keep the stock CPU/lavapipe config. The bar's
# frames reach the server through a test-only mmap + PutImage transport (the
# server cannot sample the cross-device venus blob), and a clock_gettime shim
# avoids an Abseil abort in this kernel (CONFIG_POSIX_TIMERS is off). The
# chroot also gets the WebKit helper processes: the bar's tray host creates a
# webview, and the bar aborts without WebKitNetworkProcess. The venus device
# occasionally wedges its first context; the harness retries a failed boot (up
# to two more boots) for that reason.
#
# --gpu virtio uses one plain virtio-gpu. The bar cannot create a wgpu device
# there (lavapipe cannot allocate the dma-buf), so the bar stage fails;
# the splash, greeter and terminal still run.
#
# Screenshots, the greeter JSON, the i3 tree and the marker log land in
# dist/session-<stamp>/; --keep leaves the VM running for inspection.

set -eu

PROJECT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
REPO=$(CDPATH= cd -- "$PROJECT/../.." && pwd)
KERNEL="$PROJECT/kernel/out/bzImage"
IMAGE="$PROJECT/dist/initramfs-session.cpio.gz"
STAGE="$PROJECT/build/initramfs"
APPS="$PROJECT/build/apps-rootfs"
DISK="$PROJECT/dist/dominux.img"
CONSOLE=/tmp/dominux-console.log
QMP=/tmp/dominux-qmp.sock
QEMU_LOG=/tmp/dominux-qemu.log
DISPLAY_BACKEND=gtk
MEMORY=8192
SPLASH_HOLD=12
PASSWORD=dominux
TRANSPORT=auto
VIDEO_MODE=Virtual-1:1280x800@60
GPU=${SESSIONCHECK_GPU:-venus-client}
EVIDENCE=
KEEP=0
BUILD=1
GZIP_LEVEL=${SESSIONCHECK_GZIP_LEVEL:-1}
RETRY=${SESSIONCHECK_RETRY:-0}

QEMU_PID=
STATUS=0
SPLASH_STATUS=1
GREETER_JSON_STATUS=1
GREETER_VIEW_STATUS=1
SESSION_VIEW_STATUS=1
DESKTOP_STATUS=1
STRUT_STATUS=1
FONT_STATUS=1
BAR_STATUS=1
MARKERS_STATUS=1

usage() {
    sed -n '2,38p' "$0" | sed 's/^# \{0,1\}//'
    exit "${1:-0}"
}

while [ $# -gt 0 ]; do
    case $1 in
        --keep)
            KEEP=1
            shift
            ;;
        --display)
            [ $# -ge 2 ] || { echo "sessioncheck: --display needs a value" >&2; exit 1; }
            DISPLAY_BACKEND=$2
            shift 2
            ;;
        --no-build)
            BUILD=0
            shift
            ;;
        --splash-hold)
            [ $# -ge 2 ] || { echo "sessioncheck: --splash-hold needs a value" >&2; exit 1; }
            SPLASH_HOLD=$2
            shift 2
            ;;
        --memory)
            [ $# -ge 2 ] || { echo "sessioncheck: --memory needs a value" >&2; exit 1; }
            MEMORY=$2
            shift 2
            ;;
        --password)
            [ $# -ge 2 ] || { echo "sessioncheck: --password needs a value" >&2; exit 1; }
            PASSWORD=$2
            shift 2
            ;;
        --transport)
            [ $# -ge 2 ] || { echo "sessioncheck: --transport needs a value" >&2; exit 1; }
            TRANSPORT=$2
            shift 2
            ;;
        --video)
            [ $# -ge 2 ] || { echo "sessioncheck: --video needs a value" >&2; exit 1; }
            VIDEO_MODE=$2
            shift 2
            ;;
        --gpu)
            [ $# -ge 2 ] || { echo "sessioncheck: --gpu needs a value" >&2; exit 1; }
            GPU=$2
            shift 2
            ;;
        --apps-rootfs)
            [ $# -ge 2 ] || { echo "sessioncheck: --apps-rootfs needs a value" >&2; exit 1; }
            APPS=$2
            shift 2
            ;;
        --evidence)
            [ $# -ge 2 ] || { echo "sessioncheck: --evidence needs a value" >&2; exit 1; }
            EVIDENCE=$2
            shift 2
            ;;
        -h|--help)
            usage 0
            ;;
        *)
            echo "sessioncheck: unknown argument: $1" >&2
            usage 1
            ;;
    esac
done

step() {
    echo "sessioncheck: $*"
}

die() {
    echo "sessioncheck: $*" >&2
    exit 1
}

case $SPLASH_HOLD in
    ''|*[!0-9]*) die "--splash-hold must be a whole number of seconds" ;;
esac
case $PASSWORD in
    ''|*[!a-z]*) die "--password must use lowercase letters only (QMP qcodes)" ;;
esac
case $TRANSPORT in
    auto|gpu|putimage) ;;
    *) die "--transport must be auto, gpu or putimage" ;;
esac
case $GPU in
    virtio|venus|venus-client) ;;
    *) die "--gpu must be virtio, venus or venus-client" ;;
esac
if [ "$RETRY" -gt 0 ]; then
    BUILD=0
fi

cleanup() {
    if [ "$KEEP" -eq 0 ] && [ -n "$QEMU_PID" ]; then
        kill "$QEMU_PID" 2>/dev/null || true
        wait "$QEMU_PID" 2>/dev/null || true
    fi
    if [ "$KEEP" -eq 0 ]; then
        rm -f "$QMP"
    fi
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

wait_for_line() {
    pattern=$1
    limit=$2
    waited=0
    while [ "$waited" -lt "$limit" ]; do
        if grep -aFq "$pattern" "$CONSOLE" 2>/dev/null; then
            return 0
        fi
        if [ -n "$QEMU_PID" ] && ! kill -0 "$QEMU_PID" 2>/dev/null; then
            return 1
        fi
        sleep 1
        waited=$((waited + 1))
    done
    return 1
}

marker_value() {
    grep -a "DOMINUX_MARKER: $1 " "$CONSOLE" 2>/dev/null | tail -n 1 |
        sed "s/.*DOMINUX_MARKER: $1 //" | tr -d '\r'
}

marker_count() {
    value=$(grep -acF "DOMINUX_MARKER: $1" "$CONSOLE" 2>/dev/null || true)
    printf '%s' "${value:-0}" | tr -d '\r'
}

shot() {
    python3 "$PROJECT/scripts/qmp.py" "$QMP" screendump "$1"
}

send_key() {
    python3 "$PROJECT/scripts/qmp.py" "$QMP" key "$1" || die "QMP key $1 failed"
}

type_password() {
    keys=$(printf '%s' "$PASSWORD" | sed 's/./& /g')
    for key in $keys; do
        send_key "$key"
        sleep 0.15
    done
    send_key ret
}

show_console() {
    echo "----- console tail -----" >&2
    tail -n 100 "$CONSOLE" >&2 2>/dev/null || true
    echo "----- markers -----" >&2
    grep -a 'DOMINUX_MARKER' "$CONSOLE" >&2 2>/dev/null | tail -n 60 || true
}

step "killing stale QEMU processes"
pkill -f qemu-system-x86_64 2>/dev/null || true
sleep 1

PATH=/sbin:/usr/sbin:$PATH
export PATH

JSREX="$REPO/target/release/jsrex"
[ -x "$JSREX" ] || JSREX="$REPO/target/debug/jsrex"
[ -x "$JSREX" ] || die "jsrex binary not built (target/release/jsrex or target/debug/jsrex)"
[ -f "$KERNEL" ] || die "kernel image not found: $KERNEL"
[ -d "$APPS" ] || die "apps rootfs missing: $APPS; rebuild it with scripts/apps-rootfs.sh --build (podman) or pass --apps-rootfs"
for tool in /bin/sh /usr/bin/i3 /usr/bin/xterm /usr/bin/dbus-daemon /usr/bin/base64 /usr/bin/xwininfo; do
    [ -e "$APPS$tool" ] || die "apps rootfs is missing $tool; rebuild it with scripts/apps-rootfs.sh --build"
done
step "using app rootfs $APPS ($(du -sh "$APPS" 2>/dev/null | cut -f1))"

if [ "$BUILD" -eq 1 ]; then
    step "building the native shim"
    make -C "$PROJECT/native" >/dev/null
    step "building $IMAGE (stage 1: server, splash, greeter)"
    rm -f "$IMAGE"
    if [ "$GPU" = venus ] || [ "$GPU" = venus-client ]; then
        sh "$PROJECT/scripts/make-initramfs.sh" \
            --jsrex "$JSREX" \
            --out "$IMAGE" \
            --venus \
            --icd /usr/share/vulkan/icd.d/lvp_icd.json
        # make-initramfs's venus mode rewrites scanout=prime, which this server
        # blocks on. The stock config is restored below, after either build path.
    else
        sh "$PROJECT/scripts/make-initramfs.sh" \
            --jsrex "$JSREX" \
            --out "$IMAGE" \
            --icd /usr/share/vulkan/icd.d/lvp_icd.json
    fi
else
    [ -d "$STAGE" ] || die "--no-build needs an unpacked $STAGE"
fi

if [ "$GPU" = venus ] || [ "$GPU" = venus-client ]; then
    # Keep the stock CPU scanout and lavapipe for the server and the greeter;
    # only the chroot clients use the venus ICD (staged by session-stage).
    cp "$PROJECT/rootfs/etc/dominux.json" "$STAGE/etc/dominux.json"
fi

step "staging PAM, accounts, the greeter (stage 1) and the session (stage 2)"
CLIENT_ICD=lvp_icd.json
if [ "$GPU" = venus ] || [ "$GPU" = venus-client ]; then CLIENT_ICD=virtio_icd.json; fi
sh "$PROJECT/scripts/session-stage.sh" "$STAGE" --hold "$SPLASH_HOLD" --transport "$TRANSPORT" \
    --client-icd "$CLIENT_ICD" --desktop "$APPS" --jsrex "$JSREX"

step "mastering the stage-2 desktop image ($DISK)"
sh "$PROJECT/scripts/build-image.sh" --rootfs "$APPS" --out "$DISK"

step "repacking $IMAGE (gzip -$GZIP_LEVEL)"
rm -f "$IMAGE"
( cd "$STAGE" && find . -print | cpio -o -H newc 2>/dev/null | gzip -"$GZIP_LEVEL" ) >"$IMAGE"
[ -s "$IMAGE" ] || die "failed to create $IMAGE"

if [ -z "$EVIDENCE" ]; then
    EVIDENCE="$PROJECT/dist/session-$(date +%Y%m%d-%H%M%S)"
fi
mkdir -p "$EVIDENCE/splash"
rm -f "$EVIDENCE"/*.png "$EVIDENCE"/*.json "$EVIDENCE"/*.log "$EVIDENCE/summary.txt" "$EVIDENCE/splash"/*

step "booting $IMAGE (display=$DISPLAY_BACKEND, gpu=$GPU)"
rm -f "$CONSOLE" "$QMP"
DISPLAY=${DISPLAY:-:0}
export DISPLAY
QEMU_DISPLAY=$DISPLAY_BACKEND
if { [ "$GPU" = venus ] || [ "$GPU" = venus-client ]; } && [ "$DISPLAY_BACKEND" = gtk ]; then
    QEMU_DISPLAY=gtk,gl=on
fi
QEMU_GPU="--gpu virtio"
if [ "$GPU" = venus ] || [ "$GPU" = venus-client ]; then
    QEMU_GPU="--gpu $GPU"
fi
sh "$PROJECT/scripts/run-qemu.sh" \
    --kernel "$KERNEL" \
    --initrd "$IMAGE" \
    --disk "$DISK" \
    --memory "$MEMORY" \
    --append "video=$VIDEO_MODE" \
    $QEMU_GPU \
    --display "$QEMU_DISPLAY" >"$QEMU_LOG" 2>&1 &
QEMU_PID=$!

if ! wait_for_line "DOMINUX_MARKER: X11_LISTENING" 180; then
    step "FAIL: the X server did not listen within 180s"
    show_console
    STATUS=1
fi

if [ "$STATUS" -eq 0 ] && ! wait_for_line "DOMINUX_MARKER: SPLASH_READY" 30; then
    step "FAIL: the splash never reported ready"
    show_console
    STATUS=1
fi

if [ "$STATUS" -eq 0 ]; then
    sleep 2
    step "capturing stage 1 (splash)"
    index=0
    while [ "$index" -lt 3 ]; do
        shot "$EVIDENCE/splash/frame-$(printf '%04d' "$index").png" || { STATUS=1; break; }
        index=$((index + 1))
        sleep 1
    done
fi

if [ "$STATUS" -eq 0 ] && ! wait_for_line "DOMINUX_MARKER: GREETER_STARTED" 40; then
    step "FAIL: the greeter was never started"
    show_console
    STATUS=1
fi

if [ "$STATUS" -eq 0 ] && ! wait_for_line "DOMINUX_MARKER: GREETER_FIRST_FRAME" 180; then
    step "FAIL: the greeter never presented a frame"
    show_console
    STATUS=1
fi

if [ "$STATUS" -eq 0 ]; then
    sleep 2
    step "capturing stage 2 (greeter)"
    shot "$EVIDENCE/greeter.png" || STATUS=1
fi

if [ "$STATUS" -eq 0 ]; then
    step "typing the password over QMP"
    type_password
fi

if [ "$STATUS" -eq 0 ] && ! wait_for_line "DOMINUX_MARKER: GREETER_RESULT" 120; then
    step "FAIL: the greeter did not return a result within 120s"
    show_console
    STATUS=1
fi

GREETER_LINE=$(marker_value GREETER_RESULT)
GREETER_EXITED=$(marker_value GREETER_EXITED)
GREETER_LINES=$(marker_value GREETER_LINES)
if [ "$STATUS" -eq 0 ]; then
    printf '%s\n' "$GREETER_LINE" >"$EVIDENCE/greeter.json"
    step "greeter exited=$GREETER_EXITED lines=$GREETER_LINES result=$GREETER_LINE"
    if [ "$GREETER_EXITED" = "0" ] && [ "$GREETER_LINES" = "1" ]; then
        case $GREETER_LINE in
            *'"action":"login"'*'"user":"dominux"'*'"uid":1000'*) GREETER_JSON_STATUS=0 ;;
        esac
    fi
    if [ "$GREETER_JSON_STATUS" -ne 0 ]; then
        step "FAIL: the greeter did not return exactly one dominux login line"
        STATUS=1
    fi
fi

if [ "$GREETER_JSON_STATUS" -eq 0 ] && ! wait_for_line "DOMINUX_MARKER: SESSION_STARTED" 60; then
    step "FAIL: the session never started"
    show_console
    STATUS=1
fi

if [ "$STATUS" -eq 0 ] && ! wait_for_line "DOMINUX_MARKER: SESSION_READY" 180; then
    step "FAIL: the session never reported ready"
    show_console
    STATUS=1
fi

if [ "$STATUS" -eq 0 ] && ! wait_for_line "DOMINUX_MARKER: TERM_STARTED" 30; then
    step "warning: the terminal payload never reported TERM_STARTED"
fi

if [ "$STATUS" -eq 0 ]; then
    sleep 3
    step "capturing stage 3 (i3 + bar + terminal)"
    shot "$EVIDENCE/session.png" || STATUS=1
fi

if [ "$STATUS" -eq 0 ]; then
    step "opening the dominux launcher over QMP (super+d)"
    python3 "$PROJECT/scripts/qmp.py" "$QMP" chord meta_l d || true
    sleep 3
    shot "$EVIDENCE/session-launcher.png" || true
    python3 "$PROJECT/scripts/qmp.py" "$QMP" key esc || true
    sleep 1
fi

if [ "$STATUS" -eq 0 ] && ! wait_for_line "DOMINUX_MARKER: I3_TREE_B64_END" 30; then
    step "warning: the i3 tree dump did not finish"
fi
if [ "$STATUS" -eq 0 ]; then
    python3 "$PROJECT/scripts/sessioncheck.py" tree "$CONSOLE" --out "$EVIDENCE/i3-tree.json" \
        || step "warning: could not unpack the i3 tree"
fi

grep -a 'DOMINUX_MARKER\|^dominux bar:\|^session:' "$CONSOLE" >"$EVIDENCE/markers.log" 2>/dev/null || true
cp "$CONSOLE" "$EVIDENCE/console.log" 2>/dev/null || true
cp "$QEMU_LOG" "$EVIDENCE/qemu.log" 2>/dev/null || true

step "checking the splash"
[ -f "$EVIDENCE/splash/frame-0000.png" ] || for frame in "$EVIDENCE"/splash/frame-*.png; do
    [ -f "$frame" ] && cp "$frame" "$EVIDENCE/splash/frame-0000.png" && break
done
if [ -f "$EVIDENCE/splash/frame-0000.png" ] &&
    sh "$PROJECT/scripts/bootview.sh" check --dir "$EVIDENCE/splash" --splash-only; then
    SPLASH_STATUS=0
    cp "$EVIDENCE/splash/splash-best.png" "$EVIDENCE/splash.png" 2>/dev/null || true
else
    STATUS=1
fi

step "checking the greeter frame"
if [ -f "$EVIDENCE/greeter.png" ] &&
    python3 "$PROJECT/scripts/sessioncheck.py" greeter "$EVIDENCE/greeter.png"; then
    GREETER_VIEW_STATUS=0
else
    STATUS=1
fi

BAR_LOG=$(marker_value BAR_LOG)
BAR_WINDOW=$(marker_value BAR_WINDOW)
TERM_WINDOW=$(marker_value TERM_WINDOW)
BAR_HEIGHT=$(printf '%s\n' "$BAR_WINDOW" | sed -n 's/.*Height=\([0-9][0-9]*\).*/\1/p')
BAR_WIDTH=$(printf '%s\n' "$BAR_WINDOW" | sed -n 's/.*Width=\([0-9][0-9]*\).*/\1/p')
TERM_Y=$(printf '%s\n' "$TERM_WINDOW" | sed -n 's/.*Absolute upper-left Y=\([0-9-]*\).*/\1/p')
TERM_WIDTH=$(printf '%s\n' "$TERM_WINDOW" | sed -n 's/.*Width=\([0-9][0-9]*\).*/\1/p')
TERM_HEIGHT=$(printf '%s\n' "$TERM_WINDOW" | sed -n 's/.*Height=\([0-9][0-9]*\).*/\1/p')
[ -n "$BAR_HEIGHT" ] || BAR_HEIGHT=$(printf '%s\n' "$BAR_LOG" | sed -n 's/.*[ ]\([0-9][0-9]*\)x\([0-9][0-9]*\)+.*/\2/p')

step "checking the session frame (bar height ${BAR_HEIGHT:-unknown})"
if [ -f "$EVIDENCE/session.png" ] && [ -n "${BAR_HEIGHT:-}" ] &&
    python3 "$PROJECT/scripts/sessioncheck.py" session "$EVIDENCE/session.png" --bar-height "$BAR_HEIGHT"; then
    SESSION_VIEW_STATUS=0
else
    STATUS=1
fi

step "checking the desktop wallpaper below the bar"
if [ -f "$EVIDENCE/session.png" ] && [ -n "${BAR_HEIGHT:-}" ] &&
    python3 "$PROJECT/scripts/sessioncheck.py" desktop "$EVIDENCE/session.png" --bar-height "$BAR_HEIGHT"; then
    DESKTOP_STATUS=0
else
    STATUS=1
fi

if [ -n "${BAR_HEIGHT:-}" ] && [ -n "${TERM_Y:-}" ] && [ "$TERM_Y" -ge "$BAR_HEIGHT" ] 2>/dev/null; then
    STRUT_STATUS=0
    step "strut: terminal top y=$TERM_Y >= bar height $BAR_HEIGHT (${TERM_WIDTH}x${TERM_HEIGHT})"
else
    step "FAIL: the terminal does not start below the bar (term y=${TERM_Y:-?} bar=${BAR_HEIGHT:-?})"
    STATUS=1
fi

if grep -aqF "DOMINUX_MARKER: FONT_TTF" "$CONSOLE" 2>/dev/null; then
    FONT_STATUS=0
fi

case $BAR_LOG in
    *' top '*|*' bottom '*) BAR_STATUS=0 ;;
esac

MARKERS_STATUS=0
for marker in X11_LISTENING SPLASH_READY GREETER_STARTED GREETER_FIRST_FRAME GREETER_LOGIN SESSION_STARTED WM_READY BAR_STARTED TERM_STARTED SESSION_READY FONT_TTF BAR_BACKEND; do
    if ! grep -aqF "DOMINUX_MARKER: $marker" "$CONSOLE" 2>/dev/null; then
        MARKERS_STATUS=1
        step "FAIL: missing marker $marker"
    fi
done
if [ "$(marker_count X11_LISTENING)" != "1" ]; then
    MARKERS_STATUS=1
    step "FAIL: the server listened $(marker_count X11_LISTENING) times (it must never restart)"
fi
if grep -aFq "DOMINUX_MARKER: FAIL" "$CONSOLE" 2>/dev/null; then
    MARKERS_STATUS=1
    step "FAIL: the guest reported a failure marker"
    grep -a "DOMINUX_MARKER: FAIL" "$CONSOLE" | tail -n 5
fi

[ "$MARKERS_STATUS" -eq 0 ] || STATUS=1
[ "$FONT_STATUS" -eq 0 ] || { step "FAIL: the bar did not load the Nerd Font"; STATUS=1; }
[ "$BAR_STATUS" -eq 0 ] || { step "FAIL: the bar did not report its wgpu backend"; STATUS=1; }

{
    echo "=========================== sessioncheck summary ==========================="
    echo "command:   scripts/sessioncheck.sh (display=$DISPLAY_BACKEND, gpu=$GPU, hold=${SPLASH_HOLD}s, transport=$TRANSPORT, video=$VIDEO_MODE)"
    echo "retry:     $RETRY boot(s)"
    echo "image:     $IMAGE"
    echo "app rootfs: $APPS"
    echo "console:   $CONSOLE"
    echo "qemu log:  $QEMU_LOG"
    echo "evidence:  $EVIDENCE"
    echo "splash:    $([ "$SPLASH_STATUS" -eq 0 ] && echo PASS || echo FAIL)  $EVIDENCE/splash.png"
    echo "greeter:   $([ "$GREETER_JSON_STATUS" -eq 0 ] && echo PASS || echo FAIL)  $EVIDENCE/greeter.json"
    echo "greeter view: $([ "$GREETER_VIEW_STATUS" -eq 0 ] && echo PASS || echo FAIL)  $EVIDENCE/greeter.png"
    echo "session view: $([ "$SESSION_VIEW_STATUS" -eq 0 ] && echo PASS || echo FAIL)  $EVIDENCE/session.png"
    echo "wallpaper:  $([ "$DESKTOP_STATUS" -eq 0 ] && echo PASS || echo FAIL)  $EVIDENCE/session.png"
    echo "strut:     $([ "$STRUT_STATUS" -eq 0 ] && echo PASS || echo FAIL)  terminal y=${TERM_Y:-?} bar=${BAR_HEIGHT:-?}"
    echo "bar font:  $([ "$FONT_STATUS" -eq 0 ] && echo PASS || echo FAIL)  $(marker_value FONT_PROBE)"
    echo "bar:       $([ "$BAR_STATUS" -eq 0 ] && echo PASS || echo FAIL)  ${BAR_LOG:-missing}"
    echo "markers:   $([ "$MARKERS_STATUS" -eq 0 ] && echo PASS || echo FAIL)"
    echo "result:    $([ "$STATUS" -eq 0 ] && echo PASS || echo FAIL)"
    echo "--- greeter JSON ---"
    cat "$EVIDENCE/greeter.json" 2>/dev/null || echo "(none)"
    echo "--- stage markers ---"
    grep -a 'DOMINUX_MARKER: \(X11_LISTENING\|SPLASH_READY\|GREETER_STARTED\|GREETER_FIRST_FRAME\|GREETER_LOGIN\|GREETER_EXITED\|SESSION_STARTED\|WM_READY\|BAR_STARTED\|BAR_BACKEND\|BAR_WINDOW\|TERM_WINDOW\|TERM_STARTED\|SESSION_READY\|FONT_PROBE\|FONT_TTF\)' \
        "$CONSOLE" 2>/dev/null || echo "(none)"
    echo "--- evidence ---"
    echo "$EVIDENCE/console.log       raw serial log"
    echo "$EVIDENCE/markers.log       marker/session log"
    echo "$EVIDENCE/greeter.json      greeter stdout"
    echo "$EVIDENCE/i3-tree.json      i3 layout tree"
    echo "$EVIDENCE/splash.png        best splash frame"
    echo "$EVIDENCE/greeter.png       greeter frame"
    echo "$EVIDENCE/session.png       session frame"
    echo "$EVIDENCE/session-launcher.png  dominux launcher frame (super+d)"
} | tee "$EVIDENCE/summary.txt"

if [ "$STATUS" -ne 0 ] && [ "$RETRY" -lt 2 ] && [ -n "$QEMU_PID" ]; then
    echo "sessioncheck: boot attempt $((RETRY + 1)) failed; retrying (the venus device wedges its first context)"
    kill "$QEMU_PID" 2>/dev/null || true
    wait "$QEMU_PID" 2>/dev/null || true
    QEMU_PID=
    rm -f "$QMP"
    set -- --no-build --display "$DISPLAY_BACKEND" --gpu "$GPU" --splash-hold "$SPLASH_HOLD" \
        --memory "$MEMORY" --password "$PASSWORD" --transport "$TRANSPORT" --video "$VIDEO_MODE" \
        --apps-rootfs "$APPS"
    if [ "$KEEP" -eq 1 ]; then
        set -- "$@" --keep
    fi
    SESSIONCHECK_RETRY=$((RETRY + 1)) exec sh "$0" "$@"
fi

if [ "$KEEP" -eq 1 ]; then
    echo "sessioncheck: leaving QEMU running (pid $QEMU_PID); QMP is $QMP"
    echo "sessioncheck: stop it with pkill -f qemu-system-x86_64"
    QEMU_PID=
fi

exit "$STATUS"
