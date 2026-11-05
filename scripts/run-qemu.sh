#!/bin/sh
set -eu

die() {
    echo "run-qemu: $*" >&2
    exit 1
}

usage() {
    cat <<'EOF'
usage: run-qemu.sh [--kernel IMAGE] [--initrd ARCHIVE] [--disk IMAGE]
                   [--vnc DISPLAY] [--memory MB] [--cpus N] [--gpu virtio|venus|venus-client]
                   [--venus] [--append KERNEL_ARGS] [--debug]

Boots dominux under qemu-system-x86_64 with virtio-gpu and USB input.
Defaults: kernel/out/bzImage, dist/initramfs.cpio.gz, --vnc :9,
--memory 2048, --cpus 4, --gpu virtio. The serial console goes to
/tmp/dominux-console.log and QMP is on /tmp/dominux-qmp.sock. --debug sends
serial to stdio instead. --append adds kernel arguments after the console
settings, e.g. "video=Virtual-1:1280x800@60" to pin the DRM mode.

--gpu venus boots virtio-gpu-gl-pci with venus=on and an egl-headless display
so Mesa can expose a Vulkan device that exports dmabufs; --gpu virtio uses the
plain virtio-gpu-pci device and a VNC display. --gpu venus-client puts a plain
virtio-gpu-pci first (card0: the console QMP screendumps) and a venus-capable
virtio-gpu-gl-pci second (card1: exportable clients).
EOF
}

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
KERNEL="$ROOT/kernel/out/bzImage"
INITRD="$ROOT/dist/initramfs.cpio.gz"
DISK=
VNC=:9
MEMORY=2048
CPUS=4
GPU=virtio
DEBUG=0
DISPLAY_BACKEND=
EXTRA_APPEND=

while [ $# -gt 0 ]; do
    case $1 in
        --kernel)
            [ $# -ge 2 ] || die "--kernel needs a value"
            KERNEL=$2
            shift 2
            ;;
        --initrd)
            [ $# -ge 2 ] || die "--initrd needs a value"
            INITRD=$2
            shift 2
            ;;
        --disk)
            [ $# -ge 2 ] || die "--disk needs a value"
            DISK=$2
            shift 2
            ;;
        --vnc)
            [ $# -ge 2 ] || die "--vnc needs a value"
            VNC=$2
            shift 2
            ;;
        --memory)
            [ $# -ge 2 ] || die "--memory needs a value"
            MEMORY=$2
            shift 2
            ;;
        --cpus)
            [ $# -ge 2 ] || die "--cpus needs a value"
            CPUS=$2
            shift 2
            ;;
        --gpu)
            [ $# -ge 2 ] || die "--gpu needs a value"
            GPU=$2
            shift 2
            ;;
        --display)
            [ $# -ge 2 ] || die "--display needs a value"
            DISPLAY_BACKEND=$2
            shift 2
            ;;
        --append)
            [ $# -ge 2 ] || die "--append needs a value"
            EXTRA_APPEND=$2
            shift 2
            ;;
        --venus)
            GPU=venus
            shift
            ;;
        --debug)
            DEBUG=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            die "unknown argument: $1"
            ;;
    esac
done

case $MEMORY in
    ''|*[!0-9]*) die "--memory must be a positive integer" ;;
esac
case $CPUS in
    ''|*[!0-9]*) die "--cpus must be a positive integer" ;;
esac
case $GPU in
    virtio|venus|venus-client) ;;
    *) die "--gpu must be virtio, venus or venus-client" ;;
esac

[ -f "$KERNEL" ] || die "kernel image not found: $KERNEL"
[ -f "$INITRD" ] || die "initramfs not found: $INITRD"
if [ -n "$DISK" ]; then
    [ -f "$DISK" ] || die "disk image not found: $DISK"
fi
command -v qemu-system-x86_64 >/dev/null 2>&1 || die "qemu-system-x86_64 is not installed"

rm -f /tmp/dominux-qmp.sock

set -- qemu-system-x86_64
if [ -e /dev/kvm ]; then
    set -- "$@" -enable-kvm
fi
set -- "$@" -m "$MEMORY" -smp "$CPUS" -kernel "$KERNEL" -initrd "$INITRD"
set -- "$@" -append "console=ttyS0 loglevel=7 $EXTRA_APPEND"
if [ "$GPU" = venus ]; then
    set -- "$@" -device virtio-gpu-gl-pci,venus=on,blob=on,hostmem=256M -vga none
elif [ "$GPU" = venus-client ]; then
    # card0 is the plain 2D console (QMP screendump stays available); card1 is
    # the venus-capable device the chroot clients select through their ICD.
    set -- "$@" -device virtio-gpu-pci \
        -device virtio-gpu-gl-pci,venus=on,blob=on,hostmem=256M -vga none
else
    set -- "$@" -device virtio-gpu-pci -vga none
fi
set -- "$@" -device qemu-xhci -device usb-kbd -device usb-tablet
if [ -n "$DISK" ]; then
    set -- "$@" -drive "file=$DISK,format=raw,if=virtio"
fi
if [ -n "$DISPLAY_BACKEND" ]; then
    set -- "$@" -display "$DISPLAY_BACKEND"
elif [ "$GPU" = venus ]; then
    if [ -e /dev/dri/renderD128 ]; then
        set -- "$@" -display "egl-headless,rendernode=/dev/dri/renderD128"
    else
        set -- "$@" -display egl-headless
    fi
else
    set -- "$@" -display "vnc=$VNC"
fi
set -- "$@" -qmp "unix:/tmp/dominux-qmp.sock,server,nowait"
if [ "$DEBUG" -eq 1 ]; then
    set -- "$@" -serial mon:stdio
else
    set -- "$@" -serial file:/tmp/dominux-console.log
fi
set -- "$@" -no-reboot

exec "$@"
