#!/bin/sh
set -eu

die() {
    echo "make-initramfs: $*" >&2
    exit 1
}

usage() {
    cat <<'EOF'
usage: make-initramfs.sh --jsrex PATH [--out FILE] [--libs PATH]... [--icd FILE]...
                         [--venus] [--rootfs DIR]

Stages rootfs/init, rootfs/etc/dominux.json, busybox, the jsrex binary, the
native shim, src/, scripts/, the runtime libraries resolved by ldd and every
ICD named by --icd, then packs a newc cpio archive.

--libs may name a shared object or a directory of them; they are staged at their
absolute paths. --icd adds a Vulkan ICD json and its driver library; libvulkan.so.1
is then required, and --icd may be repeated to stage several ICDs. --venus also
stages the virtio (venus) ICD and libvulkan_virtio.so and rewrites the guest
config to scanout="prime" with icd="virtio_icd.json".
--rootfs stages an application rootfs (scripts/apps-rootfs.sh) under /sysroot,
copies the server into it and makes init chroot into it instead of running the
built-in smoke client.
Default --out: dist/initramfs.cpio.gz.
EOF
}

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
JSREX=
OUT="$ROOT/dist/initramfs.cpio.gz"
EXTRA_LIBS=
ICDS=
VENUS=0
ROOTFS=
WORK="$ROOT/build"
STAGE="$WORK/initramfs"
PREFERRED_LIBDIR=

while [ $# -gt 0 ]; do
    case $1 in
        --jsrex)
            [ $# -ge 2 ] || die "--jsrex needs a value"
            JSREX=$2
            shift 2
            ;;
        --out)
            [ $# -ge 2 ] || die "--out needs a value"
            OUT=$2
            shift 2
            ;;
        --libs)
            [ $# -ge 2 ] || die "--libs needs a value"
            EXTRA_LIBS="$EXTRA_LIBS $2"
            shift 2
            ;;
        --icd)
            [ $# -ge 2 ] || die "--icd needs a value"
            ICDS="$ICDS $2"
            shift 2
            ;;
        --venus)
            VENUS=1
            shift
            ;;
        --rootfs)
            [ $# -ge 2 ] || die "--rootfs needs a value"
            ROOTFS=$2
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

[ -n "$JSREX" ] || die "--jsrex is required"
[ -f "$JSREX" ] || die "jsrex binary not found: $JSREX"

if [ "$VENUS" -eq 1 ]; then
    case " $ICDS " in
        *" /usr/share/vulkan/icd.d/virtio_icd.json "*) ;;
        *) ICDS="$ICDS /usr/share/vulkan/icd.d/virtio_icd.json" ;;
    esac
fi

for tool in ldd find cpio gzip sed; do
    command -v "$tool" >/dev/null 2>&1 || die "$tool is required"
done
BUSYBOX=$(command -v busybox 2>/dev/null || true)
[ -n "$BUSYBOX" ] || die "busybox is required for rootfs/init"

