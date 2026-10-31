# Release pipeline

`scripts/build-release.sh` is the only supported way to make a dominux release.
It builds the jsrex runtime and the native shim, compiles `bin/dominux` and
`bin/dominux-server` with `jsrex compile`, stages a versioned tree, hashes every
file, writes a manifest, and packs a reproducible tarball.

The script is deliberately boring: POSIX `sh`, `set -eu`, `umask 022`, every
command traced into `build.log`, every decision and hash written to
`audit.log`. It refuses to guess.

## Build

```sh
sh scripts/build-release.sh                 # normal release
sh scripts/build-release.sh --rig           # also build kernel + initramfs
sh scripts/build-release.sh --no-strip      # keep debug symbols
sh scripts/build-release.sh --sign          # sign tarball + SHA256SUMS
```

The convenient Makefile targets delegate to the same script:

```sh
make release
make rig
make standalone        # dist/standalone/bin/{dominux,dominux-server}
make test
make install
make site
make clean
```

Flags:

| flag | meaning |
| --- | --- |
| `--version V` | release version; defaults to `src/version.js` |
| `--arch A` | target label; defaults to `x86_64` and must match the host |
| `--out DIR` | output directory; defaults to `dist/release` |
| `--rig` | run `scripts/build-kernel.sh` and `scripts/make-initramfs.sh` |
| `--sign` | sign the tarball and `SHA256SUMS` with `minisign` |
| `--no-strip` | do not run `strip -s` on the staged binaries |
| `--allow-dirty` | build when the git tree has uncommitted changes |
| `-h`, `--help` | usage |

A release is refused unless the git tree is clean, unless `--allow-dirty` is
given. The actual commit, a `dirty` boolean, the source date epoch and the
toolchain versions are recorded in the manifest.

### Signing

`--sign` is fail-closed. It requires `minisign` on `PATH` and
`DOMINUX_MINISIGN_KEY` pointing at a secret key file that minisign can use
non-interactively. The key is only passed to `minisign`; it is never copied
into the staging tree, the tarball or the manifest.

```sh
DOMINUX_MINISIGN_KEY=$HOME/.minisign/dominux.key \
  sh scripts/build-release.sh --sign
```

Publish the matching public key out of band. A signature is only useful if the
verifier already trusts the key.

## Output

```
dist/release/
  build.log                                  # full shell xtrace
  audit.log                                  # versions, hashes, commands
  SHA256SUMS                                 # tarball + every staged file
  SHA256SUMS.minisig                         # with --sign
  latest.json                                # feed for the site
  dominux-<version>-linux-<arch>.tar.gz
  dominux-<version>-linux-<arch>.tar.gz.minisig
  dominux-<version>-linux-<arch>/
    README.md
    bin/dominux                              # standalone CLI (jsrex compile)
    bin/dominux-server                       # standalone X server
    bin/jsrex                                # stripped runtime (initramfs rig)
    lib/libdominux.so.1                      # native shim (real file)
    lib/libdominux.so -> libdominux.so.1
    share/dominux/src/
    share/dominux/scripts/
    share/dominux/tools/
    share/dominux/systemd/
    share/dominux/docs/
    share/dominux/contrib/                     # theme assets and bundle/ drop-ins
    share/dominux/LICENSE
    share/dominux/README.md
    share/dominux/manifest.json
    boot/bzImage                             # only with --rig
    boot/initramfs.cpio.gz                   # only with --rig
```

`kernel/`, `build/`, `dist/`, `.git/`, `tests/` and `rootfs/` are never
packaged. `scripts/build-release.sh` copies `src`, `scripts`, `tools`, `systemd`,
`docs` and `contrib` into `share/dominux/` and drops `__pycache__`, `*.pyc`
and `*.log` on the way.

## Manifest

`share/dominux/manifest.json` uses schema `1`:

```json
{
  "schema": 1,
  "version": "0.1.0",
  "arch": "x86_64",
  "commit": "<40 hex>",
  "dirty": false,
  "sourceDateEpoch": 1793394693,
  "builtAt": "2026-10-30T21:11:33Z",
  "tools": {
    "cargo": "cargo 1.x.y",
    "rustc": "rustc 1.x.y",
    "cc": "cc (…) …",
    "ld": "GNU ld …",
    "git": "git version …",
    "make": "GNU Make …",
    "tar": "tar (GNU tar) …",
    "gzip": "gzip …",
    "strip": "GNU strip …",
    "sh": "sh"
  },
  "layout": {
    "prefix": ".",
    "bin": ["bin/dominux", "bin/dominux-server", "bin/jsrex"],
    "lib": ["lib/libdominux.so", "lib/libdominux.so.1"],
    "share": "share/dominux",
    "manifest": "share/dominux/manifest.json",
    "boot": [],
    "readme": "README.md"
  },
  "files": [
    { "path": "bin/dominux", "sha256": "<hex>", "mode": "0755", "size": 123456 },
    { "path": "bin/dominux-server", "sha256": "<hex>", "mode": "0755", "size": 123456 },
    { "path": "bin/jsrex", "sha256": "<hex>", "mode": "0755", "size": 123456 },
    { "path": "lib/libdominux.so", "sha256": "<hex>", "mode": "0755",
      "size": 12345, "type": "symlink", "target": "libdominux.so.1" }
  ]
}
```

