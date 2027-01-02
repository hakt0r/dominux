#!/bin/sh
set -eu

HOMEPAGE=${DOMINUX_HOMEPAGE:-https://hakt0r.github.io/dominux}
LATEST_URL=${DOMINUX_LATEST_URL:-${HOMEPAGE}/latest.json}
PREFIX=${PREFIX:-${HOME}/.local}
DATA_DIR=${PREFIX}/share/dominux
VERSIONS_DIR=${DATA_DIR}/versions
BIN_DIR=${PREFIX}/bin
DRY_RUN=0
INSTALL_FLAGS=

usage() {
  cat <<'EOF'
dominux installer

usage: install.sh [--dry-run] [--manager] [--bootsplash] [--now] [--force]

  Downloads the latest release manifest, verifies the tarball SHA-256 and
  installs it under ~/.local/share/dominux/versions/<version>.

  --manager      also install and enable the display manager (root)
  --bootsplash   also install the dominux boot splash (root)
  --now          start/restart the display manager (with --manager)
  --force        install the splash even when plymouth is present

environment:
  PREFIX             install prefix (default: ~/.local)
  DOMINUX_VERSION    install a published version other than latest
  DOMINUX_HOMEPAGE   homepage base URL
  DOMINUX_LATEST_URL explicit manifest URL
  DOMINUX_URL        explicit tarball URL
  DOMINUX_SHA256     explicit tarball digest
EOF
}

say() {
  printf '%s\n' "$*"
}

die() {
  printf 'install: %s\n' "$*" >&2
  exit 1
}

audit() {
  printf '  %-10s %s\n' "$1" "$2"
}

fetch() {
  _src=$1
  _out=$2
  case "$_src" in
    https://*) curl -fsSL --retry 3 --proto '=https' --tlsv1.2 -o "$_out" "$_src" ;;
    http://*|file://*) curl -fsSL --retry 3 -o "$_out" "$_src" ;;
    *) die "refusing non-http URL: $_src" ;;
  esac
}

json_string() {
  _key=$1
  _file=$2
  tr '\n' ' ' < "$_file" |
    sed -n 's/.*"'"$_key"'"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' |
    head -n 1
}

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --manager|--bootsplash|--now|--force) INSTALL_FLAGS="$INSTALL_FLAGS $arg" ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $arg" ;;
  esac
done

command -v curl >/dev/null 2>&1 || die "missing dependency: curl"
command -v sha256sum >/dev/null 2>&1 || die "missing dependency: sha256sum"

work=$(mktemp -d "${TMPDIR:-/tmp}/dominux.XXXXXX") || die "cannot create a temporary directory"
stage=

cleanup() {
  rm -rf "$work"
  if [ -n "${stage:-}" ] && [ -d "$stage" ]; then
    rm -rf "$stage"
  fi
}
trap cleanup EXIT HUP INT TERM

manifest=$work/latest.json
say "dominux installer"
audit manifest "$LATEST_URL"
fetch "$LATEST_URL" "$manifest" || die "cannot download the manifest: $LATEST_URL"

flat=$work/latest.flat
tr '\n' ' ' < "$manifest" > "$flat"

manifest_version=$(json_string version "$flat")
manifest_url=$(json_string url "$flat")
manifest_sha=$(json_string sha256 "$flat")

version=${DOMINUX_VERSION:-$manifest_version}
url=${DOMINUX_URL:-$manifest_url}
sha=${DOMINUX_SHA256:-$manifest_sha}

