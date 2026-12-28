# native

The engine is split into one base syscall shim and lazy feature libraries. Every
library has hidden visibility, a flat `dx*` C ABI, no exceptions across FFI and a
manifest entry in `libs.manifest`; sizes are capped by `budget.json`.

| Library | ABI | Source | Notes |
| --- | --- | --- | --- |
| `libdominux.so.1` (required) | `dx_*` | `dominux_shim.c`, `pw*.c` | syscall glue, PipeWire client (`dxpw_*`), PipeWire optional via `dlopen` |
| `libdominux-wl.so.1` | `dxwl_*` | `wayland/*.c`, `protocol/*.c`, vendored `wayland` + `libffi` | Wayland host; static vendor libs, only `libc` NEEDED |
| `libdominux-popup.so.1` | `dx_popup_*` | `popup/` | offscreen WebKitGTK popup; rung-e system GTK/WebKit NEEDED |
| `libdominux-audio.so.1` | `dxa_*` | `audio/` | builtin sound server engine; ALSA via `dlopen` |
| `libdominux-bt.so.1` | `dxbt_*` | `bt/` | Bluetooth kernel glue (mgmt, L2CAP/RFCOMM/SCO, HIDP, uhid) |
| `libdominux-icon.so.1` | `dxicon_*` | `icon/`, vendored `stb_image` + `nanosvg` | JPEG/GIF/BMP/SVG decoding |

`make -C native` builds `FEATURES ?= wayland popup audio bt icon` (popup is
skipped when GTK 3/WebKitGTK 4.1 headers are absent). `make layout` prints
`sizeof`/`offsetof` for the installed DRM, input, stat, socket and Bluetooth
structures so JS offsets can be checked; `scripts/size-budget.sh`,
`scripts/audit-native.sh` and `scripts/vendor.sh --verify` gate sizes, exports,
NEEDED entries and pinned sources.

## Base shim (`libdominux.so.1`)

- memory: `dx_alloc`, `dx_free`, `dx_mmap`, `dx_munmap`, `dx_poke_ptr`, `dx_peek_ptr`
- fds and io: `dx_open`, `dx_close`, `dx_read`, `dx_write`, `dx_ioctl`, `dx_ioctl_val`, `dx_open_card`
- sockets: `dx_socket_unix`, `dx_bind_unix`, `dx_socket_dgram_unix`, `dx_bind_dgram_unix`, `dx_send_dgram_unix`, `dx_socket_tcp`, `dx_bind_tcp`, `dx_bind_tcp_host`, `dx_set_nodelay`, `dx_peer_addr`, `dx_peer_cred`, `dx_listen`, `dx_accept`, `dx_set_nonblock`, `dx_connect_unix`, `dx_set_timeout`, `dx_recv`, `dx_send`, `dx_recv_fds`, `dx_send_fds`
- poll/shm/memfd: `dx_poll`, `dx_shmat`, `dx_shmat_flags`, `dx_shmdt`, `dx_shm_size`, `dx_shm_new`, `dx_shm_free`, `dx_ptr_offset`, `dx_fd_size`, `dx_memfd_create`, `dx_dup`, `dx_dup3`, `dx_shmfence_trigger`, `dx_shmfence_reset`, `dx_shmfence_query`
- process: `dx_getpid`, `dx_getuid`, `dx_kill`, `dx_wait_status`, `dx_spawn_activated`
- misc: `dx_errno`, `dx_strerror`

Load with `dlopen('libdominux.so.1')` through `rt:ffi`; `src/backend/shim.js` is
the bindings table and exports `NULL`, `is_null`, `read_bytes`, `write_bytes`,
`cstring`, `load_shim`. Everything here is glue: protocol, KMS policy and Vulkan
live in `../src`.

### PipeWire client

`pw.c`, `pw_load.c`, `pw_registry.c`, `pw_params.c`, `pw_action.c`, `pw_json.c`
and `pw_levels.c` are linked into `libdominux.so.1` when the PipeWire headers
are present. They add the `dxpw_*` ABI and no link-time PipeWire dependency:
`pw_load.c` resolves the entry points from `libpipewire-0.3.so.0` at runtime
(`dxpw_open` returns `-1` with a reason when absent), a `pw_thread_loop` owns the
graph connection, `dxpw_snapshot()` publishes versioned state JSON, and writes
are `dxpw_set_default`, `dxpw_set_volume`, `dxpw_set_mute`, `dxpw_set_profile`
and `dxpw_set_port`.

## Feature libraries

- `audio/` (`native/audio/README.md`) owns ALSA PCM via `dlopen("libasound.so.2")`,
  mixing, format conversion/resampling, rings, worker thread, events and
  snapshots. Kernel PCM fallback and full UCM/mixer matrix controls are deferred.
