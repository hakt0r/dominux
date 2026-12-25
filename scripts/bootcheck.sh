#!/bin/sh
# One command for the graphical boot view and the VT handshake in QEMU/KVM.
#
#   scripts/bootcheck.sh [--keep] [--display gtk|sdl|vnc=...|none]
#                        [--interval SEC] [--max N] [--no-build] [--no-vt-relay]
#                        [--splash-hold SEC] [--evidence DIR]
#
# It kills stale QEMUs, builds the shim and a stock initramfs, stages the
# test-only probes (scripts/stage-probes.sh), repacks, boots headful, captures
# PNG screendumps over QMP, runs the VT/VCS probes, asserts the markers and
# frames, prints a PASS/FAIL summary with evidence paths, and kills the VM.
# --keep leaves the VM running so the user can look at it.

set -eu

PROJECT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
REPO=$(CDPATH= cd -- "$PROJECT/../.." && pwd)
KERNEL="$PROJECT/kernel/out/bzImage"
STOCK="$PROJECT/dist/initramfs.cpio.gz"
IMAGE="$PROJECT/dist/initramfs-bootcheck.cpio.gz"
STAGE="$PROJECT/build/initramfs"
CONSOLE=/tmp/dominux-console.log
QMP=/tmp/dominux-qmp.sock
QEMU_LOG=/tmp/dominux-qemu.log
DISPLAY_BACKEND=gtk
INTERVAL=0.5
MAX_FRAMES=240
KEEP=0
BUILD=1
VT_RELAY=1
SPLASH_HOLD=4
EVIDENCE=

QEMU_PID=
CAPTURE_PID=

usage() {
    sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
    exit "${1:-0}"
}

while [ $# -gt 0 ]; do
    case $1 in
        --keep)
            KEEP=1
            shift
            ;;
        --display)
            [ $# -ge 2 ] || { echo "bootcheck: --display needs a value" >&2; exit 1; }
            DISPLAY_BACKEND=$2
            shift 2
            ;;
        --interval)
            [ $# -ge 2 ] || { echo "bootcheck: --interval needs a value" >&2; exit 1; }
            INTERVAL=$2
            shift 2
            ;;
        --max)
            [ $# -ge 2 ] || { echo "bootcheck: --max needs a value" >&2; exit 1; }
            MAX_FRAMES=$2
            shift 2
            ;;
        --no-build)
            BUILD=0
            shift
            ;;
        --no-vt-relay)
            VT_RELAY=0
            shift
            ;;
        --splash-hold)
            [ $# -ge 2 ] || { echo "bootcheck: --splash-hold needs a value" >&2; exit 1; }
            SPLASH_HOLD=$2
            shift 2
            ;;
        --evidence)
            [ $# -ge 2 ] || { echo "bootcheck: --evidence needs a value" >&2; exit 1; }
            EVIDENCE=$2
            shift 2
            ;;
        -h|--help)
            usage 0
            ;;
        *)
            echo "bootcheck: unknown argument: $1" >&2
            usage 1
            ;;
    esac
done

step() {
    echo "bootcheck: $*"
}

die() {
    echo "bootcheck: $*" >&2
    exit 1
}

case $SPLASH_HOLD in
    ''|*[!0-9]*) die "--splash-hold must be a whole number of seconds" ;;
esac

