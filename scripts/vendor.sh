#!/bin/sh
# Verify pinned vendored native sources declared in native/vendor/manifest.json.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd -P)
NATIVE=$ROOT/native
VENDOR=$NATIVE/vendor
MANIFEST=$VENDOR/manifest.json
OFFLINE=0

usage() {
    cat <<'EOF'
usage: scripts/vendor.sh [--verify] [--offline|--no-network] [options]

  --verify          verify vendor directories, licenses and source hashes (default)
  --offline         do not fetch anything; fail if a pinned source is absent
  --no-network      alias for --offline
  --manifest FILE   vendor manifest (default: native/vendor/manifest.json)
  --vendor-dir DIR  vendor root directory (default: native/vendor)
  -h, --help        this text
EOF
}

while [ $# -gt 0 ]; do
    case $1 in
        --verify) shift ;;
        --offline|--no-network) OFFLINE=1; shift ;;
        --manifest)
            [ $# -ge 2 ] || { echo "vendor: --manifest needs a value" >&2; exit 2; }
            MANIFEST=$2
            shift 2
            ;;
        --manifest=*) MANIFEST=${1#--manifest=}; shift ;;
        --vendor-dir)
            [ $# -ge 2 ] || { echo "vendor: --vendor-dir needs a value" >&2; exit 2; }
            VENDOR=$2
            shift 2
            ;;
        --vendor-dir=*) VENDOR=${1#--vendor-dir=}; shift ;;
        -h|--help) usage; exit 0 ;;
        *) echo "vendor: unknown argument: $1" >&2; exit 2 ;;
    esac
done

[ -f "$MANIFEST" ] || { echo "vendor: missing $MANIFEST" >&2; exit 1; }
command -v jq >/dev/null 2>&1 || { echo "vendor: jq is required" >&2; exit 1; }
jq -e '.version == 1 and (.vendors | type == "array")' "$MANIFEST" >/dev/null || {
    echo "vendor: invalid $MANIFEST" >&2
    exit 1
}

TMP=$(mktemp -d 2>/dev/null || mktemp -d -t dominux-vendor)
trap 'rm -rf "$TMP"' EXIT HUP INT TERM

errors=0
fail() {
    echo "vendor: FAIL: $*" >&2
    errors=$((errors + 1))
}

count=$(jq -r '.vendors | length' "$MANIFEST")
if [ "$count" -eq 0 ]; then
    if [ "$OFFLINE" -eq 1 ]; then
        echo "vendor: ok (0 vendors, offline)"
    else
        echo "vendor: ok (0 vendors)"
    fi
    exit 0
fi

jq -r '.vendors[]? | [.name, (.version // "~"), (.license // .spdx // "~"),
    (.source_sha256 // .sha256 // "~"), (.archive // .tarball // .cache // "~"),
    (.url // "~"), (.source_url // "~")] | @tsv' "$MANIFEST" >"$TMP/vendors"
TAB=$(printf '\t')
while IFS="$TAB" read -r name version license sha archive url source_url; do
    [ -n "$name" ] || continue
    [ "$version" = "~" ] && version=
    [ "$license" = "~" ] && license=
    [ "$sha" = "~" ] && sha=
    [ "$archive" = "~" ] && archive=
    [ "$url" = "~" ] && url=
    [ "$source_url" = "~" ] && source_url=
    dir=$VENDOR/$name
    if [ ! -d "$dir" ]; then
        fail "$name: vendor directory missing: $dir"
        continue
    fi
    if [ ! -s "$dir/LICENSE" ] && ! ls "$dir"/LICENSE.* >/dev/null 2>&1; then
        fail "$name: missing LICENSE in $dir"
    fi
    if [ ! -s "$dir/SOURCE" ]; then
        fail "$name: missing SOURCE in $dir"
    fi
    if [ -n "$sha" ]; then
        if [ -n "$archive" ]; then
            case $archive in
                /*) archive_path=$archive ;;
                *) archive_path=$VENDOR/$name/$archive ;;
            esac
            if [ -f "$archive_path" ]; then
                actual=$(sha256sum "$archive_path" | awk '{print $1}')
                if [ "$actual" != "$sha" ]; then
                    fail "$name: archive sha256 mismatch ($actual != $sha)"
                fi
            else
                if [ "$OFFLINE" -eq 1 ]; then
                    fail "$name: pinned source missing in offline mode: $archive_path (vendored source is required by --no-network)"
                else
                    fail "$name: pinned source missing: $archive_path"
                fi
            fi
        elif [ "$OFFLINE" -eq 1 ]; then
            has_source=0
            for entry in "$dir"/*; do
                [ -e "$entry" ] || continue
                entry_base=${entry##*/}
                case $entry_base in
                    LICENSE|LICENSE.*|NOTICE|NOTICE.*|SOURCE|README.md) continue ;;
                esac
                has_source=1
                break
            done
            if [ "$has_source" -ne 1 ]; then
                fail "$name: no pinned archive or vendored source files in offline mode ($dir)"
            fi
        fi
        if [ -f "$dir/SOURCE" ]; then
            if ! grep -Fq "$sha" "$dir/SOURCE"; then
                fail "$name: SOURCE does not record pinned sha256 $sha"
            fi
        else
            fail "$name: missing SOURCE provenance file in $dir"
        fi
    else
        fail "$name: manifest does not pin source sha256"
    fi
    if [ -n "$license" ]; then
        if [ -f "$dir/SOURCE" ] && ! grep -Fqi "$license" "$dir/SOURCE"; then
            :
        fi
    else
        fail "$name: manifest does not record a license"
    fi
done <"$TMP/vendors"

if [ "$errors" -ne 0 ]; then
    echo "vendor: $errors problem(s) found" >&2
    exit 1
fi
if [ "$OFFLINE" -eq 1 ]; then
    echo "vendor: ok ($count vendors, offline)"
else
    echo "vendor: ok ($count vendors)"
fi