- `bt/` (`native/bt/README.md`) owns only kernel ABI glue; SDP/GATT/profiles/
  BlueZ objects and the audio A2DP codec/control live in JS. Media/SBC native
  staging remains deferred (`dxbt_media_*` return `DXBT_ERR_UNSUPPORTED`).
- `icon/` (`native/icon/README.md`) decodes JPEG/GIF/BMP/SVG from vendored
  `stb_image` and `nanosvg`; PNG/XPM are pure JS in `src/icon/`.
- `popup/` owns the offscreen GTK/WebKitGTK snapshot popup (`dx_popup_*`); it is
  loaded lazily by `src/backend/popup.js` so hosts without GTK/WebKit still run
  X11 and the tray.

## Wayland host (`libdominux-wl.so.1`)

`libdominux-wl.so.1` is built from `wayland/*.c`, the committed
`protocol/*-protocol.c` files and the vendored static `libwayland-server` 1.26.0
+ `libffi` 3.4.6 (`vendor/wayland/`, `vendor/libffi/`, rung (c) in
`docs/specs/VENDORING.md` §2.1). The vendored archives are linked with hidden
visibility; the built library's only `NEEDED` entry is `libc.so.6`. The stripped
`libdominux-wl.so.1` has a 512 KiB cap in `native/budget.json`, including the
vendored runtime.

- `wayland/` is split by concern: `core`, `start`, `interfaces`, `surface`,
  `shm`, `buffers`, `dmabuf`, `syncobj`, `seat`, `input`, `input_extra`,
  `constraints`, `data`, `xdg`, `toplevel`, `subsurface`, `output`,
  `xdg_output`, `presentation`, `text_input`, `input_method`, `input_panel`,
  `activation`, `icon`, `idle` and `commands`; `wayland/internal.h` holds the
  shared records, constants and prototypes.
- `protocol/*.xml` are the upstream files (`xdg-shell`, `viewporter`,
  `linux-dmabuf-unstable-v1`, `xdg-decoration-unstable-v1`,
  `fractional-scale-v1`). The committed `.c`/`.h` are `wayland-scanner` 1.26.0
  output; `make` regenerates them only when `wayland-scanner` is on `PATH`.
- The socket is bound at `$XDG_RUNTIME_DIR/<name>` with exactly the name passed
  to `dxwl_start()`; `dxwl_fd()` is the `wl_event_loop` fd.
- Globals include `wl_compositor` v6, `wl_shm` v1 (ARGB8888/XRGB8888/ABGR/XBGR),
  `wl_seat` v5 (pointer/keyboard/touch), `xdg_wm_base` v6, `wl_subcompositor` v1,
  `wp_viewporter` v1, `wp_fractional_scale_manager_v1` v1,
  `zxdg_decoration_manager_v1` v2, `zwp_linux_dmabuf_v1` v5,
  `wl_data_device_manager` v3, `wp_presentation` v2,
  `zxdg_output_manager_v1` v3, text-input-v3/input-method-v2/input-panel-v1,
  virtual-keyboard-v1, xdg-activation-v1, xdg-toplevel-icon-v1,
  idle-inhibit-v1, ext-idle-notify-v2, pointer-constraints-v1,
  relative-pointer-v1, pointer-gestures-v3, linux-drm-syncobj-v1,
  primary-selection-v1 and gtk-primary-selection-v1, cursor-shape-v2,
  ext-image-capture-source-v1 / foreign-toplevel capture source /
  image-copy-capture-v1, `zwlr_layer_shell_v1` v5 and
  `zwlr_screencopy_manager_v1` v3. JS config gates enable/disable capture,
  screencopy and layer-shell behavior.
- `wl_shm` pools are `mmap`ed read-only, resized by `resize`, and kept until
  their buffers are destroyed. `dxwl_buffer_copy()`/`buffer_copy_rect()` and
  `dxwl_buffer_fd()` expose shm copies and dmabuf plane 0.
- dmabuf imports advertise ARGB8888/XRGB8888 with `LINEAR`/`INVALID` modifiers
  (non-linear rejected with the `invalid_format` protocol error); plane 0 is
  described to JS.
- Popups, subsurfaces, decorations, viewports, data device/primary selection,
  drag source/target state machines, touch/gestures/constraints, text-input/IME,
  activation/icons/idle, syncobj, capture/screencopy and layer-shell are wired
  through `dxwl_event`/`dxwl_*` commands in `wayland.h` and `wayland.map`.
- Deliberate omissions: `security-context-v1`, `xdg_dialog_v1`,
  `ext-foreign-toplevel-list-v1` as a public global, tablet protocols and
  client sandboxing.
