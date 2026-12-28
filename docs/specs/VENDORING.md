# VENDORING — Native dependencies, licensing, bundling and ABI template

Bound by [ADR-0002](../adr/ADR-0002-vendoring-and-bundling.md) and
[ADR-0003](../adr/ADR-0003-native-abi-layering.md). Consumed by `SUBSYSTEMS.md`,
`DBUS-SERVER.md`, `AUDIO-SERVER.md`, `BLUETOOTH.md`, `TRAY.md`, `WAYLANDX.md` and
`MULTISEAT-MESH.md`.

This spec is the implementation plan for shipping third-party native code inside the
one-file dominux download. Feature specs cite its rungs, license rules, ABI template, size caps
and mandatory gates rather than inventing their own.

## 1. Current mechanics audit

### 1.1 What runs today

| Step | Mechanics | Files |
| --- | --- | --- |
| Build runtime | `cargo build --release --bin jsrex --locked` with `JREX_BUILD_ID` = short commit (or `JREX_BUILD_ID` env) | `scripts/build-release.sh:266-300` |
| Build `rt:` modules | `sh "$JSREX_ROOT/scripts/modules.sh" release "$MODULES_STAGE"` with the same `JREX_BUILD_ID`; one `cargo build -p <crate>` per module; each `.so` stripped with debuglink; manifest lines `rt:<spec> <file> <sha256>`, `# jsrex modules v1`, `build <id>`, `package …` | `jsrex/scripts/modules.sh`, `scripts/build-release.sh:306-312` |
| Build native | `make -C native`: `libdominux.so` (from `dominux_shim.c` + optional `pw*.c`), `.so.1` symlink; `libdominux-wl.so` (from `wayland.c` + `wl_bind.c` + protocol `.c`), `.so.1` symlink | `native/Makefile:1-53` |
| Optional deps at build | PipeWire: compiled only if `pkg-config --libs libpipewire-0.3` non-empty; links `-pthread -ldl` (not PipeWire). Popup: GTK3+WebKit2GTK via `pkg-config`; if libs non-empty, **links them directly**; else `-DDX_NO_WEBKIT` stubs. Wayland: no pkg-config check, includes system `<wayland-server-core.h>`/`<wayland-server-protocol.h>`; `wayland-scanner` used only when on `PATH`, otherwise committed generated files | `native/Makefile:8-32,36-127`; `native/dominux_shim.c:27-34,554-614` |
| Build flags | `CFLAGS ?= -O2 -fPIC -shared -Wall -Wextra -Werror`; `WL_CFLAGS ?= -std=c99 -O2 -fPIC -Wall -Wextra -Werror -I.`; no `-fvisibility=hidden`, no `-Wl,--exclude-libs,ALL`, no version script, no SONAME, no strip step for native `.so`s | `native/Makefile:1-3,43-53` |
| Stage release tree | Copies `src`, `tools`, `scripts`, `systemd`, `contrib/{theme,wallpaper,apps,bundle}`; stamps `src/version.js`; installs real `.so` bytes as `.compile-tree/native/libdominux.so.1` and `libdominux-wl.so.1`; copies `LICENSE`, `README.md`; copies `modules/*` and deletes `*.debug`; **does not copy `docs/`, `tests/`, or `jsrex/third-party-notices.md`** | `scripts/build-release.sh:326-349` |
| Embed | `jsrex compile scripts/standalone.js --out … --root .compile-tree`: `Bundle::add_dir` reads every file, `retain_reachable()` drops unreachable `.js/.mjs/.jsx` (keeps `vendor/` and non-code assets), appends `JSRXBNDL` v2 payload + `JSRXCOMP` trailer. **Payload is uncompressed. `.so` files are byte blobs, not linked into the executable.** | `jsrex/crates/rt-cli/src/compile.rs:35-72`; `jsrex/crates/rt-core/src/bundle/mod.rs:101-168,216-259` |
| Strip / pack | `strip -s` only on the compiler runtime copy before compile; modules already `--strip-all` in `modules.sh`; native `.so`s are not stripped; `gzip -9n`; `SHA256SUMS`, `latest.json`, `audit.log` | `scripts/build-release.sh:343-449` |
| Materialize | `tools/cli/layout.js` hardcodes `NATIVE_LIBS = [libdominux.so.1, libdominux-wl.so.1]`. `lib_dir()` uses `<version>/lib` if present; otherwise for compiled builds reads embedded `<SOURCE_SHARE>/native/…` and writes bytes, rewriting only when different. No hash check when `lib/` already exists. | `tools/cli/layout.js:118-180` |
| Install | `dominux install` copies `NATIVE_LIBS` to `versions/<v>/lib/` and module files named in `modules.manifest` to `versions/<v>/bin/modules/`. Compiled installs skip `manifest.json` (`needs_manifest = !is_compiled()`). `site/install.sh` downloads `.gz`, verifies SHA-256, then invokes `dominux install`. | `tools/cli/install.js:95-123,214-236`; `site/install.sh` |
| Load | `shim.js`: candidates `DOMINUX_SHIM` → `/proc/$PPID/exe`-derived `<root>/lib/libdominux.so.1` → `layout.lib_dir()` → cwd `libdominux.so.1` → `native/…` → `projects/dominux/native/…`. `wayland/display.js` only checks `DOMINUX_WL`, bare `libdominux-wl.so.1`, `native/…`, `projects/…` (no layout resolver). Both use `rt:ffi` `dlopen`/`lib.symbol(name, sig)`; `rt:ffi` callbacks are queued and drained after a call or via `drainCallbacks()`. | `src/backend/shim.js:11-66,152-211`; `src/wayland/display.js:13-130`; `jsrex/docs/api/ffi.md` |
| C-side dlopen | `pw_load.c`: `dlopen("libpipewire-0.3.so.0"|".so", RTLD_NOW|RTLD_LOCAL)`; 14 required symbols, then 7 optional stream symbols; failure yields `-1` + error text. `wl_bind.c`: `dlopen("libwayland-server.so.0", RTLD_NOW|RTLD_LOCAL)`, 23 functions + 17 `wl_*_interface` structs copied by value. | `native/pw_load.c:8-72`; `native/protocol/wl_bind.c:35-125` |
| Module loader | jsrex reads `$JSREX_MODULES` or `modules/` beside the executable; manifest `build` must equal runtime `BUILD_ID`; each module SHA-256 checked **before** `dlopen`, then `jsrex_plugin_v1` table ABI (v2), specifier, build id checked; bad/missing entries skipped without failing startup. Compiled apps load only specifiers in `__jsrex_modules__` (computed from static imports). | `jsrex/crates/rt-plugin/src/loader.rs:67-108,231-304`; `jsrex/crates/rt-core/src/engine/plugin/mod.rs`; `jsrex/docs/internals/modules.md:114-185,262-284` |
| Doctor / verify | `doctor.libraries()` runs `ldd` only on the executable and `libdominux.so.1` and flags `not found`; no check on `libdominux-wl.so.1`, feature `.so`s, module `.so`s or hashes. `install_check` skips manifest check for compiled builds. `dominux verify` requires `${root}/share/dominux/manifest.json`; compiled installs have none. | `tools/cli/doctor.js:147-198`; `tools/cli/update.js:364-390` |