`files` covers every regular file and symlink in the versioned tree except
`manifest.json` itself. For a symlink, `sha256`, `mode` and `size` describe the
resolved target (the same values `sha256sum -c` checks), and `target` records
the link.

`manifest.json` is itself covered by `SHA256SUMS`.

## latest.json

`latest.json` is the small document the site serves; it is not part of the
tarball:

```json
{"version":"0.1.0","url":"https://dominux.hktr.de/releases/dominux-0.1.0-linux-x86_64.tar.gz",
 "sha256":"<hex>","size":123456,"builtAt":"2026-10-30T21:11:33Z",
 "commit":"<40 hex>","notes":"dominux 0.1.0 (x86_64), commit <short>"}
```

With `--sign`, two extra keys are added:

```json
"minisign":"minisign","sig":"<contents of the tarball .minisig>"
```

## What is reproducible

Two runs over the same commit with the same `SOURCE_DATE_EPOCH` and the same
toolchain produce the same tarball SHA-256:

- `SOURCE_DATE_EPOCH` defaults to the git commit time and can be overridden.
- `builtAt` is derived from `SOURCE_DATE_EPOCH`, not the wall clock.
- `tar` runs with `--sort=name --mtime=@$SOURCE_DATE_EPOCH --owner=0
  --group=0 --numeric-owner --format=gnu`.
- `gzip -9n` stores no name or timestamp.
- file entries in the manifest and `SHA256SUMS` are sorted with `LC_ALL=C`.

Caveats:

- The binary bytes are reproducible only for the same input tree, toolchain
  (cargo/rustc/cc/ld), libc and build path. `manifest.json` records the
  toolchain so a mismatch is visible.
- `--no-strip` keeps debug information, which can embed build paths.
- `--rig` also embeds the kernel build, busybox and the host runtime libraries
  resolved by `ldd`; those must match for a bit-identical initramfs.
- `--rig` needs a pinned kernel tarball. `scripts/build-kernel.sh` accepts the
  digest from `kernel/cache/linux-<version>.tar.xz.sha256` or
  `DOMINUX_KERNEL_SHA256`.

## Verify a release

```sh
# 1. fetch the tarball, SHA256SUMS and (optionally) the signature
cd dist/release

# 2. check every entry, including the tarball
sha256sum -c SHA256SUMS

# 3. check the signature with a public key you already trust
minisign -Vm dominux-<version>-linux-<arch>.tar.gz -p dominux.pub

# 4. inspect without installing
tar -tzf dominux-<version>-linux-<arch>.tar.gz | less

# 5. extract and run the CLI
mkdir -p /tmp/dominux-release
tar -C /tmp/dominux-release -xzf dominux-<version>-linux-<arch>.tar.gz
/tmp/dominux-release/dominux-<version>-linux-<arch>/bin/dominux version
/tmp/dominux-release/dominux-<version>-linux-<arch>/bin/dominux help

# 6. after an installation, check it against the installed manifest
dominux verify
```

`bin/dominux` and `bin/dominux-server` are produced by `jsrex compile` from the
staged source tree, so they carry their own modules and need neither `jsrex run`
nor a `share/dominux` copy to start. `bin/jsrex` remains for the `--rig`
initramfs, which boots the runtime directly.

## Trust boundary

The release is trustworthy only as far as the transport and the hashes:

- TLS to `dominux.hktr.de` protects the bytes in flight, not the publisher.
- SHA-256 in `SHA256SUMS` / `latest.json` detects transport or storage damage
  and accidental substitution.
- `minisign` signatures are optional and are the only mechanism that binds a
  release to a key. They are only meaningful when the public key is obtained
  out of band and pinned by the verifier.
- The build host and toolchain are recorded, not attested. Reproducing the
  build yourself is the strongest check.

Deployment (uploading artifacts to the site) is owned by the site tooling. This
script only produces and verifies local artifacts.
