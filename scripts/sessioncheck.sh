#!/bin/sh
# One command for the full two-stage dominux boot in QEMU/KVM.
#
#   scripts/sessioncheck.sh [--keep] [--display gtk|sdl|vnc=...|none]
#                           [--gpu venus-client|venus|virtio]
#                           [--no-build] [--splash-hold SEC] [--memory MB]
#                           [--password STR] [--transport auto|gpu|putimage]
#                           [--video MODE] [--apps-rootfs DIR] [--evidence DIR]
#                           [--jsrex PATH]
#
# Every boot stage has a deadline measured from earlier runs (see the WATCH
# table below); SESSIONCHECK_TIMEOUT_SCALE=200 doubles them when the host is
# slow. A stage that stalls is reported after its deadline, and a guest failure
# marker stops the wait immediately instead of burning the full timeout.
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
# webview, and the bar aborts without WebKitNetworkProcess. The bar requests a
# Vulkan-only wgpu instance (the GL backend opened card0 and wedged the first
# venus device), so a failed boot is a real failure, not a retry.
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
JSREX_OVERRIDE=
TIMEOUT_SCALE=${SESSIONCHECK_TIMEOUT_SCALE:-100}
RUN_START=0
T_X11=0
T_SPLASH=0
T_GREETER_START=0
T_GREETER_FRAME=0
T_GREETER_RESULT=0
T_SESSION_START=0
T_SESSION_READY=0
T_TERM=0
T_TREE=0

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
        --jsrex)
            [ $# -ge 2 ] || { echo "sessioncheck: --jsrex needs a value" >&2; exit 1; }
            JSREX_OVERRIDE=$2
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

# Deadlines measured from every boot in dist/session-*:
#   X11 3-8s, splash ~5s, greeter started hold+7s, first frame +1s,
#   result +2s, session started <5s, session ready 30-37s (73s once when the
#   bar restarted three times). Each deadline is the observed maximum + ~30%.
watch() {
    printf '%s' $((($1 * TIMEOUT_SCALE + 99) / 100))
}

setup_watches() {
    T_X11=$(watch 30)
    T_SPLASH=$(watch 15)
    T_GREETER_START=$(watch $((SPLASH_HOLD + 25)))
    T_GREETER_FRAME=$(watch 20)
    T_GREETER_RESULT=$(watch 20)
    T_SESSION_START=$(watch 20)
    T_SESSION_READY=$(watch 45)
    T_TERM=$(watch 15)
    T_TREE=$(watch 15)
}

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

FATAL_RE='DOMINUX_MARKER: FAIL|Kernel panic|bar exited; giving up|chroot: can.t execute'

fatal_console() {
    grep -aqE "$FATAL_RE" "$CONSOLE" 2>/dev/null
}

record_timing() {
    if [ -n "${EVIDENCE:-}" ] && [ -d "$EVIDENCE" ]; then
        printf '%s %s %s\n' "$1" "$2" "$3" >>"$EVIDENCE/timings.txt"
    fi
}

# wait_for_line PATTERN LIMIT [LABEL [EVIDENCE_SECONDS]]
# Returns 0 when seen, 1 on timeout, 2 on a guest failure marker, 3 if QEMU died.
wait_for_line() {
    wfl_pattern=$1
    wfl_limit=$2
    wfl_label=${3:-$1}
    wfl_evidence=${4:-?}
    wfl_waited=0
    step "waiting for $wfl_label (deadline ${wfl_limit}s, evidence ~${wfl_evidence}s)"
    while [ "$wfl_waited" -lt "$wfl_limit" ]; do
        if grep -aFq "$wfl_pattern" "$CONSOLE" 2>/dev/null; then
            step "$wfl_label ready after ${wfl_waited}s"
            record_timing "$wfl_label" "$wfl_waited" "$wfl_limit"
            return 0
        fi
        if fatal_console; then
            step "FAIL: the guest reported a fatal state while waiting for $wfl_label"
            grep -aE "$FATAL_RE" "$CONSOLE" | tail -n 5 >&2 || true
            record_timing "$wfl_label" "$wfl_waited" "$wfl_limit"
            return 2
        fi
        if [ -n "$QEMU_PID" ] && ! kill -0 "$QEMU_PID" 2>/dev/null; then
            step "FAIL: QEMU exited while waiting for $wfl_label"
            record_timing "$wfl_label" "$wfl_waited" "$wfl_limit"
            return 3
        fi
        sleep 1
        wfl_waited=$((wfl_waited + 1))
        if [ $((wfl_waited % 10)) -eq 0 ]; then
            step "still waiting for $wfl_label (${wfl_waited}s/${wfl_limit}s)"
        fi
    done
    step "FAIL: $wfl_label did not appear within ${wfl_limit}s"
    record_timing "$wfl_label" "$wfl_waited" "$wfl_limit"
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

has_gpu() {
    [ -x "$1" ] || return 1
    "$1" eval 'console.log(typeof navigator !== "undefined" && navigator.gpu ? "GPU_OK" : "GPU_MISSING")' 2>/dev/null | grep -q GPU_OK
}

# `cargo build --release -p rt-cli` and the release artifact step both write
# target/release/jsrex; the QuickJS artifact has no navigator.gpu, and staging
# it makes the bar exit at once. Pick a binary that actually has the feature.
pick_jsrex() {
    if [ -n "$JSREX_OVERRIDE" ]; then
        has_gpu "$JSREX_OVERRIDE" || die "$JSREX_OVERRIDE has no navigator.gpu (build -p rt-cli --features desktop)"
        printf '%s\n' "$JSREX_OVERRIDE"
        return 0
    fi
    for candidate in "$REPO/target/release/jsrex" "$REPO/dist/release/jsrex" "$REPO/target/debug/jsrex"; do
        if has_gpu "$candidate"; then
            case $candidate in
                *target/debug*)
                    step "warning: only $candidate has gpu; a debug build stalls the server loop" >&2
                    ;;
            esac
            printf '%s\n' "$candidate"
            return 0
        fi
    done
    return 1
}

JSREX=$(pick_jsrex) || die \
    "no jsrex binary with navigator.gpu; run cargo build --release -p rt-cli --features desktop, or pass --jsrex"
step "using jsrex $JSREX (navigator.gpu present)"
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
rm -f "$EVIDENCE/timings.txt"
setup_watches
RUN_START=$(date +%s)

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

if ! wait_for_line "DOMINUX_MARKER: X11_LISTENING" "$T_X11" X11_LISTENING 4; then
    show_console
    STATUS=1
fi

if [ "$STATUS" -eq 0 ] && ! wait_for_line "DOMINUX_MARKER: SPLASH_READY" "$T_SPLASH" SPLASH_READY 5; then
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

if [ "$STATUS" -eq 0 ] && ! wait_for_line "DOMINUX_MARKER: GREETER_STARTED" "$T_GREETER_START" GREETER_STARTED "$SPLASH_HOLD+5"; then
    show_console
    STATUS=1
fi

if [ "$STATUS" -eq 0 ] && ! wait_for_line "DOMINUX_MARKER: GREETER_FIRST_FRAME" "$T_GREETER_FRAME" GREETER_FIRST_FRAME 17; then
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

if [ "$STATUS" -eq 0 ] && ! wait_for_line "DOMINUX_MARKER: GREETER_RESULT" "$T_GREETER_RESULT" GREETER_RESULT 3; then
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

if [ "$GREETER_JSON_STATUS" -eq 0 ] && ! wait_for_line "DOMINUX_MARKER: SESSION_STARTED" "$T_SESSION_START" SESSION_STARTED 5; then
    show_console
    STATUS=1
fi

if [ "$STATUS" -eq 0 ] && ! wait_for_line "DOMINUX_MARKER: SESSION_READY" "$T_SESSION_READY" SESSION_READY 32; then
    show_console
    STATUS=1
fi

if [ "$STATUS" -eq 0 ] && ! wait_for_line "DOMINUX_MARKER: TERM_STARTED" "$T_TERM" TERM_STARTED 2; then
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

if [ "$STATUS" -eq 0 ] && ! wait_for_line "DOMINUX_MARKER: I3_TREE_B64_END" "$T_TREE" I3_TREE_B64_END 2; then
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

RUN_END=$(date +%s)

{
    echo "=========================== sessioncheck summary ==========================="
    echo "command:   scripts/sessioncheck.sh (display=$DISPLAY_BACKEND, gpu=$GPU, hold=${SPLASH_HOLD}s, transport=$TRANSPORT, video=$VIDEO_MODE)"
    echo "jsrex:     $JSREX"
    echo "total:     $((RUN_END - RUN_START))s boot-to-evidence (scale ${TIMEOUT_SCALE}%)"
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
    echo "--- timings (seconds, deadline) ---"
    cat "$EVIDENCE/timings.txt" 2>/dev/null || echo "(none)"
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


if [ "$KEEP" -eq 1 ]; then
    echo "sessioncheck: leaving QEMU running (pid $QEMU_PID); QMP is $QMP"
    echo "sessioncheck: stop it with pkill -f qemu-system-x86_64"
    QEMU_PID=
fi

exit "$STATUS"