### 1.2 Dynamic system dependencies today

**Hard ELF `NEEDED`**

- `jsrex` executable (`ldd target/release/jsrex`): `libgcc_s.so.1`, `libm.so.6`, `libc.so.6`, dynamic
  loader. V8/ICU are static. glibc, x86_64.
- `native/libdominux-wl.so.1`: `libc.so.6` only (`readelf -d`).
- `native/libdominux.so.1` **as built on this host**: `libwebkit2gtk-4.1.so.0`, `libgtk-3.so.0`,
  `libgdk-3.so.0`, `libcairo.so.2`, `libjavascriptcoregtk-4.1.so.0`, `libgobject-2.0.so.0`,
  `libglib-2.0.so.0`, `libc.so.6` (`readelf -d native/libdominux.so`). `build/ldd-shim.txt` shows
  the transitive set (ICU, GStreamer, libsecret, libsoup, libasound, libdbus-1, libsystemd,
  libxkbcommon, libdrm, libgbm, libGL/EGL, libudev, X11/xcb, fontconfig/freetype, image codecs).
  Because `dlopen` resolves every `NEEDED` at open time, a host without WebKitGTK/GTK cannot load
  the shim — **X11 fails to start**. This contradicts the documented runtime expectation
  (`README.md`: libdrm + libvulkan).
- `build/ldd-lib.txt` reflects an older shim (libdrm, libz, libxcb, libwayland-client,
  libdisplay-info); the current `Makefile` does not link those. `libdrm` is needed only for
  `make layout` headers, not at runtime.

**Optional runtime `dlopen`**

- `libvulkan.so.1` + an ICD (`src/backend/vulkan.js:162`; fatal if absent, by design).
- `libxkbcommon.so.0` (`src/backend/xkb-ffi.js:9,82`; falls back to the builtin layout; keymap data
  comes from `/usr/share/X11/xkb`).
- `libwayland-server.so.0` (via `wl_bind.c`; on this host its own NEEDED includes `libffi.so.8`).
- `libpipewire-0.3.so.0` (via `pw_load.c`; only if compiled with headers present).
- `libX11.so.6`, `libxcb.so.1`, `libX11-xcb.so.1`, `libXrender.so.1`, `libXrandr.so.2`
  (nested mode only, `src/backend/nested.js:97-151`).
- libc via `rt:ffi` in `askpass.js`, `displayfd.js`, `console.js`.

**Embedded `rt:` modules** add NEEDED edges after materialization: e.g. `librt_ui_webview.so`
needs WebKitGTK/GTK, `librt_audio.so` needs `libpipewire-0.3.so.0` + `libasound.so.2`
(`readelf -d` on built modules). `target/release` unstripped sizes are large (`librt_gpui.so` ~189 MiB,
`librt_gfx.so` ~51 MiB, `librt_ui_webview.so` ~11 MiB, etc.); `modules.sh` strips before staging,
but `build-release.sh` copies all 15 staged modules into the bundle and install regardless of what
dominux imports.

### 1.3 Immediate defects to fix

1. Popup (GTK3/WebKit2GTK) is linked into the base shim → hard runtime dependency; must move to
   `libdominux-popup.so.1` or force `DX_NO_WEBKIT` in release.
2. Base shim mixes syscalls, PipeWire client and WebKit popup; feature boundaries are not enforced.
3. No symbol visibility/SONAME/version script/strip on native `.so`s; `libdominux-wl.so` exports
   stray `wp_presentation_interface`, `dxwl_api`, `dxwl_iface_*`, internal `dxwl_dyn_*`.
4. `libdominux-wl.so.1` uses system Wayland headers and copies `struct wl_interface` by value;
   its availability/ABI depends on the host.
5. `wayland/display.js` does not use the installed-lib resolver; compiled installs depend on
   `LD_LIBRARY_PATH` from `session.js`.
6. `NATIVE_LIBS` is hardcoded in three places; third-party libs have no shared staging/manifest.
7. `SOURCE_DATE_EPOCH` is computed but not exported to `cargo`/`make`; jsrex bundle entry order is
   `fs::read_dir` order (unsorted) — reproducibility risk.
8. No notices: `jsrex/third-party-notices.md` and `LICENSE-MIT` are not copied into the release;
   dominux has no `THIRD_PARTY_NOTICES.md`.
9. Compiled installs have no manifest, so `dominux verify` and `doctor` cannot check materialized
   `.so`s or modules; `doctor` only `ldd`s the executable and shim.
10. Release embeds all 15 jsrex modules and every feature `.so` unconditionally; no feature
    selection or budget.

## 2. Policy ladder and per-feature decisions

The ladder is ADR-0002 §1. Feature specs must cite the exact rung for each dependency:

| Rung | Mechanism | Single-binary guarantee |
| --- | --- | --- |
| a | Kernel API/syscall via `dx_*` | Total |
| b | Own C or JS implementation | Total |
| c | Vendored permissive C source, deterministic `.a`, static in one feature `.so` | Total |
| d | Rust only with written justification (standalone `cdylib` or jsrex `rt:` module) | Total, with Rust build/size cost |
| e | `dlopen` system library, checked `dlsym` table, graceful fallback | Download single file; runtime library external; feature degrades |
| f | External binary on `PATH` via session components | Not in binary; `session --plan` reports it |

### 2.1 Required per-feature decisions

These are the binding decisions the six feature specs must cite (they may add more candidates using
§3 and §4):

