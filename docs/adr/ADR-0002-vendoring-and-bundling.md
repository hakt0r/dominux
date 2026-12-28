# ADR-0002 — Native dependency policy, licensing and bundling

- Status: proposed
- Date: 2026-12-27
- Scope: `native/`, `src/backend/`, `src/wayland/`, `tools/cli/{layout,install,doctor,update}.js`,
  `scripts/build-release.sh`, `scripts/build-standalone.sh`, `scripts/check.sh`, release assets and
  every feature spec under `docs/specs/`.

## Context

dominux ships as one `jsrex compile` executable. The CLI, server, assets and native libraries are
embedded in its appended bundle; `dominux install` materializes the native libraries into
`versions/<v>/lib/` and the jsrex `rt:` modules into `versions/<v>/bin/modules/`. Features are
loaded at runtime through `rt:ffi` `dlopen` (`src/backend/shim.js`, `src/wayland/display.js`) or
through a C-side `dlopen` table (`native/pw_load.c`, `native/protocol/wl_bind.c`). The download must
remain one self-contained executable; only explicitly documented system facilities (libc, Vulkan
loader/ICD, optional runtime libraries) may stay external.

The current mechanics have three defects that this decision removes:

1. `native/libdominux.so.1` is built with `gtk+-3.0` and `webkit2gtk-4.1` link libraries whenever
   `pkg-config` finds them on the build host (`native/Makefile:26-44`). The built object therefore
   has `NEEDED` entries on WebKitGTK/GTK (`readelf -d native/libdominux.so`), so a host without
   WebKitGTK cannot `dlopen` the shim at all — X11 cannot start.
2. `native/libdominux-wl.so.1` links no Wayland library (it resolves `libwayland-server.so.0` with
   `dlsym`), but it still compiles against system Wayland headers and copies
   `struct wl_interface` by value; its availability and ABI depend on the host.
3. New dependencies have no shared rule for where they live, which license is acceptable, how they
   are staged, or how their size and integrity are bounded.

dominux itself is MIT-licensed (`LICENSE`). The jsrex runtime embedded in the release carries its
own attributed dependencies (V8/ICU, `deno_core`, crates, vendored JS); its
`third-party-notices.md` is not currently copied into the dominux release stage.

## Decision

### 1. Dependency ladder

Choose the lowest rung that works; a higher rung needs a recorded reason in the feature spec and in
`native/vendor/<lib>/README.md` or `native/<feature>/README.md`.

| Rung | Mechanism | Use when | Single-binary guarantee |
| --- | --- | --- | --- |
| **a** | Kernel API / syscall through `native/dominux_shim.c` (`dx_*`) | DRM ioctls, evdev, sysfs + netlink uevent, `AF_BLUETOOTH`/HCI/mgmt socket, generic netlink/WireGuard, kernel PCM | Total: no dependency, no license, minimal size |
| **b** | Own small C or JS implementation | Protocol or codec is small, testable, security-sensitive or already half-written (D-Bus codec, icon theme lookup, mDNS, mixer) | Total |
| **c** | Vendored permissive C source under `native/vendor/<lib>/`, built into a deterministic `.a`, statically linked into one feature `.so` | Battle-tested algorithm where rewriting is unsafe: PNG/SVG decode, resampling, crypto primitives, Wayland server runtime | Total: bytes live inside a `.so` embedded in the bundle |
| **d** | Rust library | Only when the library exists essentially only in Rust and C is a poor substitute; standalone dominux `cdylib` with `panic = "abort"` and flat `dx<feat>_*` ABI, or a jsrex `rt:` module only with explicit justification | Total, with a Rust build step and size cost |
| **e** | `dlopen` system library with graceful fallback | Large, host-versioned or hardware-specific stacks: Vulkan loader/ICD, PipeWire client, xkbcommon, nested X11, WebKitGTK popup | Download is single file; runtime feature requires the system library and degrades when absent |
| **f** | External binary on `PATH` via session components (`tools/session/components.js`) | User-facing services that own PAM/logind/portal/session integration, or optional external mesh daemons | Not in the binary; `dominux session --plan` reports it |

Rules:

