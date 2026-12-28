#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
cd "$ROOT" || exit 1

skip() {
    echo "check: skip $*"
}

if command -v cargo >/dev/null 2>&1; then
    cargo test -p rt-ffi
else
    skip "cargo test -p rt-ffi (cargo not found)"
fi

if command -v cargo >/dev/null 2>&1; then
    cargo test -p rt-core --features engine
else
    skip "cargo test -p rt-core --features engine (cargo not found)"
fi

if [ -x target/debug/jsrex ]; then
    target/debug/jsrex test 'projects/dominux/tests/**/*.test.js'
else
    skip "jsrex tests (target/debug/jsrex not built)"
fi

command -v make >/dev/null 2>&1 || {
    echo "check: make is required for the native build" >&2
    exit 1
}
make -C projects/dominux/native
sh projects/dominux/scripts/audit-native.sh
sh projects/dominux/scripts/license-check.sh
sh projects/dominux/scripts/size-budget.sh
sh projects/dominux/scripts/vendor.sh --verify --offline

for script in projects/dominux/scripts/*.sh projects/dominux/rootfs/init; do
    [ -f "$script" ] || continue
    sh -n "$script"
done