| Spec | Dependency / capability | Rung | Decision and constraints |
| --- | --- | --- | --- |
| **DBUS-SERVER** | Builtin message bus | **b** | Own broker in JS reusing `src/dbus/{codec,message,auth,socket,bus}.js` over a pollable unix socket; C broker only if profiling requires it. No `dbus-daemon` (GPL-2+/AFL-2.1), no `libdbus-1`. Optional compatibility with system `libsystemd`/sd-bus only via rung **e** `dlopen` if a client needs it. Cap: broker feature `.so` if any ≤ 512 KiB; JS code in bundle. |
| **DBUS-SERVER** | `dbus-broker` fallback | (c) conditional | Apache-2.0 code allowed, but needs LGPL-2.1+ libsystemd/sd-bus; only as a separate `.so` with system `dlopen` for libsystemd and full source/relink notices. Not the default. `verify` exact LICENSE. |
| **DBUS-SERVER** | `zbus` (Rust) | (d) | MIT (`verify` deps), only via standalone Rust cdylib with written size rationale; not preferred over own broker. |
| **AUDIO-SERVER** | Builtin sound server core/mixer | **b** | Own server in C/JS (`libdominux-audio.so.1`, `dxa_*`); control protocol subset compatible with Pulse/PipeWire clients. No PulseAudio daemon (`libpulsecore` effectively GPL-2+), no PipeWire daemon embedded. |
| **AUDIO-SERVER** | ALSA hardware backend | **e** (conditional LGPL) | `dlopen("libasound.so.2")` with checked symbol table and graceful fallback (or kernel PCM rung **a/b** later). ALSA-lib is LGPL-2.1+: **never static in a dominux `.so`**; if ever shipped, separate replaceable `.so` with source/object offer. |
| **AUDIO-SERVER** | PipeWire client (existing) | **e** | Keep `native/pw*.c` `dlopen("libpipewire-0.3.so.0")`; PipeWire core is MIT/Expat but the daemon is too large to embed; optional stream API as today. |
| **AUDIO-SERVER** | Resampling / DSP | **c** | Vendor **speexdsp** (BSD-3-Clause, `verify`) or **libsamplerate** (BSD-2-Clause) statically; never soxr (LGPL-2.1+) statically — soxr only system `dlopen` or not at all. |
| **AUDIO-SERVER** | Pulse client compatibility | **b** | Implement needed Pulse native protocol subset in the server; `libpulse` (LGPL-2.1+) is optional client system `dlopen` only, never vendored. |
| **BLUETOOTH** | HCI/L2CAP/RFCOMM/SCO/mgmt | **a** | Kernel `AF_BLUETOOTH` sockets, `/dev/vhci`/`HCI_CHANNEL_CONTROL`, sysfs; own stack in `libdominux-bt.so.1`. **No BlueZ daemon/tools (GPL-2+), no `libbluetooth` (mixed GPL/LGPL per file).** |
| **BLUETOOTH** | Pairing crypto | **c** | Vendor **TinyCrypt** (Apache-2.0) if ECC/AES/SHA coverage suffices; **mbedTLS** (Apache-2.0, `verify` pinned version) only if full TLS/ECDH needed; never own crypto. |
| **BLUETOOTH** | Audio codec SBC | (c)/(e) conditional | Own SBC codec preferred; otherwise **libsbc** (LGPL-2.1+ library; GPL-2+ tools excluded) as a separate replaceable `.so` or system `dlopen`, with source/relink notices. Never statically into MIT feature. |
| **BLUETOOTH** | BlueZ-compatible D-Bus API | **b** | Own object manager/agent implementation in JS on the DBUS-SERVER broker; no BlueZ. |
| **TRAY** | PNG/JPEG/BMP/GIF/TGA decode | **c** | Vendor **stb_image** (MIT/public domain) statically into `libdominux-icon.so.1`; no libpng/librsvg required by default. |
| **TRAY** | SVG decode | **c** | Vendor **nanosvg** (zlib) statically for icons; **resvg** (MPL-2.0, Rust) only if full SVG is required with a written MPL/source rationale; **librsvg** (LGPL-2.1+, huge deps) forbidden as embedded. |
| **TRAY** | Compression | **c** | Vendor **zlib** (zlib license) or miniz (MIT) only if stb_image/nanosvg need inflate; verify which is already bundled. |
| **TRAY** | Icon theme (freedesktop) | **b** | Implement XDG icon-theme lookup/index parsing in JS; no third-party theme library. |
| **TRAY** | Popup (GTK/WebKit) | **e** separate `.so` | Move `dx_popup_*` into `libdominux-popup.so.1`; `src/tray/popup.js` loads it lazily; absent → no popup, tray still works. Never link WebKit/GTK into base shim. |
| **WAYLANDX** | `libwayland-server` runtime | **c** | Vendor **libwayland-server** (MIT/Expat, ~98 KiB `.so` on host) + **libffi** (MIT, `verify`) and pinned Wayland headers/XMLs (same version) statically into `libdominux-wl.so.1`. This removes the host ABI dependency and the `struct wl_interface` copy risk. Optional dev fallback to system `dlopen` may remain behind an explicit build flag, not the release default. |
| **WAYLANDX** | Protocol XMLs/generated | **c** | Keep `native/protocol/*.xml` + generated `.c/.h` vendored (MIT); pin the same Wayland version as the vendored server. |
| **WAYLANDX** | `libwayland-client` | not needed for server | Allowed MIT; use only in tests/clients, never in the server binary. |
| **WAYLANDX** | xkbcommon | **e** | Keep current system `dlopen("libxkbcommon.so.0")` with builtin-layout fallback, or later vendor MIT libxkbcommon + xkb-data if single-binary requires; don't break fallback. |
| **MULTISEAT-MESH** | Device discovery / hotplug | **a** | sysfs + netlink `NETLINK_KOBJECT_UEVENT`; **no libudev (LGPL-2.1+)**. |
| **MULTISEAT-MESH** | Input/seat kernel APIs | **a** | Continue evdev/`dx_*`; no new library. |
| **MULTISEAT-MESH** | WireGuard / mesh transport | **a** | Kernel WireGuard via generic netlink (no userspace GPL code). Optional external `tailscaled` is rung **f** only; **TailRemote AGPL forbidden**. If own crypto needed, **libsodium** (ISC) is allowed; wireguard-go MIT / boringtun BSD-3 only via external binary (rung f) or Rust path with justification. |
| **MULTISEAT-MESH** | LAN discovery | **b** | Own mDNS/DNS-SD over `rt:net` UDP; no Avahi (LGPL-2.1+). |
| **MULTISEAT-MESH** | D-Bus integration | **b** | Own DBUS-SERVER broker; no libsystemd required. |
| **All specs** | D-Bus / RPC between processes | **b** | Own broker (`src/dbus`); Linux abstract/unix sockets via `dx_*`. |

**Feature loading model:** every feature `.so` follows ADR-0003 and can be loaded either in the
server (`src/main.js` tick) or in an isolated worker started by `dominux service exec <name>`
(ADR-0001). The same `libdominux-<feature>.so.1` and `dx<feat>_*` ABI are used in both; the worker
model only changes the process that hosts the poll loop and snapshot.

## 3. Licensing rules and candidate audit table

### 3.1 Classes and mechanics

- **Allowed:** MIT, BSD-2-Clause, BSD-3-Clause, ISC, Apache-2.0 (include `LICENSE` + any `NOTICE`),
  zlib, CC0-1.0, Unlicense/public domain, 0BSD, BSL-1.0, X11/MIT-style (Wayland, libdrm,
  libxkbcommon). Add verbatim notice and `THIRD_PARTY_NOTICES.md` row.
- **Conditional:** LGPL-2.0/2.1/3.0, MPL-2.0, AFL-2.1 (`verify`).
  - LGPL dynamic-only: system `dlopen` (rung e) or separate replaceable `.so` (rung c shipped as
    its own file) with source/object offer, license text, and documented relink path. **Never
    static-link LGPL into an MIT feature `.so` or the executable.**
  - MPL-2.0: separate files/module; unmodified or publish modified MPL sources; retain notices.
  - AFL-2.1 and mixed GPL/LGPL files: treat as forbidden unless verified; avoid.
