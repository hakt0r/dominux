#!/bin/sh
set -eu

die() {
    echo "run-qemu: $*" >&2
    exit 1
}

usage() {
    cat <<'EOF'
usage: run-qemu.sh [--kernel IMAGE] [--initrd ARCHIVE] [--disk IMAGE]
                   [--display gtk|none|egl-headless] [--memory MB] [--cpus N]

Boots dominux under qemu-system-x86_64 with virtio-gpu and USB input.
Defaults: kernel/out/bzImage, dist/initramfs.cpio.gz, --display gtk,
--memory 1024, --cpus 2.
EOF
}

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
KERNEL="$ROOT/kernel/out/bzImage"
INITRD="$ROOT/dist/initramfs.cpio.gz"
DISK=
DISPLAY_MODE=gtk
MEMORY=1024
CPUS=2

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
        --display)
            [ $# -ge 2 ] || die "--display needs a value"
            DISPLAY_MODE=$2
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
        -h|--help)
            usage
            exit 0
            ;;
        *)
            die "unknown argument: $1"
            ;;
    esac
done

case $DISPLAY_MODE in
    gtk|none|egl-headless) ;;
    *) die "--display must be gtk, none or egl-headless" ;;
esac
case $MEMORY in
    ''|*[!0-9]*) die "--memory must be a positive integer" ;;
esac
case $CPUS in
    ''|*[!0-9]*) die "--cpus must be a positive integer" ;;
esac

[ -f "$KERNEL" ] || die "kernel image not found: $KERNEL"
[ -f "$INITRD" ] || die "initramfs not found: $INITRD"
if [ -n "$DISK" ]; then
    [ -f "$DISK" ] || die "disk image not found: $DISK"
fi
command -v qemu-system-x86_64 >/dev/null 2>&1 || die "qemu-system-x86_64 is not installed"

set -- qemu-system-x86_64
if [ -e /dev/kvm ]; then
    set -- "$@" -enable-kvm
fi
set -- "$@" -m "$MEMORY" -smp "$CPUS" -kernel "$KERNEL" -initrd "$INITRD"
set -- "$@" -append "console=ttyS0 quiet loglevel=4"
set -- "$@" -device virtio-gpu-pci -vga none
set -- "$@" -device qemu-xhci -device usb-kbd -device usb-tablet
if [ -n "$DISK" ]; then
    set -- "$@" -drive "file=$DISK,format=raw,if=virtio"
fi
set -- "$@" -display "$DISPLAY_MODE" -serial mon:stdio -no-reboot

exec "$@"
