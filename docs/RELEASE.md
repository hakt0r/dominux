# Release pipeline

`scripts/build-release.sh` is the only supported way to make a dominux release.
It builds the jsrex runtime and the native shim from the sibling jsrex
workspace, compiles the whole staged tree into **one** executable with `jsrex
compile`, and writes the manifest the homepage serves. The binary is the CLI
and the X server (`--server`); there is nothing to extract beside it.

The script is POSIX `sh`, `set -eu`, `umask 022`; every command is traced into
`build.log` and every decision and hash into `audit.log`. It refuses a dirty
dominux tree unless `--allow-dirty` is given.

## Build

```sh
sh scripts/build-release.sh                       # normal release
sh scripts/build-release.sh --version 0.10.0      # explicit version
sh scripts/build-release.sh --rig                 # also kernel + initramfs tarball
sh scripts/build-release.sh --no-strip            # keep debug symbols
sh scripts/build-release.sh --sign                # sign artifact + SHA256SUMS
```

Makefile targets delegate to the same script: `make release`, `make rig`,
`make standalone`, `make site`.

| flag | meaning |
| --- | --- |
| `--version V` | release version; defaults to `src/version.js` |
| `--arch A` | target label; defaults to `x86_64` and must match the host |
| `--out DIR` | output directory; defaults to `dist/release` |
| `--rig` | also build the kernel + initramfs tarball |
| `--sign` | sign the artifact and `SHA256SUMS` with minisign (fail closed) |
| `--no-strip` | do not strip the staged compiler |
| `--allow-dirty` | build despite uncommitted changes in the dominux repo |

The staged compile tree contains `src/`, `tools/`, `scripts/`, `systemd/`,
`contrib/` (theme, wallpaper, apps, bundle), the built native shim, the Wayland
host library and every `rt:*` native module (built with the same jsrex build
id). `kernel/`, `build/`, `dist/`, `tests/`, `docs/` and `.git/` are not
embedded.

The artifact is still one executable: the module `.so` files live inside its
embedded bundle and `dominux install` (run by `install.sh` and `dominux
update`) materializes them into `versions/<version>/bin/modules/`, where the
runtime loader expects them next to `bin/dominux`.

### Signing

`--sign` requires `minisign` on `PATH` and `DOMINUX_MINISIGN_KEY` pointing at a
secret key file. The key is only passed to `minisign`; it is never copied into
the staging tree or the manifest.

## Output

```
dist/release/
  dominux-<version>-linux-<arch>.gz            # the release executable, gzipped
  SHA256SUMS                                  # the executable (and rig tarball)
  latest.json                                 # manifest served by the homepage
  audit.log                                   # versions, hashes, commands
  build.log                                   # full shell trace
  *.minisig                                   # only with --sign
  dominux-<version>-linux-<arch>-rig.tar.gz   # only with --rig
```

`latest.json` is a single flat object:

```json
{"version":"0.10.0",
 "url":"https://github.com/hakt0r/dominux/releases/download/v0.10.0/dominux-0.10.0-linux-x86_64.gz",
 "sha256":"<hex>","size":12345678,"builtAt":"2026-12-25T00:00:00Z",
 "commit":"<40 hex>","notes":"dominux 0.10.0 (x86_64), commit <short>"}
```

`DOMINUX_RELEASE_REPO` (default `hakt0r/dominux`) selects the GitHub repository
in `url`; the tag is `v<version>`.

With `--sign`, `"minisign":"minisign"` and `"sig"` (the detached signature) are
added.

## Reproducibility and trust

Two runs over the same commit with the same `SOURCE_DATE_EPOCH` and toolchain
produce the same artifact SHA-256:

- `SOURCE_DATE_EPOCH` defaults to the commit time and can be overridden.
- `builtAt` is derived from `SOURCE_DATE_EPOCH`, not the wall clock.
- `gzip -9n` stores no name or timestamp.
- `--rig` uses `tar --sort=name --mtime=@$SOURCE_DATE_EPOCH --owner=0 --group=0
  --numeric-owner --format=gnu`.