- Rung (c) libraries are pinned by upstream version and source SHA-256; upstream `LICENSE`/`NOTICE`
  is kept verbatim under `native/vendor/<lib>/`. Builds never fetch from the network.
- Rung (d) requires a written size/compilation rationale; vendored Rust crates use `cargo vendor` or
  a pinned lockfile, `panic = "abort"`, no unwinding across FFI, and the same flat C ABI as rung (c).
- Rung (e) compiles against a checked symbol table (required and optional symbols); a missing symbol
  or library returns `DX<FEAT>_NO_LIB`/`-1` with a reason, never crashes, and never appears as a
  link-time `-l` dependency of a dominux `.so`. A feature with no runtime library still keeps the
  rest of dominux running.
- Rung (f) never covers the display server, input, KMS, native feature shims, or anything the
  release claims as "builtin". A missing external component is a reported plan state, not a crash.

### 2. Per-feature shared objects and feature selection

- Every native feature is a separate `libdominux-<feature>.so.1`: `libdominux.so.1` stays the
  syscall-only base shim; `libdominux-wl.so.1` is the waylandX host; `libdominux-dbus.so.1`,
  `libdominux-audio.so.1`, `libdominux-bt.so.1`, `libdominux-icon.so.1` etc. follow the same pattern.
- The base shim has no optional link dependency: its only `NEEDED` entries are the C runtime
  (`libc`, `libm`, `libgcc_s`, `libpthread`/`libdl` where the platform still has them).
- WebKitGTK popup leaves the base shim and becomes an optional feature `.so`
  (`libdominux-popup.so.1`, the single rung-e GTK/WebKit NEEDED exception) loaded lazily by
  `src/backend/popup.js`/`src/tray/popup.js`; a host without GTK/WebKit keeps X11 and the bar.
- `native/libs.manifest` (generated or maintained in the repo) is the one list of name, aliases,
  SHA-256, linkage, feature and ABI symbols. It drives `build-release.sh` staging, jsrex asset
  embedding, `tools/cli/layout.js` materialization, `tools/cli/install.js` copying and
  `tools/cli/doctor.js` verification.
- `build-release.sh` accepts a feature selection (`--features` / `DOMINUX_FEATURES`); disabled
  features are not built, staged or embedded. Optional features cost nothing at runtime until loaded
  and cost nothing in the download when disabled.
- Feature `.so`s loaded by worker processes (`dominux service exec <name>`) and feature `.so`s loaded
  in-server obey the same ABI and staging rules; the service model does not create a second
  native-loading convention.

### 3. Licensing classes

dominux distributes under MIT; every included dependency must be compatible with redistributing the
binary and its notices.

| Class | Licenses | Rule |
| --- | --- | --- |
| **Allowed** | MIT, BSD-2-Clause, BSD-3-Clause, ISC, Apache-2.0, zlib, CC0-1.0, Unlicense/public domain, 0BSD, BSL-1.0, X11/MIT-style | Ship with verbatim notices; Apache-2.0 includes `LICENSE` and any `NOTICE` |
| **Conditional** | LGPL-2.0/2.1/3.0, MPL-2.0, AFL-2.1 (`verify`) | Requires the mechanics below and legal review; default is not to vendor |
| **Forbidden** | GPL-2.0/3.0, AGPL-3.0, SSPL, BUSL, proprietary/no-license, copied kernel internals without syscall exception | Never shipped in the dominux binary or an embedded `.so` |

Conditional mechanics:

- **LGPL dynamic-only rule.** LGPL libraries are either `dlopen`ed from the system (rung e), or
  shipped as a **separate, replaceable `.so` file** (never statically linked into an MIT feature
  `.so` or into the executable). Shipping an LGPL `.so` in the download requires: verbatim license,
  exact corresponding source or a written offer, and object files/build scripts sufficient for
  relinking; `THIRD_PARTY_NOTICES.md` records how to rebuild/replace it. If the library is consumed
  as a separate file materialized under `versions/<v>/lib/`, the spec must state the relink path.
- **MPL-2.0** is allowed in separate files/modules with notices; modified MPL files must be
  published. Keep MPL code in its own feature `.so`/crate.
