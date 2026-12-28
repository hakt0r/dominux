#!/bin/sh
# Audit the built native libraries against native/libs.manifest:
# exported-symbol allowlist, ELF NEEDED allowlist, ldd resolution, sizes/hashes.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd -P)
NATIVE=${NATIVE_DIR:-$ROOT/native}
MANIFEST=$ROOT/native/libs.manifest
DIR=$NATIVE
LOG=

usage() {
    cat <<'EOF'
usage: scripts/audit-native.sh [options]

  --dir DIR     native directory holding the built .so files (default: native)
  --log FILE    append native: audit lines to FILE
  -h, --help    this text
EOF
}

while [ $# -gt 0 ]; do
    case $1 in
        --dir)
            [ $# -ge 2 ] || { echo "audit-native: --dir needs a value" >&2; exit 2; }
            DIR=$2
            shift 2
            ;;
        --dir=*) DIR=${1#--dir=}; shift ;;
        --log)
            [ $# -ge 2 ] || { echo "audit-native: --log needs a value" >&2; exit 2; }
            LOG=$2
            shift 2
            ;;
        --log=*) LOG=${1#--log=}; shift ;;
        -h|--help) usage; exit 0 ;;
        *) echo "audit-native: unknown argument: $1" >&2; exit 2 ;;
    esac