resolve_path() {
    if [ -d "$1" ]; then
        ( CDPATH= cd -- "$1" && pwd )
    else
        case $1 in
            /*) printf '%s\n' "$1" ;;
            *) printf '%s/%s\n' "$(CDPATH= cd -- "$(dirname "$1")" && pwd)" "$(basename "$1")" ;;
        esac
    fi
}

resolve_real() {
    if command -v readlink >/dev/null 2>&1; then
        reply=$(readlink -f "$1" 2>/dev/null || printf '%s\n' "$1")
        printf '%s\n' "$reply"
    else
        printf '%s\n' "$1"
    fi
}

stage_file() {
    src=$1
    real=$(resolve_real "$src")
    [ -f "$real" ] || die "cannot stage missing file: $src"
    abs=$(resolve_path "$src")
    case $abs in
        "$STAGE"/*) return 0 ;;
    esac
    dest="$STAGE$abs"
    if [ -e "$dest" ]; then
        return 0
    fi
    mkdir -p "$(dirname "$dest")"
    cp -f "$real" "$dest"
}

stage_optional_file() {
    real=$(resolve_real "$1")
    if [ -f "$real" ]; then
        stage_file "$1"
    fi
}

stage_ldd() {
    list=$1
    while IFS= read -r line; do
        case $line in
            *"not found"*) die "missing runtime library: $line" ;;
            *"=> /"*)
                path=${line#*=> }
                path=${path%% (*}
                stage_file "$path"
                ;;
            *)
                set -- $line
                case ${1:-} in
                    /*) stage_file "$1" ;;
                esac
                ;;
        esac
    done <"$list"
}

stage_with_deps() {
    src=$1
    stage_file "$src"
    real=$(resolve_real "$src")
    ldd "$real" >"$WORK/ldd-lib.txt" 2>/dev/null || true
    stage_ldd "$WORK/ldd-lib.txt"
}

FONT_REL=contrib/bundle/fonts/SauceCodeProNerdFontMono-Regular.ttf

stage_fonts() {
    dest=$1
    [ -f "$ROOT/$FONT_REL" ] || return 0
    mkdir -p "$dest/usr/lib/dominux/contrib/bundle/fonts"
    cp "$ROOT/$FONT_REL" "$dest/usr/lib/dominux/contrib/bundle/fonts/"
}

overlay_dominux() {
    dest=$1
    mkdir -p "$dest/usr/lib/dominux/scripts" "$dest/usr/bin" "$dest/etc/i3"
    cp "$JSREX" "$dest/usr/bin/jsrex"
    chmod 0755 "$dest/usr/bin/jsrex"
    cp -R "$ROOT/src" "$dest/usr/lib/dominux/src"
    stage_fonts "$dest"
    cp "$SHIM" "$dest/usr/lib/dominux/libdominux.so.1"
    cp "$SHIM" "$dest/usr/lib/dominux/libdominux.so"
    for script in vmclient.js scanoutwatch.js drmprobe.js; do
        cp "$ROOT/scripts/$script" "$dest/usr/lib/dominux/scripts/$script"
    done
    cp "$ROOT/rootfs/apps/session" "$dest/usr/bin/dominux-session"
    cp "$ROOT/rootfs/apps/launch" "$dest/usr/bin/dominux-apps"
    cp "$ROOT/rootfs/apps/one" "$dest/usr/bin/dominux-apps-one"
    cp "$ROOT/rootfs/apps/i3.conf" "$dest/etc/i3/dominux.conf"
    cp "$STAGE/etc/dominux.json" "$dest/etc/dominux.json"
    chmod 0755 "$dest/usr/bin/dominux-session" "$dest/usr/bin/dominux-apps" "$dest/usr/bin/dominux-apps-one"
}

pack_apps_rootfs() {
    [ -d "$ROOTFS" ] || die "--rootfs is not a directory: $ROOTFS"
    [ -x "$ROOTFS/bin/sh" ] || die "--rootfs has no /bin/sh: $ROOTFS"
    mkdir -p "$STAGE/sysroot"
    cp -a "$ROOTFS/." "$STAGE/sysroot/"
    overlay_dominux "$STAGE/sysroot"
}

find_lib() {
    name=$1
    if [ -n "$PREFERRED_LIBDIR" ] && [ -f "$PREFERRED_LIBDIR/$name" ]; then
        printf '%s\n' "$PREFERRED_LIBDIR/$name"
        return 0
    fi
    if command -v ldconfig >/dev/null 2>&1; then
        path=$(ldconfig -p 2>/dev/null | grep -F " $name " | sed -n 's/.*=> //p' | sed -n '1p')
        if [ -n "$path" ]; then
            printf '%s\n' "$path"
            return 0
        fi
    fi
    find /lib /usr/lib /lib64 /usr/lib64 -name "$name" 2>/dev/null | sed -n '1p'
}

mkdir -p "$WORK"
rm -rf "$STAGE"
mkdir -p "$STAGE/dev" "$STAGE/proc" "$STAGE/sys" "$STAGE/tmp" "$STAGE/run" \
    "$STAGE/var/log" "$STAGE/etc" "$STAGE/root" "$STAGE/bin" "$STAGE/usr/bin" \
    "$STAGE/usr/lib/dominux/scripts" "$STAGE/usr/share/vulkan/icd.d"
chmod 1777 "$STAGE/tmp"

cp "$ROOT/rootfs/init" "$STAGE/init"
chmod 0755 "$STAGE/init"
if [ "$VENUS" -eq 1 ]; then
    sed -e 's/"scanout"[[:space:]]*:[[:space:]]*"[^"]*"/"scanout": "prime"/' \
        -e 's/"icd"[[:space:]]*:[[:space:]]*"[^"]*"/"icd": "virtio_icd.json"/' \
        "$ROOT/rootfs/etc/dominux.json" >"$STAGE/etc/dominux.json"
else
    cp "$ROOT/rootfs/etc/dominux.json" "$STAGE/etc/dominux.json"
fi
cp "$JSREX" "$STAGE/usr/bin/jsrex"
chmod 0755 "$STAGE/usr/bin/jsrex"
cp -R "$ROOT/src" "$STAGE/usr/lib/dominux/src"
stage_fonts "$STAGE"
cp "$ROOT/scripts/vmclient.js" "$STAGE/usr/lib/dominux/scripts/vmclient.js"
cp "$ROOT/scripts/scanoutwatch.js" "$STAGE/usr/lib/dominux/scripts/scanoutwatch.js"
cp "$ROOT/scripts/drmprobe.js" "$STAGE/usr/lib/dominux/scripts/drmprobe.js"

SHIM=$(resolve_real "$ROOT/native/libdominux.so.1")
[ -f "$SHIM" ] || SHIM=$(resolve_real "$ROOT/native/libdominux.so")
[ -f "$SHIM" ] || die "native shim not built: make -C native"
cp "$SHIM" "$STAGE/usr/lib/dominux/libdominux.so.1"
cp "$SHIM" "$STAGE/usr/lib/dominux/libdominux.so"
ldd "$SHIM" >"$WORK/ldd-shim.txt" 2>/dev/null || true
stage_ldd "$WORK/ldd-shim.txt"

cp "$BUSYBOX" "$STAGE/bin/busybox"
chmod 0755 "$STAGE/bin/busybox"
for applet in sh mount umount mkdir sed sleep reboot poweroff cat chmod ln ls rm grep tail chroot tr; do
    ln -sf busybox "$STAGE/bin/$applet"
done
ldd "$BUSYBOX" >"$WORK/ldd-busybox.txt" 2>/dev/null || true
stage_ldd "$WORK/ldd-busybox.txt"

ldd "$JSREX" >"$WORK/ldd-jsrex.txt" 2>/dev/null || true
PREFERRED_LIBDIR=$(sed -n 's/.*libc\.so\.6[[:space:]]*=>[[:space:]]*\(.*\) (.*/\1/p' "$WORK/ldd-jsrex.txt" | sed -n '1p')
if [ -n "$PREFERRED_LIBDIR" ]; then
    PREFERRED_LIBDIR=$(dirname "$PREFERRED_LIBDIR")
fi
stage_ldd "$WORK/ldd-jsrex.txt"

for item in $EXTRA_LIBS; do
    if [ -d "$item" ]; then
        abs=$(resolve_path "$item")
        find "$abs" \( -type f -o -type l \) -print >"$WORK/extra-libs.txt" || die "cannot scan $item"
        while IFS= read -r file; do
            stage_optional_file "$file"
        done <"$WORK/extra-libs.txt"
    elif [ -f "$item" ]; then
        stage_with_deps "$item"
    else
        die "--libs path does not exist: $item"
    fi
done

LIBVULKAN=$(find_lib libvulkan.so.1)
LIBDRM=$(find_lib libdrm.so.2)
if [ -n "$LIBVULKAN" ]; then
    stage_with_deps "$LIBVULKAN"
fi
if [ -n "$LIBDRM" ]; then
    stage_with_deps "$LIBDRM"
fi

if [ -z "$LIBVULKAN" ]; then
    LIBVULKAN=$(find "$STAGE" -name libvulkan.so.1 2>/dev/null | sed -n '1p')
fi

for icd in $ICDS; do
    [ -f "$icd" ] || die "--icd file not found: $icd"
    [ -n "$LIBVULKAN" ] || die "libvulkan.so.1 is required by --icd but was not found"
    driver=$(sed -n 's/.*"library_path"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$icd" | sed -n '1p')
    [ -n "$driver" ] || die "ICD has no library_path: $icd"
    case $driver in
        /*)
            [ -f "$driver" ] || die "ICD library not found: $driver"
            driver_abs=$(resolve_path "$driver")
            ;;
        *)
            resolved=$(find_lib "$driver")
            [ -n "$resolved" ] || die "ICD library not found: $driver"
            driver_abs=$(resolve_path "$resolved")
            ;;
    esac
    stage_with_deps "$driver_abs"
    json="$STAGE/usr/share/vulkan/icd.d/$(basename "$icd")"
    sed "s|\(\"library_path\"[[:space:]]*:[[:space:]]*\"\)[^\"]*\"|\1$driver_abs\"|" "$icd" >"$json"
    grep -F "$driver_abs" "$json" >/dev/null || die "cannot rewrite library_path in $json"
done

if command -v ldconfig >/dev/null 2>&1; then
    ldconfig -r "$STAGE" >/dev/null 2>&1 || true
fi

if [ -n "$ROOTFS" ]; then
    pack_apps_rootfs
fi

mkdir -p "$(dirname "$OUT")"
( cd "$STAGE" && find . -print | cpio -o -H newc 2>/dev/null | gzip -9 ) >"$OUT"
[ -s "$OUT" ] || die "failed to create $OUT"
echo "make-initramfs: $OUT"
