#!/bin/sh
set -eu

die() {
    echo "run-qemu: $*" >&2
    exit 1
}

usage() {
    cat <<'EOF'
usage: run-qemu.sh [--kernel IMAGE] [--initrd ARCHIVE] [--disk IMAGE]
                   [--vnc DISPLAY] [--memory MB] [--cpus N] [--debug]

Boots dominux under qemu-system-x86_64 with virtio-gpu and USB input.
Defaults: kernel/out/bzImage, dist/initramfs.cpio.gz, --vnc :9,
--memory 2048, --cpus 4. The serial console goes to /tmp/dominux-console.log
and QMP is on /tmp/dominux-qmp.sock. --debug sends serial to stdio instead.
EOF
}

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
KERNEL="$ROOT/kernel/out/bzImage"
INITRD="$ROOT/dist/initramfs.cpio.gz"
DISK=
VNC=:9
MEMORY=2048
CPUS=4
DEBUG=0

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
set -- "$@" -append "console=ttyS0 loglevel=7"
set -- "$@" -device virtio-gpu-pci -vga none
set -- "$@" -device qemu-xhci -device usb-kbd -device usb-tablet
if [ -n "$DISK" ]; then
    set -- "$@" -drive "file=$DISK,format=raw,if=virtio"
fi
set -- "$@" -display "vnc=$VNC"
set -- "$@" -qmp "unix:/tmp/dominux-qmp.sock,server,nowait"
if [ "$DEBUG" -eq 1 ]; then
    set -- "$@" -serial mon:stdio
else
    set -- "$@" -serial file:/tmp/dominux-console.log
fi
set -- "$@" -no-reboot

exec "$@"
