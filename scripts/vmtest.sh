#!/bin/sh
set -eu

PROJECT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
REPO=$(CDPATH= cd -- "$PROJECT/../.." && pwd)
KERNEL_VERSION=6.12.9
KERNEL_SHA=87be0360df0931b340d2bac35161a548070fbc3a8c352c49e21e96666c26aeb4
KERNEL="$PROJECT/kernel/out/bzImage"
INITRD="$PROJECT/dist/initramfs.cpio.gz"
CONSOLE=/tmp/dominux-console.log
QMP=/tmp/dominux-qmp.sock
SCREEN=/tmp/dominux-screen.ppm
QEMU_PID=
STATUS=0

die() {
    echo "vmtest: $*" >&2
    exit 1
}

cleanup() {
    if [ -n "$QEMU_PID" ]; then
        kill "$QEMU_PID" 2>/dev/null || true
        wait "$QEMU_PID" 2>/dev/null || true
    fi
    rm -f "$QMP" "$SCREEN"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

step() {
    echo "vmtest: $*"
}

wait_marker() {
    marker=$1
    limit=$2
    waited=0
    while [ "$waited" -lt "$limit" ]; do
        if grep -Fq "DOMINUX_MARKER: $marker" "$CONSOLE" 2>/dev/null; then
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
    tail -n 60 "$CONSOLE" >&2 2>/dev/null || true
    echo "----- dominux log -----" >&2
    grep -a "dominux:" "$CONSOLE" >&2 2>/dev/null || true
}

JSREX="$REPO/target/release/jsrex"
[ -x "$JSREX" ] || JSREX="$REPO/target/debug/jsrex"
[ -x "$JSREX" ] || die "jsrex binary not built (target/release/jsrex or target/debug/jsrex)"

step "building native shim"
make -C "$PROJECT/native" >/dev/null

if [ ! -f "$KERNEL" ]; then
    step "building kernel $KERNEL_VERSION"
    sh "$PROJECT/scripts/build-kernel.sh" --version "$KERNEL_VERSION" --jobs 32 --sha256 "$KERNEL_SHA"
else
    step "kernel present at $KERNEL"
fi

step "building initramfs"
rm -f "$INITRD"
sh "$PROJECT/scripts/make-initramfs.sh" \
    --jsrex "$JSREX" \
    --out "$INITRD" \
    --icd /usr/share/vulkan/icd.d/lvp_icd.json

step "booting qemu"
rm -f "$CONSOLE" "$QMP" "$SCREEN"
sh "$PROJECT/scripts/run-qemu.sh" --kernel "$KERNEL" --initrd "$INITRD" >/tmp/dominux-qemu.log 2>&1 &
QEMU_PID=$!

if ! wait_marker "X11_LISTENING" 90; then
    step "FAIL: X11 server did not listen within 90s"
    show_console
    STATUS=1
else
    step "server is listening"
    if ! wait_marker "CLIENT_DREW" 60; then
        step "FAIL: client did not report a draw within 60s"
        show_console
        STATUS=1
    else
        step "client drew its window"
        if grep -Fq "DOMINUX_MARKER: PAGE_FLIP" "$CONSOLE"; then
            grep -F "DOMINUX_MARKER: PAGE_FLIP" "$CONSOLE" | tail -n 1
        else
            step "warning: no PAGE_FLIP marker observed"
        fi
        sleep 2
        step "capturing screendump over QMP"
        if ! python3 - "$QMP" "$SCREEN" <<'PY'
import json
import socket
import sys

qmp, out = sys.argv[1], sys.argv[2]
sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
sock.settimeout(10)
sock.connect(qmp)
stream = sock.makefile('rwb')

def read():
    line = stream.readline()
    if not line:
        raise SystemExit('qmp: connection closed')
    return json.loads(line)

def send(command):
    stream.write(json.dumps(command).encode() + b'\n')
    stream.flush()
    return read()

read()
send({'execute': 'qmp_capabilities'})
reply = send({'execute': 'screendump', 'arguments': {'filename': out}})
if 'error' in reply:
    raise SystemExit('qmp screendump failed: %s' % reply['error'])
PY
        then
            step "FAIL: QMP screendump failed"
            STATUS=1
        elif [ ! -s "$SCREEN" ]; then
            step "FAIL: screendump file is empty"
            STATUS=1
        else
            step "analysing $SCREEN"
            if python3 - "$SCREEN" <<'PY'
import sys

path = sys.argv[1]
data = open(path, 'rb').read()
if not data.startswith(b'P6'):
    raise SystemExit('not a binary PPM: %r' % data[:8])

offset = 2
fields = []
while len(fields) < 3:
    while offset < len(data) and data[offset:offset + 1].isspace():
        offset += 1
    if offset < len(data) and data[offset:offset + 1] == b'#':
        while offset < len(data) and data[offset:offset + 1] not in (b'\n', b'\r'):
            offset += 1
        continue
    start = offset
    while offset < len(data) and not data[offset:offset + 1].isspace():
        offset += 1
    fields.append(int(data[start:offset]))
while offset < len(data) and data[offset:offset + 1].isspace():
    offset += 1

width, height, maximum = fields
if maximum != 255:
    raise SystemExit('unsupported maxval %d' % maximum)
pixels = data[offset:]
if len(pixels) < width * height * 3:
    raise SystemExit('truncated pixel data: %d < %d' % (len(pixels), width * height * 3))

def pixel(x, y):
    at = (y * width + x) * 3
    return pixels[at], pixels[at + 1], pixels[at + 2]

black = 0
red = 0
white = 0
nonblack = 0
for y in range(height):
    for x in range(width):
        r, g, b = pixel(x, y)
        if r < 8 and g < 8 and b < 8:
            black += 1
        if 100 <= x < 500 and 100 <= y < 300:
            if r > 180 and g < 80 and b < 80:
                red += 1
            if r > 180 and g > 180 and b > 180:
                white += 1
            if r + g + b > 30:
                nonblack += 1

total = width * height
print('screen %dx%d' % (width, height))
print('black=%d/%d (%.1f%%) window-red=%d window-white=%d window-nonblack=%d'
      % (black, total, 100.0 * black / total, red, white, nonblack))
if black == total:
    raise SystemExit('screen is uniformly black')
if red < 1000:
    raise SystemExit('no red fill in the 400x200 window area (red=%d)' % red)
if white < 10:
    raise SystemExit('no non-black text pixels in the window (white=%d)' % white)
print('screendump contains the red window and text glyphs')
PY
            then
                step "PASS"
            else
                step "FAIL: screendump analysis rejected the image"
                STATUS=1
            fi
        fi
    fi
fi

if [ "$STATUS" -ne 0 ]; then
    show_console
fi
exit "$STATUS"