The toolchain (`cargo`, `rustc`, `cc`, `ld`, `git`, `make`, `tar`, `gzip`,
`strip`) is recorded in `audit.log`. The binary bytes are reproducible only for
the same input tree, toolchain, libc and build path.

## Publish to GitHub Releases, the homepage and the Pages mirror

`scripts/deploy-site.sh` stages `site/dist/`, verifies the manifest against the
built artifact, publishes the artifact to GitHub Releases, mints a short-lived
deploy token and pushes the canonical site, then stages and publishes the
GitHub Pages mirror:

```sh
sh scripts/deploy-site.sh --version 0.10.0
# or: make site
```

`scripts/publish-release.sh` creates (or reuses) the release tagged
`v<version>` in `hakt0r/dominux` and uploads the artifact, `SHA256SUMS`,
`latest.json`, any `.minisig` files and any rig tarball listed by
`SHA256SUMS`. It authenticates with `GITHUB_TOKEN`, `GH_TOKEN` or
`gh auth token`; `--force` replaces existing assets and `--dry-run` validates
and lists the upload plan without calling the API. The manifest `url` must be
the GitHub Releases asset URL written by `build-release.sh`.

Set the canonical deploy node in the environment (or pass `--node`), then the
canonical push runs:

```sh
NODE=${DOMINUX_DEPLOY_NODE:?set DOMINUX_DEPLOY_NODE}
jsrex token mint "$NODE" --preset deploy --ttl 3600
jsrex deploy site/dist --host dominux.hktr.de --node "$NODE" --entry index.js
```

It then checks `https://dominux.hktr.de/latest.json` and the release asset
URL.

`scripts/site-mirror.sh` stages `site/dist-mirror/` from `site/dist/`: the
canonical base is rewritten to `https://hakt0r.github.io/dominux` in
`index.html`, `install.sh` and `latest.json` (so the mirror's installer and
manifest never point at the canonical host), `.nojekyll` is added, and the tree
is pushed with `--force` to the `github` remote's generated `gh-pages` branch
from a temporary git repository. The working tree and `main` are not touched.
The mirror includes the page, assets, `install.sh`, `latest.json` and
`SHA256SUMS`; the artifact is served from GitHub Releases.

After the push the script checks `https://hakt0r.github.io/dominux/latest.json`.
If GitHub Pages is not enabled yet it warns and the canonical release still
succeeds: enable it once under repository Settings → Pages → Deploy from a
branch → `gh-pages` / `(root)` (or the Pages API with a token).

`--dry-run` stages both trees and prints the release and push commands without
deploying; `--no-deploy` stages and verifies both trees only; `--no-mirror`
skips the GitHub Pages mirror; `--no-release` skips the GitHub Release upload.
`DOMINUX_MIRROR_BASE`, `DOMINUX_MIRROR_REMOTE` and `DOMINUX_RELEASE_REPO` (or
`--mirror-base` / `--mirror-remote` / `--release-repo`) override the mirror
base, remote and release repository. `site/dist/` and `site/dist-mirror/` are
generated and never committed.

## Verify a published release

```sh
curl -fsSLO https://dominux.hktr.de/latest.json
curl -fsSLO https://dominux.hktr.de/SHA256SUMS
sha256sum -c SHA256SUMS
url=$(sed -n 's/.*"url":"\([^"]*\)".*/\1/p' latest.json)
curl -fsSLO "$url"
gzip -dc "${url##*/}" > /tmp/dominux && chmod 0755 /tmp/dominux
/tmp/dominux version
```

TLS protects bytes in flight; SHA-256 detects damage or substitution; minisign
signatures bind a release to a key only when the public key is trusted out of
band. Reproducing the build yourself is the strongest check.
