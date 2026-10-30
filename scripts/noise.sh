#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
cd "$ROOT" || exit 1

JSREX=jsrex
[ -x target/debug/jsrex ] && JSREX=target/debug/jsrex
[ -x target/release/jsrex ] && JSREX=target/release/jsrex

exec "$JSREX" run projects/dominux/tools/noise.js "$@"