- **Forbidden:** GPL-2.0/3.0, AGPL-3.0, SSPL, BUSL, proprietary/no license, kernel-internal code
  without syscall exception. BlueZ daemon/tools (GPL-2+), `dbus-daemon` GPL-2+ files, TailRemote
  (AGPL), PulseAudio daemon (`libpulsecore`, effectively GPL-2+ per upstream note).
- **Kernel UAPI headers** (DRM etc.) are GPL-2.0 WITH Linux-syscall-note; userspace use is allowed
  but keep the notice and never copy non-UAPI kernel code.
- `THIRD_PARTY_NOTICES.md` lists component, version, upstream URL, source tarball SHA-256, SPDX
  license, linkage, local path, patch state. Every `native/vendor/<lib>/` keeps upstream
  `LICENSE`/`NOTICE` and `SOURCE` (URL + SHA-256). Include `jsrex/third-party-notices.md`,
  `jsrex/LICENSE-MIT`, V8/ICU and Rust dependency notices in the dominux release.

### 3.2 Candidate audit table

Measured binary sizes are `.so` sizes on this Debian host; source sizes are order-of-magnitude.
`verify` means confirm the exact pinned upstream license before adoption.

| Candidate | License (SPDX) | Approx. source / binary | Transitive deps | Recommendation |
| --- | --- | --- | --- | --- |
| libwayland-server | MIT/Expat (verified Debian: Expat) | ~300 KB / 98 KB | libffi (76 KB), libc | **Rung c**, vendor static with libffi into `libdominux-wl.so.1` |
| libwayland-client | MIT/Expat | ~200 KB / 81 KB | libffi, libc | Allowed; tests/clients only |
| Wayland protocol XML/generated | MIT | ~100 KB total | none | Already vendored in `native/protocol/`; pin same version as server |
| libffi | MIT (`verify`) | ~1 MB / 76 KB | libc | Allowed; vendor with libwayland-server |
| PipeWire core/client | MIT/Expat, some LGPL-2.1+ (`pipewire-jack`), one GPL-2 header | >10–20 MB source; `libpipewire-0.3.so` 1.08 MB | libc; optional dbus/systemd/udev/ALSA | Allowed core; **keep client rung e**; **do not embed daemon** |
| WirePlumber | MIT (`verify`) | ~2–3 MB / ~1–2 MB | PipeWire, Lua, maybe GLib | Rung f external or omit; not embedded |
| pipewire-pulse | MIT | medium | PipeWire daemon | Not embedded; external or own protocol |
| ALSA-lib (`libasound`) | LGPL-2.1+ (verified) | ~2 MB / 1.25 MB | libm, libdl/pthread, plugins | **Conditional**: rung e `dlopen` system by default; separate `.so` + source/relink if shipped; kernel PCM rung a/b later |
| PulseAudio `libpulse` | LGPL-2.1+ | ~1 MB / 351 KB | libpulse deps | Conditional; optional system `dlopen` |
| PulseAudio daemon / `libpulsecore` | **effectively GPL-2+** (upstream note: GPL-only libsamplerate) | ~5 MB+ / several MB | sndfile, soxr, speexdsp, ltdl, cap, systemd, udev, ALSA, X11, BT | **Forbidden**; own server or PipeWire path |
| dbus-broker | Apache-2.0 (`verify`) | ~1–2 MB / ~0.3–0.5 MB | **libsystemd/sd-bus LGPL-2.1+**, libc | Conditional; own JS broker preferred |
| sd-bus / libsystemd | LGPL-2.1+ (some files other; `verify`) | ~several MB / 1.41 MB | libcap, crypto/compression, libc | Conditional; system `dlopen` only |
| dbus-daemon / libdbus-1 | `GPL-2.0-or-later OR AFL-2.1` (some GPL-2+ only; verified Debian) | ~2–3 MB / 371 KB libdbus | expat, selinux, apparmor, systemd, audit | **Avoid/forbidden** for MIT binary (GPL branch) |
| zbus (Rust) | MIT (`verify` deps) | ~1 MB + async runtime | tokio/async-io, serde | Allowed; rung d only with rationale; not preferred |
| libsbc | LGPL-2.1+ library; GPL-2+ tools (verified) | ~300 KB / 76 KB | libc | Conditional; separate `.so`/`dlopen` or own SBC |
| mbedTLS | Apache-2.0 (`verify` pinned version; older dual) | ~2 MB / ~0.5–1 MB static | libc optional | Allowed; vendor only if full crypto needed |
| TinyCrypt | Apache-2.0 | ~200 KB / ~50–100 KB | none | Allowed; preferred minimal BT crypto |
| libtomcrypt | Public domain (`verify` per file) | ~1–2 MB / ~0.5 MB | none | Allowed but larger; audit |
| zlib | Zlib | ~0.5 MB / ~100 KB | none | Allowed; vendor if needed |
| libpng | libpng-2.0 (zlib-like) | ~1 MB / ~200 KB | zlib | Allowed; only if stb_image insufficient |
| stb_image | MIT or public domain (dual) | ~300 KB header / ~50–100 KB | none | **Recommended rung c** for icon decode |
| nanosvg | Zlib | ~100 KB header / ~20–40 KB | none | **Recommended rung c** for SVG icons |
| resvg | MPL-2.0 (`verify` deps) | large / ~2–4 MB+ | Rust crates | Conditional; rung d only for full SVG |
| librsvg | LGPL-2.1+ | ~1–3 MB + huge deps | GLib/GObject, cairo/pango, gdk-pixbuf, libxml2 | Conditional + huge; avoid; optional system `dlopen` only |
| speexdsp | BSD-3-Clause (`verify`) | ~1 MB / ~150–250 KB | none | **Recommended rung c** for resampling/DSP |
| soxr | LGPL-2.1+ | ~1 MB / ~300 KB | libm | Conditional; never static; use speexdsp/libsamplerate or system dlopen |
| libsamplerate | BSD-2-Clause | ~1 MB / ~200 KB | none | Allowed; alternative resampler |
| libudev | LGPL-2.1+ (systemd) | ~part of libsystemd / ~100 KB | libc | **Avoid**; sysfs + netlink rung a |
| Vulkan headers | Apache-2.0 (`verify` Khronos) | ~2 MB headers | none | Allowed if vendored for ABI checks; runtime loader system `dlopen` |
| libdrm | MIT/Expat; kernel UAPI headers GPL-2 + syscall note | 0.5 MB / not linked | none | Headers only for `make layout`; no runtime dep |
| libxkbcommon | MIT/MIT-style (verified) | ~2 MB / 392 KB | data `/usr/share/X11/xkb` | Allowed; keep rung e with fallback or vendor with data |
| libX11/libxcb/libXrender/libXrandr | MIT/X11-style | several MB | Xau/Xdmcp | Rung e nested only |
| WireGuard kernel | kernel GPL-2 module; API use via netlink | kernel | kernel | Use rung a generic netlink; no GPL userspace code |
| wireguard-go / boringtun / Tailscale | MIT / BSD-3-Clause (`verify`) | Go/Rust binaries 10–30 MB+ | Go/Rust runtime | Rung f external only; **TailRemote AGPL forbidden** |
| Avahi / mDNS libs | Avahi LGPL-2.1+ | ~1 MB+ | dbus, glib, expat | Avoid; own mDNS in JS |
| libsodium | ISC | ~1 MB / ~200 KB | none | Allowed if own mesh crypto needed |
| GTK3 / WebKit2GTK | LGPL-2.1+ / WebKit mix | tens of MB | huge | Rung e separate `libdominux-popup.so.1` only; never in base shim |