if [ -n "${DOMINUX_VERSION:-}" ] && [ -n "$manifest_version" ] && [ "$DOMINUX_VERSION" != "$manifest_version" ]; then
  if [ -z "${DOMINUX_URL:-}" ] || [ -z "${DOMINUX_SHA256:-}" ]; then
    [ -n "$manifest_url" ] || die "manifest has no url; cannot derive $DOMINUX_VERSION"
    escaped=$(printf '%s' "$manifest_version" | sed 's/[][\.*^$]/\\&/g')
    derived_url=$(printf '%s' "$manifest_url" | sed "s/${escaped}/${DOMINUX_VERSION}/g")
    [ "$derived_url" != "$manifest_url" ] || die "cannot derive a release URL for $DOMINUX_VERSION from $manifest_url"
    new_name=${derived_url##*/}
    new_name=${new_name%%\?*}
    release_dir=${derived_url%/*}
    sums=$work/SHA256SUMS
    fetch "${release_dir}/SHA256SUMS" "$sums" || die "no SHA256SUMS published for $DOMINUX_VERSION"
    sha=$(awk -v name="$new_name" '$2 == name || $2 == "*" name { print $1; exit }' "$sums")
    [ -n "$sha" ] || die "SHA256SUMS has no entry for $new_name"
    url=$derived_url
  fi
fi

[ -n "$version" ] || die "the manifest has no version"
case "$version" in
  *[!A-Za-z0-9._-]*) die "unsafe version string: $version" ;;
esac
[ -n "$url" ] || die "the manifest has no tarball url"
[ -n "$sha" ] || die "the manifest has no sha256"
printf '%s' "$sha" | grep -Eq '^[0-9a-fA-F]{64}$' || die "invalid sha256: $sha"
sha=$(printf '%s' "$sha" | tr 'A-F' 'a-f')

tarball_name=${url##*/}
tarball_name=${tarball_name%%\?*}
[ -n "$tarball_name" ] || die "cannot determine the tarball name from $url"

audit version "$version"
audit tarball "$url"
audit sha256 "$sha"
audit prefix "$PREFIX"
audit installs "${VERSIONS_DIR}/${version}"
audit current "${DATA_DIR}/current"
audit binary "${BIN_DIR}/dominux"

if [ "$DRY_RUN" -eq 1 ]; then
  say ""
  say "dry run: manifest validated, nothing downloaded or installed"
  exit 0
fi

archive=$work/$tarball_name
say ""
say "downloading $url"
fetch "$url" "$archive" || die "download failed: $url"

actual=$(sha256sum "$archive" | awk '{print $1}')
if [ "$actual" != "$sha" ]; then
  say "expected $sha" >&2
  say "actual   $actual" >&2
  die "sha256 mismatch for $tarball_name; refusing to install"
fi
audit verified "$actual"

unpack=$work/unpack
stage=$VERSIONS_DIR/.staging-${version}-$$
rm -rf "$stage"

case "$tarball_name" in
  *.tar.gz|*.tgz)
    command -v tar >/dev/null 2>&1 || die "missing dependency: tar"
    command -v find >/dev/null 2>&1 || die "missing dependency: find"
    mkdir -p "$unpack"
    tar -xzf "$archive" -C "$unpack"
    first=$(find "$unpack" -mindepth 1 -maxdepth 1 -print | sed -n '1p')
    count=$(find "$unpack" -mindepth 1 -maxdepth 1 -print | wc -l | tr -d ' ')
    if [ "$count" -eq 1 ] && [ -d "$first" ]; then
      root=$first
    else
      root=$unpack
    fi
    mkdir -p "$VERSIONS_DIR"
    mv "$root" "$stage"
    ;;
  *)
    command -v install >/dev/null 2>&1 || die "missing dependency: install"
    mkdir -p "$stage/bin"
    case "$tarball_name" in
      *.gz)
        command -v gzip >/dev/null 2>&1 || die "missing dependency: gzip"
        gzip -dc "$archive" > "$stage/bin/dominux"
        chmod 0755 "$stage/bin/dominux"
        ;;
      *)
        install -m 0755 "$archive" "$stage/bin/dominux"
        ;;
    esac
    ;;
esac

mkdir -p "$BIN_DIR"
target=$VERSIONS_DIR/$version
rm -rf "$target.old.$$"
if [ -e "$target" ]; then
  mv "$target" "$target.old.$$"
fi
mv "$stage" "$target"
stage=
rm -rf "$target.old.$$"

[ -x "$target/bin/dominux" ] || die "installed tree has no executable bin/dominux"

if [ -d "$DATA_DIR/current" ] && [ ! -L "$DATA_DIR/current" ]; then
  die "$DATA_DIR/current is a directory; refusing to replace it"
fi
for stray in "$DATA_DIR"/.current.* "$VERSIONS_DIR"/*/.current.*; do
  if [ -L "$stray" ] || [ -e "$stray" ]; then
    rm -f "$stray"
  fi
done
current=$DATA_DIR/current
current_tmp=$DATA_DIR/.current.$$
ln -sfn "versions/$version" "$current_tmp"
mv -fT "$current_tmp" "$current" 2>/dev/null || {
  rm -f "$current"
  mv -f "$current_tmp" "$current"
}
ln -sfn "$current/bin/dominux" "$BIN_DIR/dominux"

reported=$("$BIN_DIR/dominux" version 2>/dev/null | sed -n '1p')
if [ "$reported" != "$version" ]; then
  say "warning: $BIN_DIR/dominux reports '${reported:-nothing}', expected $version" >&2
fi

if [ -n "$INSTALL_FLAGS" ]; then
  "$BIN_DIR/dominux" install --no-service --prefix "$DATA_DIR" $INSTALL_FLAGS </dev/null ||
    say "warning: could not finish the install; run \`dominux install\`" >&2
else
  "$BIN_DIR/dominux" install --no-service --prefix "$DATA_DIR" </dev/null >/dev/null 2>&1 ||
    say "warning: could not finish the install; run \`dominux install\`" >&2
fi

say ""
say "installed dominux $version"
say "  $BIN_DIR/dominux version"
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) say "  export PATH=\"$BIN_DIR:\$PATH\"" ;;
esac