cleanup() {
    if [ -n "$CAPTURE_PID" ]; then
        kill "$CAPTURE_PID" 2>/dev/null || true
        wait "$CAPTURE_PID" 2>/dev/null || true
    fi
    if [ "$KEEP" -eq 0 ] && [ -n "$QEMU_PID" ]; then
        kill "$QEMU_PID" 2>/dev/null || true
        wait "$QEMU_PID" 2>/dev/null || true
    fi
    rm -f "$QMP"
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
        if grep -Fq "$pattern" "$CONSOLE" 2>/dev/null; then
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

show_console() {
    echo "----- console tail -----" >&2
    tail -n 80 "$CONSOLE" >&2 2>/dev/null || true
    echo "----- dominux log -----" >&2
    grep -a 'dominux:' "$CONSOLE" >&2 2>/dev/null || true
}

step "killing stale QEMU processes"
pkill -f qemu-system-x86_64 2>/dev/null || true
sleep 1

JSREX="$REPO/target/release/jsrex"
[ -x "$JSREX" ] || JSREX="$REPO/target/debug/jsrex"
[ -x "$JSREX" ] || die "jsrex binary not built (target/release/jsrex or target/debug/jsrex)"
[ -f "$KERNEL" ] || die "kernel image not found: $KERNEL"

if [ "$BUILD" -eq 1 ]; then
    step "building the native shim"
    make -C "$PROJECT/native" >/dev/null
    step "building the stock initramfs"
    rm -f "$STOCK"
    sh "$PROJECT/scripts/make-initramfs.sh" \
        --jsrex "$JSREX" \
        --out "$STOCK" \
        --icd /usr/share/vulkan/icd.d/lvp_icd.json
else
    [ -d "$STAGE" ] || die "--no-build needs an unpacked $STAGE"
fi

step "staging the VT/VCS probes"
sh "$PROJECT/scripts/stage-probes.sh" "$STAGE"
if [ "$VT_RELAY" -eq 1 ]; then
    rm -f "$STAGE/etc/dominux-vt-no-relay"
else
    : >"$STAGE/etc/dominux-vt-no-relay"
fi
if [ "$SPLASH_HOLD" -gt 0 ]; then
    echo "$SPLASH_HOLD" >"$STAGE/etc/dominux-splash-hold"
else
    rm -f "$STAGE/etc/dominux-splash-hold"
fi

step "repacking $IMAGE"
rm -f "$IMAGE"
( cd "$STAGE" && find . -print | cpio -o -H newc 2>/dev/null | gzip -9 ) >"$IMAGE"
[ -s "$IMAGE" ] || die "failed to create $IMAGE"

if [ -z "$EVIDENCE" ]; then
    EVIDENCE="$PROJECT/dist/bootview-$(date +%Y%m%d-%H%M%S)"
fi
mkdir -p "$EVIDENCE"
rm -f "$EVIDENCE"/frame-*.png "$EVIDENCE/stop" "$EVIDENCE/count"

step "booting $IMAGE (display=$DISPLAY_BACKEND)"
rm -f "$CONSOLE" "$QMP"
DISPLAY=${DISPLAY:-:0}
export DISPLAY
sh "$PROJECT/scripts/run-qemu.sh" \
    --kernel "$KERNEL" \
    --initrd "$IMAGE" \
    --display "$DISPLAY_BACKEND" >"$QEMU_LOG" 2>&1 &
QEMU_PID=$!

step "capturing screendumps into $EVIDENCE"
sh "$PROJECT/scripts/bootview.sh" capture \
    --socket "$QMP" \
    --out "$EVIDENCE" \
    --interval "$INTERVAL" \
    --max "$MAX_FRAMES" \
    --stop-file "$EVIDENCE/stop" >"$EVIDENCE/capture.log" 2>&1 &
CAPTURE_PID=$!

STATUS=0
MARKERS=1
if ! wait_for_line "DOMINUX_MARKER: X11_LISTENING" 150; then
    step "FAIL: X11 server did not listen within 150s"
    show_console
    STATUS=1
    MARKERS=0
elif ! wait_for_line "DOMINUX_MARKER: CLIENT_DREW" 120; then
    step "FAIL: client did not report a draw within 120s"
    show_console
    STATUS=1
    MARKERS=0
fi

DREW_FRAME=0
if [ "$MARKERS" -eq 1 ]; then
    DREW_FRAME=$(cat "$EVIDENCE/count" 2>/dev/null || echo 0)
    step "CLIENT_DREW after frame $DREW_FRAME; waiting for post-draw frames"
    sleep 2
fi

touch "$EVIDENCE/stop"
if [ -n "$CAPTURE_PID" ]; then
    wait "$CAPTURE_PID" 2>/dev/null || true
    CAPTURE_PID=
fi

if [ "$MARKERS" -eq 1 ]; then
    step "waiting for the VT probe"
    if ! wait_for_line "VTPROBE done" 60; then
        step "FAIL: VTPROBE did not finish within 60s"
        show_console
        STATUS=1
    fi
    sleep 2
    if [ -S "$QMP" ]; then
        step "capturing the screen after the VT round-trip"
        python3 "$PROJECT/scripts/qmp.py" "$QMP" screendump "$EVIDENCE/frame-9000.png" \
            || step "warning: post-VT screendump failed"
    fi
fi

VIEW_STATUS=1
VT_STATUS=1
if [ "$MARKERS" -eq 1 ]; then
    step "checking the boot view"
    if sh "$PROJECT/scripts/bootview.sh" check --dir "$EVIDENCE" --drew-frame "$DREW_FRAME"; then
        VIEW_STATUS=0
    else
        STATUS=1
    fi
fi

if [ -f "$CONSOLE" ]; then
    step "checking the VT handshake"
    if sh "$PROJECT/scripts/vtcheck.sh" "$CONSOLE"; then
        VT_STATUS=0
    else
        STATUS=1
    fi
fi

if grep -Fq "DOMINUX_MARKER: FAIL" "$CONSOLE" 2>/dev/null; then
    step "FAIL: the guest reported a failure marker"
    grep -a "DOMINUX_MARKER: FAIL" "$CONSOLE" | tail -n 5
    STATUS=1
fi

cp "$CONSOLE" "$EVIDENCE/console.log" 2>/dev/null || true
cp "$QEMU_LOG" "$EVIDENCE/qemu.log" 2>/dev/null || true

echo "============================ bootcheck summary ============================"
echo "console copy: $EVIDENCE/console.log"
echo "image:      $IMAGE"
echo "console:    $CONSOLE"
echo "qemu log:   $QEMU_LOG"
echo "evidence:   $EVIDENCE"
echo "splash hold: ${SPLASH_HOLD}s (test init only)"
VT_NOTE=
if grep -Fq 'VTPROBE nudge ' "$CONSOLE" 2>/dev/null; then
    VT_NOTE=" (handshake relayed: kernel VT signal missed the signalfd)"
fi
echo "markers:    $([ "$MARKERS" -eq 1 ] && echo PASS || echo FAIL)"
echo "boot view:  $([ "$VIEW_STATUS" -eq 0 ] && echo PASS || echo FAIL)"
echo "VT/VCS:     $([ "$VT_STATUS" -eq 0 ] && echo PASS || echo FAIL)$VT_NOTE"
echo "result:     $([ "$STATUS" -eq 0 ] && echo PASS || echo FAIL)"
echo "--- VT transitions ---"
grep -a 'dominux: VT ' "$CONSOLE" 2>/dev/null || echo "(none)"
if grep -Fq 'VTPROBE nudge ' "$CONSOLE" 2>/dev/null; then
    echo "--- VT signal ---"
    echo "the kernel's process-directed VT release signal missed the signalfd; the probe relayed it to the VT-owning thread"
fi
echo "--- screenshots ---"
echo "$EVIDENCE/splash-best.png"
echo "$EVIDENCE/post-client.png"
echo "raw frames: $EVIDENCE/frame-*.png"

if [ "$KEEP" -eq 1 ]; then
    echo "bootcheck: leaving QEMU running (pid $QEMU_PID); stop it with pkill -f qemu-system-x86_64"
    QEMU_PID=
fi

exit "$STATUS"
