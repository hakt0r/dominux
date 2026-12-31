#!/bin/sh
# Rebuild the dominux 0.12.10 demo VM from current code and record
# site/assets/features/demo.{webm,mp4} + demo-poster.webp (800x600, silent).
#
#   sh scripts/record-demo.sh [--skip-build]
#
# Requires: jsrex built with GPU (target/release/jsrex), qemu-system-x86_64,
# ffmpeg, python3 + Pillow, kernel/build tree for the 8-CPU kernel rebuild.

set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
REPO=$(CDPATH= cd -- "$ROOT/../.." && pwd)
JSREX=${JSREX:-"$REPO/target/release/jsrex"}
FPS=${FPS:-12}
OUT=${OUT:-"$ROOT/build/demo-frames"}
SKIP_BUILD=0
[ "${1:-}" = "--skip-build" ] && SKIP_BUILD=1

cd "$ROOT"

ensure_kernel() {
    cfg=kernel/build/.config
    [ -f "$cfg" ] || { echo "record-demo: kernel/build missing; run scripts/build-kernel.sh first" >&2; exit 1; }
    if ! grep -q '^CONFIG_NR_CPUS=16$' "$cfg" || ! grep -q '^CONFIG_ACPI=y$' "$cfg"; then
        (cd kernel/build && ./scripts/config --set-val NR_CPUS 16 --enable ACPI --enable ACPI_X86 \
            --enable X86_LOCAL_APIC --enable X86_IO_APIC &&
            make CC=gcc-14 HOSTCC=gcc-14 olddefconfig >/dev/null 2>&1 &&
            make CC=gcc-14 HOSTCC=gcc-14 -j"$(nproc)" bzImage >/dev/null 2>&1)
        cp kernel/build/arch/x86/boot/bzImage kernel/out/bzImage
        cp kernel/build/.config kernel/out/.config
    fi
}

if [ "$SKIP_BUILD" -eq 0 ]; then
    make -C native >/dev/null
    sh scripts/make-initramfs.sh --jsrex "$JSREX" --out dist/initramfs-session.cpio.gz \
        --venus --icd /usr/share/vulkan/icd.d/lvp_icd.json
    cp rootfs/etc/dominux.json build/initramfs/etc/dominux.json
    sh scripts/session-stage.sh build/initramfs --hold 5 --transport auto \
        --client-icd virtio_icd.json --desktop build/apps-rootfs --jsrex "$JSREX"

    for dest in build/initramfs/usr/bin/modules build/apps-rootfs/usr/bin/modules; do
        rm -rf "$dest"
        mkdir -p "$dest"
        cp "$REPO"/target/release/modules/*.so "$REPO/target/release/modules/modules.manifest" "$dest/"
    done
    cp -R tools/. build/initramfs/usr/lib/dominux/tools/
    python3 - <<'PY'
p = 'build/initramfs/usr/lib/dominux/src/backend/vulkan.js'
s = open(p).read()
old = 'const card_matches = (device, card) => {\n  if (card == null) return true'
new = old + '\n  if (Number(device.vendorID) === 0x10005 && Number(device.deviceID) === 0) return true'
if '0x10005' not in s:
    assert old in s
    open(p, 'w').write(s.replace(old, new, 1))
PY
    cp scripts/demo-neofetch build/apps-rootfs/usr/local/bin/neofetch
    chmod 0755 build/apps-rootfs/usr/local/bin/neofetch
    ln -sf neofetch build/apps-rootfs/usr/local/bin/fastfetch
    ln -sf ../local/bin/neofetch build/apps-rootfs/usr/bin/neofetch
    ln -sf ../local/bin/neofetch build/apps-rootfs/usr/bin/fastfetch
    cp scripts/demo-cpu-load build/apps-rootfs/usr/lib/dominux/demo-cpu-load
    chmod 0755 build/apps-rootfs/usr/lib/dominux/demo-cpu-load
    rm -f build/apps-rootfs/usr/local/bin/demo-cpu-load \
        build/apps-rootfs/usr/local/bin/dominux-sessioncheck \
        build/apps-rootfs/usr/local/bin/dominux-sessioncheck-terminal
    python3 scripts/demo-patch-session.py scripts/session-session.sh \
        build/apps-rootfs/usr/lib/dominux/session-run
    chmod 0755 build/apps-rootfs/usr/lib/dominux/session-run
    python3 - <<'PY'
p = 'build/initramfs/init'
s = open(p).read()
assert '/usr/local/bin/dominux-sessioncheck' in s
open(p, 'w').write(s.replace('/usr/local/bin/dominux-sessioncheck', '/usr/lib/dominux/session-run'))
PY
    ensure_kernel
    [ -f kernel/out/bzImage ] || { echo "record-demo: missing kernel/out/bzImage" >&2; exit 1; }
    sh scripts/build-image.sh --rootfs build/apps-rootfs --out dist/dominux.img
    (cd build/initramfs && find . -print | cpio -o -H newc 2>/dev/null | gzip -1) > dist/initramfs-session.cpio.gz
fi

python3 scripts/demo-record.py --fps "$FPS" --out "$OUT"

python3 - "$OUT" <<'PY'
import os, shutil, sys
raw = os.path.abspath(os.path.join(sys.argv[1], 'raw'))
edit = os.path.abspath('build/demo-edit/frames')
if os.path.isdir('build/demo-edit'):
    shutil.rmtree('build/demo-edit')
os.makedirs(edit)
ranges = [(38, 83), (84, 107), (108, 126), (136, 219), (224, 291), (292, 346)]
index = 0
for start, end in ranges:
    for source in range(start, end + 1):
        index += 1
        os.symlink(os.path.join(raw, 'frame-%05d.ppm' % source),
                   os.path.join(edit, 'frame-%05d.ppm' % index))
print('record-demo: %d edit frames' % index)
PY

ffmpeg -y -hide_banner -loglevel error -framerate "$FPS" -i build/demo-edit/frames/frame-%05d.ppm \
    -vf format=yuv420p -c:v libvpx-vp9 -b:v 0 -crf 34 -row-mt 1 -tile-columns 2 \
    -deadline good -cpu-used 1 -an site/assets/features/demo.webm
ffmpeg -y -hide_banner -loglevel error -framerate "$FPS" -i build/demo-edit/frames/frame-%05d.ppm \
    -c:v libx264 -preset slow -crf 23 -pix_fmt yuv420p -movflags +faststart -an \
    site/assets/features/demo.mp4
python3 - <<'PY'
from PIL import Image
Image.open('build/demo-frames/raw/frame-00350.ppm').save(
    'site/assets/features/demo-poster.webp', 'WEBP', quality=82)
PY
echo "record-demo: wrote site/assets/features/demo.webm, demo.mp4, demo-poster.webp"