done
if [ -n "${AUDIT_LOG:-}" ] && [ -z "$LOG" ]; then LOG=$AUDIT_LOG; fi
case $DIR in
    /*) ;;
    *) DIR=$ROOT/$DIR ;;
esac

command -v nm >/dev/null 2>&1 || { echo "audit-native: nm is required" >&2; exit 1; }
command -v readelf >/dev/null 2>&1 || { echo "audit-native: readelf is required" >&2; exit 1; }
command -v sha256sum >/dev/null 2>&1 || { echo "audit-native: sha256sum is required" >&2; exit 1; }
[ -f "$MANIFEST" ] || { echo "audit-native: missing $MANIFEST" >&2; exit 1; }
command -v jq >/dev/null 2>&1 || { echo "audit-native: jq is required to read libs.manifest" >&2; exit 1; }

TMP=$(mktemp -d 2>/dev/null || mktemp -d -t dominux-audit)
trap 'rm -rf "$TMP"' EXIT HUP INT TERM

errors=0
fail() {
    echo "audit-native: FAIL: $*" >&2
    errors=$((errors + 1))
}

emit() {
    printf '%s\n' "$*"
    if [ -n "$LOG" ]; then
        printf '%s\n' "$*" >>"$LOG"
    fi
}

find_lib() {
    dir=$1
    name=$2
    aliases=$3
    for cand in $name $(printf '%s' "$aliases" | tr ',' ' '); do
        if [ -L "$dir/$cand" ] || [ -f "$dir/$cand" ]; then
            printf '%s\n' "$dir/$cand"
            return 0
        fi
    done
    return 1
}

pattern_matches() {
    sym=$1
    pattern=$2
    case "$sym" in
        $pattern) return 0 ;;
    esac
    return 1
}

is_allowed_export() {
    feature=$1
    sym=$2
    patterns=$3
    for pattern in $(printf '%s' "$patterns" | tr ',' ' '); do
        if pattern_matches "$sym" "$pattern"; then
            return 0
        fi
    done
    if [ "$feature" = shim ]; then
        case "$sym" in
            dxpw_*) return 0 ;;
        esac
    fi
    return 1
}

is_internal_export() {
    feature=$1
    sym=$2
    case "$feature:$sym" in
        shim:dx_popup_*|shim:dxpw_global|shim:dxpw_pw|shim:dxpw_pw_load|\
        shim:dxpw_dirty|shim:dxpw_text|\
        shim:dxpw_registry_attach|shim:dxpw_levels_init|shim:dxpw_levels_refresh|\
        shim:dxpw_levels_retarget|shim:dxpw_levels_shutdown|shim:dxpw_snapshot_json|\
        shim:dxpw_node_of|shim:dxpw_device_of|shim:dxpw_node_param|shim:dxpw_device_param)
            return 0
            ;;
        wayland:dxwl_api|wayland:dxwl_dyn_*|wayland:dxwl_iface_*|\
        wayland:dxwl_presentation_feedback_interface)
            return 0
            ;;
    esac
    return 1
}

needed_allowed() {
    feature=$1
    lib=$2
    case "$lib" in
        libc.so.6|libm.so.6|libgcc_s.so.1|libpthread.so.0|libdl.so.2) return 0 ;;
    esac
    if [ "$feature" = popup ]; then
        case "$lib" in
            libwebkit2gtk-4.1.so.0|libjavascriptcoregtk-4.1.so.0|\
            libgtk-3.so.0|libgdk-3.so.0|libgdk_pixbuf-2.0.so.0|\
            libatk-1.0.so.0|libatk-bridge-2.0.so.0|libepoxy.so.0|\
            libcairo.so.2|libcairo-gobject.so.2|libpango-1.0.so.0|\
            libpangocairo-1.0.so.0|libpangoft2-1.0.so.0|libharfbuzz.so.0|\
            libharfbuzz-icu.so.0|\
            libgobject-2.0.so.0|libglib-2.0.so.0|libgio-2.0.so.0|\
            libgmodule-2.0.so.0|libgthread-2.0.so.0|libsoup-3.0.so.0|\
            libX11.so.6|libXext.so.6|libXfixes.so.3|libXcomposite.so.1|\
            libXdamage.so.1|libXrandr.so.2|libXinerama.so.1|libXrender.so.1|\
            libXcursor.so.1|libXi.so.6|libxkbcommon.so.0|\
            libwayland-client.so.0|libwayland-cursor.so.0|\
            libz.so.1)
                return 0
                ;;
        esac
    fi
    return 1
}

jq -r '.libraries[] | [.name, .feature, (.required|tostring), (.aliases|join(",")), (.symbols|join(","))] | @tsv' "$MANIFEST" >"$TMP/entries"

total=0
TAB=$(printf '\t')
while IFS="$TAB" read -r name feature required aliases patterns; do
    if ! path=$(find_lib "$DIR" "$name" "$aliases"); then
        if [ "$required" = true ]; then
            fail "$name is required but not built in $DIR"
        else
            echo "audit-native: skip $name (optional feature '$feature' not built)"
        fi
        continue
    fi

    nm -D --defined-only "$path" >"$TMP/exports" 2>"$TMP/nm.err" || {
        fail "$name: nm -D failed: $(sed -n '1p' "$TMP/nm.err")"
        continue
    }
    exports=0
    seen=" "
    while read -r _addr type raw_sym; do
        [ -n "${raw_sym:-}" ] || continue
        sym=${raw_sym%%@*}
        case "$type" in
            T|t) ;;
            *)
                fail "$name: non-function export '$sym' (nm type $type)"
                continue
                ;;
        esac
        if is_internal_export "$feature" "$sym"; then
            fail "$name: internal symbol exported: $sym"
            continue
        fi
        if ! is_allowed_export "$feature" "$sym" "$patterns"; then
            fail "$name: export '$sym' is not in the ABI allowlist [$patterns]"
            continue
        fi
        exports=$((exports + 1))
        seen="$seen$sym "
    done <"$TMP/exports"

    if [ "$exports" -eq 0 ]; then
        fail "$name: exports no ABI symbols"
    fi
    for pattern in $(printf '%s' "$patterns" | tr ',' ' '); do
        matched=0
        for candidate in $seen; do
            if pattern_matches "$candidate" "$pattern"; then
                matched=1
                break
            fi
        done
        if [ "$matched" -eq 0 ]; then
            fail "$name: required ABI symbol pattern '$pattern' not found"
        fi
    done

    needed_list=
    readelf -d "$path" >"$TMP/dynamic" 2>/dev/null || fail "$name: readelf -d failed"
    while IFS= read -r line; do
        needed=${line##*\[}
        needed=${needed%%\]*}
        [ -n "$needed" ] || continue
        if ! needed_allowed "$feature" "$needed"; then
            fail "$name: disallowed NEEDED entry: $needed"
        fi
        if [ -n "$needed_list" ]; then needed_list="$needed_list,$needed"; else needed_list=$needed; fi
    done <<EOF
$(sed -n 's/.*(NEEDED).*Shared library: \[\([^]]*\)\].*/\1/p' "$TMP/dynamic")
EOF

    if command -v ldd >/dev/null 2>&1; then
        if ldd "$path" >"$TMP/ldd" 2>&1; then
            :
        fi
        if grep -q 'not found' "$TMP/ldd"; then
            fail "$name: ldd reports unresolved libraries"
        fi
    fi

    size=$(stat -Lc %s "$path")
    total=$((total + size))
    hash=$(sha256sum "$path" | awk '{print $1}')
    if readelf -S "$path" 2>/dev/null | grep -q '\.symtab'; then stripped=0; else stripped=1; fi
    emit "native: $name size=$size stripped=$stripped needed=[$needed_list] exports=$exports sha256=$hash"
done <"$TMP/entries"

jq -r '.libraries[] | .name, (.aliases[]?)' "$MANIFEST" | sort -u >"$TMP/known"
for built in "$DIR"/libdominux*.so "$DIR"/libdominux*.so.*; do
    [ -e "$built" ] || continue
    base=${built##*/}
    if ! grep -Fxq "$base" "$TMP/known"; then
        fail "built library $base does not appear in native/libs.manifest"
    fi
done

if [ "$errors" -ne 0 ]; then
    echo "audit-native: $errors problem(s) found" >&2
    exit 1
fi
echo "audit-native: ok (total native bytes=$total)"