## 4. Build-system mechanics

### 4.1 Directory layout

```
native/
  Makefile
  dominux_shim.c / .h                  # base syscall ABI only
  <feature>/                           # first-party feature sources + public header
    <feature>.h                        # dx<feat>_* ABI, like native/wayland.h
    *.c                                # split by concern (pw*.c style)
    <feature>.map                      # version script (optional; hidden visibility too)
  vendor/
    <lib>/
      SOURCE                           # upstream URL, tag/commit, tarball sha256
      LICENSE / NOTICE                 # verbatim upstream license
      PATCHES/                         # only with reason; each patch documented
      README.md                        # rung, license, what is excluded, build flags
      include/ src/                    # pinned upstream subset
    manifest.json                      # machine-readable vendor list
  protocol/                            # existing Wayland XMLs + generated files
  libs.manifest                        # library -> aliases, sha256, feature, symbols, license
  budget.json                          # size caps enforced by CI
  build/                               # ignored outputs (.o, .a, generated)
```

- Prefer committing extracted minimal source/headers for small libraries; for larger vendored
  source use a pinned tarball cache verified by `scripts/vendor.sh --verify`. No network in
  release builds.
- Build outputs move from the source tree to `native/build/` (`.gitignore` already ignores `*.o`
  and `*.so`; `make clean` must remove the build directory).

### 4.2 Makefile flags and targets

Per feature `.so`:

```make
FEATURE_CFLAGS = -O2 -fPIC -fvisibility=hidden -ffunction-sections -fdata-sections \
                 -fno-ident -ffile-prefix-map=$(CURDIR)=. -fdebug-prefix-map=$(CURDIR)=. \
                 -Wall -Wextra -Werror
FEATURE_LDFLAGS = -shared -Wl,-soname,libdominux-<feature>.so.1 \
                  -Wl,--exclude-libs,ALL -Wl,--gc-sections -Wl,-z,defs \
                  -Wl,-z,relro,-z,now -Wl,--build-id=sha1 \
                  -Wl,--version-script=native/<feature>/<feature>.map
```

Rules:

- Compile vendored C with `-fPIC -fvisibility=hidden` and `-isystem vendor/<lib>/include`; archive
  with `ar rcsD lib<vendor>.a *.o` (deterministic, no timestamps).
- Link the `.a` into exactly one feature `.so` with `-Wl,--exclude-libs,ALL`; **also** use hidden
  visibility + `DX_EXPORT` (`__attribute__((visibility("default")))`) or a version script
  (`global: dx<feat>_*; local: *;`). `--exclude-libs` alone does not hide symbols from directly
  linked `.o` files.
- `-Wl,-z,defs` catches unresolved symbols at link; never link optional system libraries with `-l`
  — use a checked `dlopen`/`dlsym` table (as `pw_load.c`/`wl_bind.c` do). Allowed link libs for a
  feature are the C runtime plus explicitly vendored `.a`s.
- Set SONAME on every `.so` (`-Wl,-soname,…`); the base shim is `libdominux.so.1`, features
  `libdominux-<feature>.so.1`.
- `FEATURES ?= wayland popup dbus audio bt icon mesh`; per-feature optional blocks. `make all`
  builds base + wayland; `make features` builds enabled features. A feature whose build deps are
  absent is skipped with a clear message (never fails the base build).
- `make layout` stays the struct-layout probe; extend `native/layout.c` with `_Static_assert` or
  printed offsets for every shared struct.
- Add targets: `make check-exports`, `make check-needed`, `make size-report`, `make vendor-verify`.
- `STRIP ?= strip`; release strips each `.so` (`strip --strip-unneeded` or `-Wl,-s`); keep
  `--no-strip` for diagnostics.

### 4.3 Symbol hiding, names and collision rules

- Base shim exports only `dx_*`; feature `.so` only `dx<feat>_*`; wayland host only `dxwl_*`.
  Existing stray exports (`wp_presentation_interface`, `dxwl_api`, `dxwl_iface_*`,
  `dxwl_dyn_load`, `dxwl_dyn_post_event`, `dxpw_global`, `dxpw_pw`) must be hidden by the version
  script/visibility work.
- No global data symbols in the ABI; globals stay inside the `.so`.
- C-side loaders use `RTLD_LOCAL`; verify `rt:ffi`/libloading flags and keep vendored libraries
  from interposing each other (`-Wl,-Bsymbolic` where a vendor lib references its own symbols).
- Add an ELF audit test that greps `nm -D --defined-only` against the allowlist per file.

### 4.4 Reproducibility

- Export `SOURCE_DATE_EPOCH="$sde"` before `cargo build` and `make -C native` (currently `sde` is
  only a shell variable, used for `builtAt`/`gzip`/`tar`, not exported: `scripts/build-release.sh:256-264`).
- Use `-ffile-prefix-map`/`-fdebug-prefix-map`, `-fno-ident`, deterministic `ar rcsD`, no
  timestamps, `-Wl,--build-id=sha1`; strip in release.
- Keep `gzip -9n`, GNU tar `--sort=name --mtime=@$sde --owner=0 --group=0 --numeric-owner`.
- Sort jsrex bundle entries (upstream `jsrex/crates/rt-core/src/bundle/mod.rs:267-295` currently uses
  `fs::read_dir` order) or ensure deterministic staging; add a native reproducibility test.
- Pin vendor source SHA-256 in `native/vendor/<lib>/SOURCE` and verify before build; record hashes
  in `audit.log`.
- `--no-network`: verifies `native/vendor` sources/caches and uses `CARGO_NET_OFFLINE=true`; fails
  if a required source is missing.

### 4.5 `native/libs.manifest`, staging and materialization

Replace hardcoded `NATIVE_LIBS` (`tools/cli/layout.js:129-132`) with `native/libs.manifest` entries,
for example:

```
# name                  aliases              feature   linkage  required  symbols
libdominux.so.1         libdominux.so        shim      static   yes       dx_*
libdominux-wl.so.1      libdominux-wl.so     wayland   static   no        dxwl_*
libdominux-audio.so.1   libdominux-audio.so  audio     static   no        dxa_*
libdominux-dbus.so.1    libdominux-dbus.so   dbus      static   no        dxdbus_*
```

Each entry also has SHA-256, license/SPDX and vendor source hash (or a JSON equivalent consumed by
JS and shell). It drives:

1. `scripts/build-release.sh`: after `make -C native`, stage each manifest `.so` into
   `.compile-tree/native/` (and add `native/libs.manifest` to the stage so compiled installs can
   verify); copy `THIRD_PARTY_NOTICES.md`, vendor `LICENSE`/`NOTICE`, `jsrex/third-party-notices.md`
   and `jsrex/LICENSE-MIT`.
2. `tools/cli/layout.js`: materialize all manifest entries from embedded bytes into
   `versions/<v>/lib/`; compare hashes (not just bytes) and re-materialize on mismatch; expose
   `open_native(name)` that tries `DOMINUX_<FEAT>_LIB`/`DOMINUX_SHIM`/`DOMINUX_WL`, then
   `versions/<v>/lib/`, then dev candidates. Use the shared resolver in
   `src/backend/shim.js`, `src/wayland/display.js` and every feature adapter.
3. `tools/cli/install.js`: copy all manifest entries into `versions/<v>/lib/`; copy modules named in
   `modules.manifest`; for compiled installs write a `share/dominux/manifest.json` (or embed a
   generated manifest) covering materialized libs/modules so `dominux verify` works.
4. `tools/cli/doctor.js`: rows for `native-libs` (present, SHA-256 match, NEEDED allowlist, `ldd`
   no `not found`), `modules` (manifest build id/hashes), `third-party` (notices present and
   complete), `optional-deps` (Vulkan/xkbcommon/PipeWire/libwayland/ALSA present or degraded — not
   failures unless the user requested them). `libraries()` must check every `.so`, not only the
   executable and shim.
5. `scripts/audit-native.sh`: verify every built `.so` appears in the manifest, exports only its
   allowed prefix, NEEDED only allowed libs, no vendor symbols; writes the size report.
6. Feature selection: `build-release.sh --features LIST` (default base + wayland + enabled list)
   stages only selected feature `.so`s; disabled features are absent from the bundle and install.

### 4.6 Notices and audit

- `THIRD_PARTY_NOTICES.md` at dominux root; generated/validated against `native/vendor/manifest.json`
  and `native/libs.manifest`.
- `scripts/license-check.sh` verifies: each vendor dir has `LICENSE`; SPDX in allowed/conditional
  (forbidden patterns fail); `THIRD_PARTY_NOTICES.md` has a row per manifest entry; LGPL entries
  are marked separate-`.so`/`dlopen` and have a relink/source-offer note; jsrex notices are present
  in the release stage.
- `audit.log` additions per release:
  - `third-party: <name> <version> <spdx> <linkage> src-sha256=<...> size=<bytes>`
  - `native: <lib> size=<bytes> stripped=<0|1> needed=[...] exports=<n> sha256=<...>`
  - `size native=<bytes> modules=<bytes> bundle=<bytes> binary=<gz bytes>`
  - existing tool versions, commit, `sourceDateEpoch`, `builtAt`.

## 5. ABI/layering template for a new subsystem

### 5.1 Rules (ADR-0003)

- One feature, one `libdominux-<feature>.so.1`, loaded lazily by one JS adapter
  (`src/backend/<feature>.js` or `src/<feature>/backend.js`).
- Exported ABI `dx<feat>_*`; hidden visibility + version script; no vendor types in the header; no
  data symbols.
- Flat C ABI: `int` returns, negative error codes (`DX<FEAT>_OK 0`, `ERR -1`, `NO_LIB -2`),
  `dx<feat>_error()`, lifecycle `start`/`stop`, poll `fd`/`dispatch(timeout_ms)`, event ring +
  `subscribe(cb, user)`, state via `snapshot`/`buffer` and commands. Add `int dx<feat>_abi(void)`.
- No exceptions/longjmp/abort across FFI; C never calls `exit`; Rust uses `panic = "abort"`.
- Main-loop callbacks only during `dispatch`; worker threads publish snapshots/version counters and
  wake fds, never call JS trampolines. JS tick is the only JS execution context.
- FD and buffer ownership declared in the header: `-1` none; owned fds closed by receiver;
  host-retained fds duplicated; pointers valid only until next call/dispatch and copied with
  `readMemory` immediately.
- Struct layouts verified by `native/layout.c` against JS offset tables.
- Feature `.so` works in-server and under `dominux service exec <name>`; the worker process loads
  the same `.so` and exposes the same `dx<feat>_*` ABI to its JS/service host.
- Missing library/symbol or `NO_LIB` becomes a JS `Error`/`null`; the feature degrades and the rest
  of dominux continues.

### 5.2 Add-a-feature checklist

1. Choose rung in §2; document in `native/<feature>/README.md` (or `native/vendor/<lib>/README.md`)
   with license, upstream, version, source SHA-256, exclusions, and why the rung is not lower.
2. Vendor pinned source if rung c/d under `native/vendor/<lib>/`; update `native/vendor/manifest.json`.
3. Add `native/<feature>/<feature>.h` (flat ABI, error codes, event struct, fd/buffer ownership,
   ABI version) and `.c` files split by concern; `DX_EXPORT` only on ABI functions; public header
   includes no vendor headers.
4. Add Makefile target `libdominux-<feature>.so.1` with hidden visibility, version script,
   deterministic archive, `-z defs`, `--gc-sections`, `--exclude-libs,ALL`, SONAME; add to
   `FEATURES` and `native/libs.manifest`.
5. Add the single JS adapter with symbol table, `open_native()` resolution, `dx<feat>_abi()` check,
   `readMemory`/`writeMemory` conversions, queued event ring drain, snapshot pull and graceful
   `Error`/`null` results; wire its fd into `src/server/loop.js` when main-loop.
6. Add layout checks to `native/layout.c` for any shared struct; add unit test comparing offsets.
7. Wire staging/materialization/install/doctor: manifest entry, `THIRD_PARTY_NOTICES.md` row,
   `scripts/audit-native.sh` expectations; copy any notices in `build-release.sh`.
8. Add mandatory tests/gates (§7): export allowlist, NEEDED allowlist, fallback with missing
   library/`.so`, license check, size budget, reproducible native build.
9. Update `native/README.md`, `docs/BACKEND.md`, `docs/RELEASE.md`, feature doc, and any service
   unit/worker entry (`dominux service exec <name>`).

### 5.3 Skeleton example — builtin sound server (`AUDIO-SERVER`)

```
native/audio/
  audio.h          # dxa_* ABI: start/stop/fd/dispatch/subscribe/snapshot/buffer/
                   # set_volume/set_mute/set_default/error/abi; DXA_NO_LIB
  audio.c          # core state, mutex, versioned snapshot
  audio_mixer.c    # software mixing, format conversion
  audio_alsa.c     # dlopen("libasound.so.2") table, required/optional symbols, fallback
  audio_ring.c     # shared ring via memfd + dx_mmap for clients
  audio_json.c     # snapshot JSON into fixed buffer (dxa_snapshot/dxa_buffer)
  audio.map        # global: dxa_*; local: *;
  README.md        # rung: own code (b); ALSA rung e (LGPL dlopen only);
                   # resampler speexdsp rung c (BSD-3) vendored static
```

