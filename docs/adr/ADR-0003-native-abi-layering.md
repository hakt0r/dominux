# ADR-0003 — Native feature shared objects and flat ABI layering

- Status: proposed
- Date: 2026-12-27
- Scope: `native/`, `src/backend/`, `src/wayland/`, `src/tray/`, `src/<feature>/backend.js`,
  `tools/cli/{layout,install,doctor,update}.js`, `scripts/build-release.sh`, `scripts/check.sh`,
  and the service worker protocol (`dominux service exec <name>`).
- Related: supersedes no earlier ADR; complements ADR-0002 (dependency licensing/bundling).

## Context

dominux already has two native loading shapes:

- `libdominux.so.1` is the flat syscall shim (`dx_*` functions, `native/dominux_shim.h`), loaded by
  `src/backend/shim.js` through `rt:ffi`.
- `libdominux-wl.so.1` is a separate optional host (`dxwl_*`, `native/wayland.h`), loaded by
  `src/wayland/display.js` through `rt:ffi`, with a `dxwl_subscribe` callback sink and a poll fd.

The current implementation is inconsistent in places: the base shim also carries PipeWire client
code and WebKit popup code (`native/dominux_shim.c`, `native/pw*.c`), and `libdominux-wl.so.1`
resolves its own path only from `LD_LIBRARY_PATH`-style candidates rather than the installed version
tree. Direct `rt:ffi` `dlopen` of system libraries (Vulkan, xkbcommon, nested X11) exists outside a
single adapter. New features (D-Bus bus, sound server, Bluetooth, tray icons, waylandX, multiseat/
mesh) must not repeat those inconsistencies, and they must work both in-server and inside isolated
worker processes (`dominux service exec <name>`, ADR-0001).

`rt:ffi` already defines the JS side of the boundary (`jsrex/docs/api/ffi.md`): symbols are resolved
with a compact signature, calls use opaque `Pointer` values and integer-sized arguments, callbacks
are queued and drained after the call that produced them (not re-entrant), and `readMemory`/
`writeMemory` copy explicit bytes. The C side must therefore expose a simple, fixed, flat ABI.

## Decision

### 1. One feature per shared object

- Every native feature is its own `libdominux-<feature>.so.1` with SONAME set:
  - `libdominux.so.1` — base syscall shim (`dx_*`), **no optional link dependencies; only the C
    runtime (`libc`, `libm`, `libgcc_s`, `libpthread`/`libdl` where applicable)**.
  - `libdominux-wl.so.1` — waylandX host (`dxwl_*`); its Wayland server runtime is vendored per
    ADR-0002 or resolved through a checked symbol table, never a hard `-l` dependency of the shim.
  - `libdominux-dbus.so.1`, `libdominux-audio.so.1`, `libdominux-bt.so.1`,
    `libdominux-icon.so.1`, `libdominux-mesh.so.1`, … — one per feature spec.
- A feature `.so` is loaded **lazily** when that feature is enabled or first used. Nothing links it
  at ELF level; absent, disabled or failed features cost no runtime and no startup cost.
- Features loaded in-server (`src/main.js` / `src/server/loop.js`) and features loaded by a service
  worker (`dominux service exec <name>`) use the same `.so` and the same ABI. The worker process is
  a trust/isolation boundary, not a different native interface.

### 2. Single JS adapter per feature

- Each feature has exactly one JS binding/adapter: `src/backend/<feature>.js` for server-side
  primitives or `src/<feature>/backend.js` for a subsystem (following `src/tray/audio/backend.js`
  and `src/backend/xkb-ffi.js`). No other JS file calls `dlopen` or resolves feature symbols.
- The adapter owns:
  - the symbol table (name + exact signature, mirroring the C header),
  - the library path resolution (shared `open_native(name)` helper: `DOMINUX_<FEAT>_LIB` for tests
    and dev, then the installed `versions/<v>/lib/<name>` from `layout.lib_dir()`, then dev
    candidates),
  - ABI version check (`dx<feat>_abi()` when present) and missing-symbol handling,
  - conversion between flat C records and plain JS records, and
  - degradation to `null` or an `Error` value on `NO_LIB`, missing library or missing symbol.
- All native loading still happens through `rt:ffi`; `src/backend/*` (plus the feature's own
  `backend.js`) is the only place that names native symbols.