- **AFL-2.1** (`dbus-daemon`) and mixed GPL/LGPL files (`libbluetooth`, BlueZ tools) are treated as
  forbidden unless verified otherwise; use own code or a cleanly licensed alternative.
- **PulseAudio daemon / `libpulsecore`** is treated as GPL-effective (upstream links GPL-only
  `libsamplerate`) and is forbidden. `libpulse` is LGPL-2.1+ (conditional/client `dlopen` only).
- **PipeWire** core is MIT/Expat; exclude `pipewire-jack` LGPL files and the GPL-2 header. The whole
  daemon is not embedded under the size budget.
- **libsbc** library files are LGPL-2.1+ (tools GPL-2+): separate `.so`/`dlopen` or own SBC code.
- **BlueZ** daemon/tools are GPL-2.0+; `libbluetooth` is mixed per file → do not use. Bluetooth is
  implemented over kernel APIs.

### 4. Notices, audit and build metadata

- `THIRD_PARTY_NOTICES.md` lists every vendored/embedded component: version/tag, upstream URL,
  source tarball SHA-256, SPDX license, linkage (static / vendored `.so` / system `dlopen` /
  external binary), local path, patch status. It also includes the jsrex runtime notices
  (`jsrex/third-party-notices.md`, `jsrex/LICENSE-MIT`, V8/ICU and Rust deps).
- Every `native/vendor/<lib>/` carries its upstream `LICENSE`/`NOTICE` and a `SOURCE` file with URL
  and tarball SHA-256.
- `build-release.sh` copies `THIRD_PARTY_NOTICES.md`, vendor licenses, and jsrex notices into the
  compile tree; `audit.log` records, per feature: license, source hash, built size, stripped size,
  SHA-256 and linkage. `dominux doctor` reports missing notices and missing/extra native libs.
- Staging, materialization and install use `native/libs.manifest`; compiled installs also carry a
  generated manifest so `dominux verify` can hash materialized `.so`s and modules, not just the
  outer release.

### 5. Size and performance budget

- Budgets are enforced in CI and recorded in `audit.log`; exceeding a cap fails the release:
  - base `libdominux.so.1`: ≤ 128 KiB stripped, NEEDED ⊆ allowed C runtime;
  - `libdominux-wl.so.1`: ≤ 512 KiB stripped (including vendored Wayland server + libffi);
  - hand-written feature `.so`: ≤ 512 KiB stripped; icon decode ≤ 256 KiB; audio feature ≤ 1.5 MiB;
  - any single vendor static library ≤ 2 MiB without an explicit exception;
  - total embedded native `.so`s ≤ 4 MiB raw; release `.gz` soft cap 60 MiB / hard cap 64 MiB
    (0.11.5 baseline: 52,474,927 bytes);
  - `rt:` modules staged into the release are limited to what dominux imports; do not embed the
    whole jsrex module set by default.
- Native `.so`s are compiled with hidden visibility, section GC, stripped in release, and never
  carry optional system `NEEDED` entries. Lazy `dlopen` keeps unused features at zero runtime cost.

### 6. Mandatory gates and tests

Every added dependency or feature passes:

- `nm -D --defined-only` export allowlist: base `dx_*`; feature `dx<feat>_*`; no vendor/global
  symbols; no data symbols;
- `readelf -d`/`ldd` NEEDED allowlist: base shim only C runtime; no WebKit/GTK/PipeWire/libwayland
  system link edges;
- fallback tests for missing optional libraries and missing feature `.so`s (environment override or
  `LD_LIBRARY_PATH` to a nonexistent directory): degrade to `null`/`Error` values, never throw or
  kill the server;
- license test: vendor directories have `LICENSE`, SPDX classes match this ADR, forbidden licenses
  fail, `THIRD_PARTY_NOTICES.md` covers every entry and includes jsrex notices;
- size-budget test from `audit.log`/native `size` output;
- reproducible native build check with fixed `SOURCE_DATE_EPOCH` (two builds, same `.so` hashes);
- `--no-network` build verified with pinned vendor sources/caches.

## Consequences