`Makefile` target `libdominux-audio.so.1`: compiles `audio*.c` with hidden visibility, links
`vendor/speexdsp/libspeexdsp.a` with `-Wl,--exclude-libs,ALL -Wl,--gc-sections -Wl,-z,defs`; no
`-lasound`; `DX_NO_ALSA` optional. `src/audio/backend.js` binds `dxa_*`, calls
`dxa_start()` → `-2` means ALSA missing (degrade to no audio, keep UI), reads snapshot only when
`dxa_snapshot() > 0`, polls `dxa_fd()`, never calls from the audio thread. The same `.so` is
used by the `audio` worker (`dominux service exec audio`, which owns the audio thread and
publishes the snapshot over the service control/D-Bus surface). The Pulse-compatible wire codec
lives in JS under `src/audio/pulse/*` (own code, rung b, golden-byte tests); no PulseAudio daemon.

## 6. Size and performance budgets

Measured baseline: release `.gz` 52,474,927 bytes (0.11.5, `dist/release/audit.log`; 34.2 MB at
0.11.0, jump at 0.11.1); `native/libdominux.so` 152,984 bytes with WebKit NEEDED,
`native/libdominux-wl.so` 87,104 bytes; 15 modules embedded (unstripped `target/release`:
`librt_gpui.so` ~189 MiB, `librt_gfx.so` ~51 MiB, `librt_ui_webview.so` ~11 MiB, etc.; `modules.sh`
strips before staging but all are embedded).

Proposed caps in `native/budget.json` (build fails when exceeded):

| Item | Cap |
| --- | --- |
| Base `libdominux.so.1` stripped | ≤ 128 KiB; NEEDED ⊆ {libc, libm, libgcc_s, libpthread, libdl} |
| `libdominux-wl.so.1` stripped (incl. vendored wayland-server + libffi) | ≤ 512 KiB |
| Hand-written feature `.so` stripped | ≤ 512 KiB |
| Icon feature (`stb_image` + `nanosvg` + zlib) | ≤ 256 KiB |
| Sound feature (own server + speexdsp, no ALSA static) | ≤ 1.5 MiB |
| BT feature (kernel sockets + TinyCrypt) | ≤ 512 KiB |
| D-Bus broker feature `.so` (if C) | ≤ 512 KiB (JS code in bundle) |
| Any single vendored static library | ≤ 2 MiB unless exception recorded |
| Total embedded native `.so`s | ≤ 4 MiB raw |
| Release `.gz` | soft 60 MiB, hard 64 MiB (baseline 52.5 MiB) |
| `rt:` modules staged | only dominux-needed modules (do not embed all 15; exclude `rt:gpui`/`rt:gfx` unless requested) |

Measurement and enforcement:

- `size -A native/libdominux*.so`, `stat -c %s`, `nm -D --defined-only | wc -l`, `readelf -d` NEEDED;
  compare to `native/budget.json`; record in `audit.log` as shown in §4.6.
- Strip native `.so`s in release; `-Wl,--gc-sections`; optional `-Os` for decoders/one-shot code.
- Optional features are separate `.so`s and loaded lazily; disabled features are not built/staged.
- Bundle payload is uncompressed; minimize embedded native bytes (outer `gzip -9n` compresses
  download only).
- CI command: `sh scripts/check.sh` runs `make -C native`, `scripts/audit-native.sh`,
  `scripts/size-budget.sh`, exports/NEEDED/license/fallback tests, then jsrex tests.

## 7. Build-script / Makefile / CI changes and mandatory tests

### 7.1 Concrete changes

| Target | Change |
| --- | --- |
| `native/Makefile` | Split popup into `native/popup/` → `libdominux-popup.so.1`; add feature targets, hidden visibility, version scripts, SONAME, `-z defs`, `-ffunction-sections -fdata-sections`, `-Wl,--gc-sections`, deterministic `ar rcsD`, strip option, `native/build/`, `check-exports`, `check-needed`, `size-report`, `vendor-verify`; remove optional `-l` links from base |
| `native/vendor/` | Add `manifest.json`, `SOURCE`, verbatim licenses, pinned sources/patches per §4.1; `scripts/vendor.sh --verify` |
| `native/libs.manifest`, `native/budget.json` | New generated/maintained files driving staging/materialization/doctor/audit/size |
| `scripts/build-release.sh` | Export `SOURCE_DATE_EPOCH`; `--features`/`--all-modules`; `--no-network`; stage manifest libs + notices + jsrex notices; run `scripts/audit-native.sh`, `scripts/license-check.sh`, `scripts/size-budget.sh`; strip native `.so`s; verify per-feature NEEDED; verify reproducibility optionally |
| `scripts/build-standalone.sh` | Use same staging helper/manifest/notices as build-release (no duplicated copy list) |
| `scripts/check.sh` | After `make -C native`, run `audit-native.sh`, `license-check.sh`, `size-budget.sh`; keep cargo/engine/JS gates; `sh -n` scripts |
| `tools/cli/layout.js` | Read `libs.manifest`; hash-check materialization; shared `open_native()` including wayland/features; generate a compiled-install manifest |
| `tools/cli/install.js` | Copy all manifest libs; keep module copy; write manifest for compiled installs |
| `tools/cli/update.js` / `verify` | Verify compiled-install manifest + materialized libs/modules; keep archive SHA-256/signature checks |
| `tools/cli/doctor.js` | Add `native-libs`, `modules`, `third-party`, `optional-deps` rows; check all `.so`s and hashes |
| `src/backend/shim.js`, `src/wayland/display.js`, feature adapters | Use shared `native` resolver; graceful missing feature `.so` |
| `scripts/audit-native.sh` (new) | Export/NEDED/size/sha audit + `audit.log` lines; fails on WebKit/GTK/PipeWire/libwayland NEEDED in base/features |
| `scripts/license-check.sh` (new) | Vendor dirs/licenses/SPDX/notices/jsrex notices coverage; fail on GPL/AGPL/forbidden |
| `scripts/repro-native.sh` (new) | Two native builds with fixed `SOURCE_DATE_EPOCH`; compare `.so` hashes |
| `scripts/vendor.sh` (new) | Verify pinned sources/tarball SHA-256; support `--offline`/`--no-network` |

### 7.2 Mandatory tests and gates