### 3. Flat C ABI and naming

- Exported functions are `dx<feat>_<verb>` (base shim keeps `dx_<verb>`; wayland host keeps
  `dxwl_<verb>`). No C++ name mangling, no structs passed by value that contain pointers, no
  cross-boundary exceptions.
- Public header `native/<feature>/<feature>.h` is the complete ABI contract:
  - constants/errors: `DX<FEAT>_OK = 0`, `DX<FEAT>_ERR = -1`, `DX<FEAT>_NO_LIB = -2` (plus
    feature-specific negative codes); `const char *dx<feat>_error(void)` returns a host-owned
    message valid until the next call;
  - lifecycle: `int dx<feat>_start(...)`, `void dx<feat>_stop(void)`;
  - poll integration: `int dx<feat>_fd(void)` returning a pollable fd, `int dx<feat>_dispatch(int
    timeout_ms)` called from the JS tick;
  - events: `int dx<feat>_subscribe(cb, user)` where `typedef void (*dx<feat>_event_cb)(void *user,
    const dx<feat>_event *event)`; `dx<feat>_event` is a fixed record of `int32_t`/`uint32_t`/fd/
    bounded `char[]` fields, like `dxwl_event` in `native/wayland.h`;
  - state and commands: `dx<feat>_snapshot()`, `dx<feat>_buffer()`, `dx<feat>_set_*`, etc.;
  - additive version probe: `int dx<feat>_abi(void)` returning an integer ABI version.
- Error returns are values: C returns negative codes and never calls `exit`/`abort`/throws. The JS
  adapter turns negative results and missing libraries into `Error` values or `null`; no exception
  crosses FFI. A C failure never takes down the server or a worker.

### 4. Events, threads and buffering

- **Callbacks are only installed on the main loop thread and only fire during `dx<feat>_dispatch`**
  (the `dxwl_subscribe` pattern). C copies each event into a stable ring slot before invoking the
  `rt:ffi` trampoline, because `rt:ffi` delivers callbacks after the C call returns; the ring must
  be size-bounded and documented.
- **No JS callbacks from worker threads.** A feature that owns a thread (audio device, PipeWire
  thread loop, decode worker) must publish state through a mutex-protected snapshot with a version
  counter (`dxpw_snapshot`/`dxpw_buffer` pattern) and/or a wake fd included in `dx<feat>_fd()`. JS
  polls the fd / reads the snapshot on its tick. A worker never calls into the JS trampoline.
- **Threading rule for the JS side:** one `rt:ffi` call per state transition; no blocking calls on
  the JS isolate; `dispatch(timeout_ms)` is bounded and driven by the server tick (`src/server/loop.js`
  with `dx_poll`). This matches jsrex's one-drain, one-flush contract.
- **FD ownership is explicit in the header:** `-1` means none; a returned fd marked owned is closed
  by the receiver; a host-retained fd is duplicated (`dup`/`F_DUPFD_CLOEXEC`) before return; a
  callback event carrying an fd that is replaced/queued must state who closes it (the wayland host
  documents `fd` ownership in `native/wayland.h`).
- **Buffer ownership is explicit:** pointers returned by `error()`/`buffer()` are valid only until
  the next call on the feature or the next `dispatch()`; JS copies with `rt:ffi` `readMemory`
  immediately. Fixed internal buffers report required/capped length and never expose a dangling
  heap pointer across calls.
- **No exceptions across FFI:** C has no exceptions; any C++ or Rust code uses `-fno-exceptions` /
  `panic = "abort"` and catches errors internally, returning a negative code. No `longjmp`, no
  signal-based error handling, no `unwrap`/`expect`/`abort` in library paths.

### 5. Struct layout verification

- Any C struct shared with JS is represented by explicit byte offsets in JS (as today in
  `src/backend/structs*.js`) and verified by `native/layout.c`: `make -C native layout` prints
  `sizeof`/`offsetof` for every shared struct, and a test compares those values with the JS layout
  tables. A mismatch is a build/CI failure, not a runtime surprise.
- Feature headers that mirror kernel or external APIs are checked the same way; no reliance on
  compile-time `sizeof` in JS.
- `dx<feat>_abi()` changes whenever a shared struct layout or exported function signature changes;
  additions are allowed without removal, removals/shape changes require a new version and adapter
  branch.