- Adding a dependency becomes a bounded, auditable event: choose rung, vendor/pin, license notice,
  build into a feature `.so`, update `libs.manifest`, add tests; no ad-hoc system `-l` links.
- The base shim and X11 startup stop depending on WebKitGTK/GTK or any optional dev package on the
  build host. The release build becomes reproducible across hosts with the same feature selection.
- Some features (WebKit popup, Vulkan, system PipeWire, ALSA if not vendored) remain runtime-optional
  and must degrade explicitly; "single binary" means download + materialization, not that every
  system library disappears.
- LGPL and MPL dependencies cost legal/source-offer ceremony; the ladder makes avoiding them the
  default, so the feature specs must prefer MIT/BSD/Apache/zlib alternatives or system `dlopen`.
- New `.so`s add jsrex-bundle bytes and install-time writes; feature selection and budgets keep the
  release bounded.
- The worker-process service model (`dominux service exec <name>`) uses the same `.so` loading and
  `native/libs.manifest` path as in-server features, so isolation adds no second packaging system.

## Alternatives considered

- **Link all libraries directly into `libdominux.so.1` (current popup/PipeWire mix).** Rejected: any
  missing `NEEDED` library prevents the shim from loading and breaks X11; build-host packages leak
  into the shipped artifact; license and size accounting become invisible.
- **One monolithic `libdominux.so` with all features.** Rejected: optional features become hard
  dependencies, any crash in a decoder/protocol kills the server, and per-feature size/stripping
  cannot be enforced.
- **Vendor every dependency, including GPL/LGPL daemons.** Rejected: license incompatibility for
  GPL/AGPL and PulseAudio server; unbounded size (PipeWire daemon, WebKit, GTK); upgrade burden.
- **Rust-first for all new subsystems.** Rejected: dominux JS already speaks flat C ABIs and the
  release embeds jsrex Rust; adding a second Rust build graph increases size and toolchain coupling
  without a benefit for small C/JS features. Rust is allowed only with justification.
- **Static link LGPL libraries into the binary and add a notice.** Rejected: static LGPL creates a
  relinking obligation (or a legally uncertain single combined work); system `dlopen` or a separate
  replaceable `.so` with source/object offer is the rule.
- **Keep everything on `PATH` via session components.** Rejected for builtin features: the release
  promise is a single download and the display path must not depend on distro packaging.
- **Compress/encrypt embedded `.so`s or unpack to a cache.** Rejected as a policy question: raw
  blobs in the jsrex bundle are simple and auditable; compression is handled by the outer `.gz`.

## References

- `native/Makefile`, `native/dominux_shim.{c,h}`, `native/README.md`
- `native/pw_load.c`, `native/pw.h`, `native/protocol/wl_bind.{c,h}`, `native/wayland.h`
- `scripts/build-release.sh`, `scripts/build-standalone.sh`, `scripts/check.sh`
- `tools/cli/layout.js`, `tools/cli/install.js`, `tools/cli/doctor.js`, `tools/cli/update.js`
- `src/backend/shim.js`, `src/wayland/display.js`, `src/tray/popup.js`
- `docs/RELEASE.md`, `docs/BACKEND.md`, `docs/BUNDLES.md`
- `jsrex/scripts/modules.sh`, `jsrex/crates/rt-cli/src/compile.rs`,
  `jsrex/crates/rt-plugin/src/loader.rs`, `jsrex/docs/internals/modules.md`
- `jsrex/third-party-notices.md`, `jsrex/LICENSE-MIT`, `LICENSE`
- `docs/specs/VENDORING.md` — implementation plan, candidate audit table, budgets and gates
- Upstream license facts verified from Debian `copyright` files for wayland (`Expat`), PipeWire
  (`Expat`/`LGPL-2.1+`), ALSA-lib (`LGPL-2.1+`), libsbc (`LGPL-2.1+`/GPL-2+ tools), dbus
  (`GPL-2+ or AFL-2.1`), PulseAudio (server effectively GPL-2+ per upstream note), BlueZ and
  libsystemd; entries marked `verify` in `VENDORING.md` must be confirmed against pinned upstream
  licenses before adoption.