| Test / gate | Requirement |
| --- | --- |
| Export allowlist | `nm -D --defined-only` per `.so`: only `dx_*`, `dxpw_*`, `dxwl_*`, `dx<feat>_*`; no vendor/global/data symbols; expected ABI symbols present |
| NEEDED allowlist | `readelf -d`/`ldd`: base shim and features have only C runtime + vendored static (no `-l` optional system libs); no WebKit/GTK/PipeWire/libwayland-server NEEDED; `ldd` reports no `not found` |
| Missing-library fallback | For each optional feature, set its env override/`LD_LIBRARY_PATH` to a nonexistent path; adapter returns `null`/`Error`, does not throw; server/worker stays alive; `tests/wayland.test.js:110-116` is the model, extend to all features and `libdominux-popup`/audio/dbus/bt/icon |
| Missing feature `.so` | Compiled/installed tree missing a feature lib → `doctor` fails/reports, adapter degrades, base X11 continues |
| License test | `license-check.sh` + JS test: every vendor dir has LICENSE, SPDX allowed/conditional, forbidden rejected, `THIRD_PARTY_NOTICES.md` complete, jsrex notices in stage, LGPL entries marked separate-so/dlopen with relink note |
| Size budget | `size-budget.sh` against `native/budget.json`; `audit.log` has per-lib/module/bundle/binary sizes; fail on cap exceed |
| Reproducibility | Fixed `SOURCE_DATE_EPOCH` native double-build gives identical `.so` SHA-256; release `gzip -9n`; bundle entry order deterministic (or documented) |
| Layout | `make -C native layout` output matches JS struct offset tables for every new shared struct |
| ABI version | Adapter checks `dx<feat>_abi()`; test old/missing ABI returns a clear degradation/Error |
| Staging/install/layout | Fake version tree: manifest libs materialize/copy identically; altered lib detected by hash; compiled install gets verifiable manifest; doctor rows reflect present/missing/mismatch |
| `--no-network` | Release build succeeds with pinned vendor sources/caches and `CARGO_NET_OFFLINE=true`; fails if a vendor source is absent |
| Service parity | Feature `.so` works both in-server and under `dominux service exec <name>` using the same ABI/test harness |

## 8. Risks and open questions

### 8.1 Risks

- **ABI drift of system-dlopened libraries.** `libwayland-server` structs were compiled from
  system headers and copied by value; vendoring headers+library together (ADR-0002/§2.1) removes
  this. `libpipewire` headers/ABI may differ from the runtime library — add version checks
  (`pw_get_library_version` etc.) and require minimum versions; a host with an older library should
  fail to `NO_LIB` cleanly. `libxkbcommon` looks stable but keymap data (`/usr/share/X11/xkb`) is
  external; minimal images degrade to the builtin layout. Vulkan loader/ICD and GPU drivers vary.
- **Vendored security updates.** Pinned C (png/svg/crypto/wayland) needs CVE tracking, a documented
  update procedure in `native/vendor/<lib>/README.md`, and rebuilt releases. Never update at
  runtime; keep the vendored set small and exclude unused codecs.
- **LGPL/MPL compliance.** ALSA-lib, libsbc, soxr, sd-bus, libpulse, MPL resvg: static linking into
  an embedded feature `.so` is forbidden by this spec; separate `.so`/system `dlopen` needs source/
  object offer, notices, and legal confirmation that materialization preserves relinking. PulseAudio
  daemon is effectively GPL; dbus-daemon is GPL/AFL; BlueZ is GPL/mixed — avoid.
- **jsrex embedding limits.** `Bundle::add_dir` collects all files in memory, `encode()` copies
  again, and `op_core_asset_read` copies each file to JS; embedding many MB of `.so`/modules costs
  peak RAM/time at compile and install. Payload is uncompressed; `jsrex compile` embeds every staged
  file regardless of runtime module allowlist. `fs::read_dir` ordering is unsorted → reproducibility
  risk. New `rt:` modules require a static import in dominux JS to enter `__jsrex_modules__` and a
  jsrex workspace/modules.sh edit.
- **32-bit / 64-bit.** The ABI assumes 64-bit (`size_t`/`long`/pointer as i64, DRM struct offsets in
  JS, `dx_ioctl` `unsigned long`); `build-release.sh` refuses cross/other `--arch`
  (`scripts/build-release.sh:156-157`). Support is 64-bit only.
- **musl vs glibc.** The jsrex runtime is dynamically linked to glibc here (`libc.so.6`, `libm.so.6`,
  `libgcc_s.so.1`); release reproducibility is scoped to the same libc/toolchain/build path
  (`docs/RELEASE.md:89-91`). musl needs a dedicated toolchain/`cargo zigbuild` matrix and musl-built
  vendored `.so`s; glibc-built `.so`s cannot load on musl. Treat musl as unsupported until a
  release matrix exists; document glibc x86_64 primary.
- **Symbol collision/interposition.** Vendored symbols must be hidden/version-scripted; verify
  `rt:ffi`/libloading flags and keep C loaders `RTLD_LOCAL`; test two feature `.so`s with the same
  vendor lib; consider `-Wl,-Bsymbolic` for self-referencing vendor code.
- **Loader path/trust.** `DOMINUX_SHIM`, `DOMINUX_WL`, `DOMINUX_<FEAT>_LIB`, `LD_LIBRARY_PATH` and
  bare soname searches can load unexpected files; this is the trusted-code runtime contract
  (`jsrex/docs/api/ffi.md`), but report resolved paths in `doctor`, hash-check installed libs
  before `dlopen` where feasible, and prefer version-tree paths.
- **Accidental host linkage.** Releases built on a host with dev packages can silently acquire
  NEEDED edges (current WebKit case). Build releases in a controlled environment with explicit
  features and enforce the NEEDED audit as a release gate.
- **Module size.** `build-release.sh` embeds all jsrex modules, including huge `rt:gpui`/`rt:gfx`
  stacks dominux never imports; feature selection and module allowlisting are required to keep
  the download budget.

### 8.2 Open questions

- Whether to ship `libwayland-server` + `libffi` statically (recommended here, solves ABI/single
  binary) or keep system `dlopen` as a fallback build mode; confirm final size after strip.
- Whether the D-Bus broker stays pure JS (smallest, reuses `src/dbus`) or gains a C core for fd
  passing/throughput; prototype both before fixing the audio/dbus feature `.so` split.
- How far the builtin sound server must implement PulseAudio native protocol vs PipeWire's
  protocol to satisfy existing clients; keep system PipeWire via `dxpw_*` as fallback until
  compatibility tests exist.
- Whether `dbus-broker` (Apache-2.0 + LGPL libsystemd) is ever acceptable vs own broker; verify its
  exact LICENSE and static/dynamic libsystemd arrangement.
- Exact LGPL budget/legal sign-off for ALSA-lib, libsbc, sd-bus, soxr, libpulse; default remains
  system `dlopen` only.
- `--no-network` story for the sibling jsrex cargo build (vendored crates directory size vs
  rebuild cache) and for standalone Rust `cdylib` crates.
- Whether the dominux release should carry a complete SBOM of jsrex's Rust crate graph, V8/ICU and
  vendored JS beyond the current `jsrex/third-party-notices.md`.
- Whether `stb_image`/`nanosvg` satisfy tray icon coverage (including animated/multi-size and icon
  theme lookup) or whether libpng/resvg is needed; decide after a tray icon compatibility fixture
  set.