### 6. `native/libs.manifest` is the single source of truth

- The manifest entry per library carries: `name`, aliases (`.so`, `.so.1`), SHA-256, feature id,
  required vs optional, list of ABI prefixes/symbols, and license/spdx for notices.
- `scripts/build-release.sh` reads it to stage native `.so`s into the jsrex compile tree;
  `tools/cli/layout.js` reads it to materialize them into `versions/<v>/lib/`;
  `tools/cli/install.js` copies them; `tools/cli/doctor.js` and `dominux verify` hash them and
  report missing/mismatched/optional entries; `scripts/audit-native.sh` checks exported symbols and
  NEEDED lists against it.
- A feature added under `native/<feature>/` is not "installed" until the manifest, staging,
  materialization and doctor entries exist; tests cover that path.

## Consequences

- All existing features keep a flat, C-only ABI that JS can drive through `rt:ffi`; feature
  isolation (worker process or in-server) only changes which process hosts the same `.so`.
- The base shim stays tiny and loadable on every host; a broken optional library or feature never
  prevents X11 startup.
- The JS tick remains the only place JS code runs: no re-entrant callbacks from C, no worker-thread
  JS, and no blocking inside FFI calls.
- Every new feature pays for: a public header, an ABI version function, one JS adapter, layout
  verification, manifest entry, audit and fallback tests. That is deliberate: it is the cost of
  keeping one binary and two isolation models trustworthy.
- JS adapters are slightly longer (symbol tables and conversions) but the rest of dominux sees only
  plain records, `null`, or `Error` values.
- Version-skew risk is reduced to a testable manifest/hash problem: a stale or wrong `.so` is
  rejected by `dx<feat>_abi()` and reported by `doctor`/`verify`.

## Alternatives considered

- **Keep appending feature code to `libdominux.so.1`.** Rejected: every added system library becomes
  a hard load dependency; feature failure/crash affects all of dominux; optional features cannot be
  omitted from the download.
- **Call `rt:ffi` `dlopen` directly from feature JS.** Rejected: symbol signatures, error handling,
  ABI version checks and path resolution would be duplicated, and `rt:ffi` callbacks would be
  installed ad hoc. A single adapter per feature is smaller and testable.
- **Expose jsrex `rt:` plugin ops for dominux features.** Rejected as the default: it couples
  dominux features to the sibling jsrex build id/workspace and Rust crate graph, whereas dominux
  features are C/syscall-facing and already work as flat `rt:ffi` libraries. (A jsrex `rt:` module
  remains allowed under ADR-0002 rung (d) for a Rust-only capability.)
- **Event callbacks from worker threads into JS trampolines.** Rejected: `rt:ffi` callbacks are
  delivered on the calling context and must not re-enter JS arbitrarily; worker state uses
  snapshot/version + poll fd instead.
- **Decode structs in C into JSON for every call.** Rejected: fixed records plus explicit offsets
  and `readMemory` are cheaper and already the wayland/shim convention; snapshots are used for
  large state.
- **Drop the version function and rely on SHA-256/build id only.** Rejected: `.so`s materialized
  from older installs, env overrides or dev builds need a cheap ABI check at load; `dx<feat>_abi()`
  gives the adapter a defined compatibility branch.

## References

- `native/dominux_shim.h`, `native/dominux_shim.c`, `native/wayland.h`, `native/wayland.c`
- `native/protocol/wl_bind.{c,h}`, `native/pw.h`, `native/pw_load.c`
- `native/layout.c`, `native/Makefile`
- `src/backend/shim.js`, `src/backend/xkb-ffi.js`, `src/backend/vulkan.js`,
  `src/wayland/display.js`, `src/tray/audio/backend.js`, `src/tray/popup.js`
- `jsrex/docs/api/ffi.md`, `jsrex/crates/rt-ffi/src/library.rs`
- `tools/cli/layout.js`, `tools/cli/install.js`, `tools/cli/doctor.js`, `tools/cli/update.js`
- `docs/adr/ADR-0001-subsystem-isolation.md`, `docs/adr/ADR-0002-vendoring-and-bundling.md`
- `docs/RELEASE.md`, `docs/BACKEND.md`, `native/README.md`
- `docs/specs/VENDORING.md` (template, manifest, gates)
