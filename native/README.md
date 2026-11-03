# native

`libdominux.so` is a flat C ABI over syscalls. No display logic, no X11 types.

## ABI

- memory: `dx_alloc`, `dx_free`, `dx_mmap`, `dx_munmap`
- fds and io: `dx_open`, `dx_close`, `dx_read`, `dx_write`, `dx_ioctl`, `dx_open_card`
- unix sockets: `dx_socket_unix`, `dx_bind_unix`, `dx_listen`, `dx_accept`, `dx_connect_unix`, `dx_set_nonblock`, `dx_set_timeout`, `dx_recv`, `dx_send`
- fd passing: `dx_recv_fds`, `dx_send_fds`
- poll: `dx_poll`
- misc: `dx_getpid`, `dx_errno`, `dx_strerror`

Load it with `dlopen('libdominux.so.1')` through `rt:ffi`, then resolve symbols
with `dlsym`. `make` builds `libdominux.so` (and the `.so.1` link); `make layout`
prints `sizeof`/`offsetof` from the installed DRM, input, stat and socket
headers so the JS struct offsets can be checked against the real ABI.

Everything here is glue: protocol, KMS policy and Vulkan live in `../src`.

## PipeWire client

`pw.c`, `pw_load.c`, `pw_registry.c`, `pw_params.c`, `pw_action.c` and
`pw_json.c` are linked into `libdominux.so.1`. They add the `dxpw_*` ABI; they
do **not** add a link-time dependency on PipeWire.

- `make` compiles them only when `pkg-config --cflags libpipewire-0.3`
  succeeds, so a build host without the headers produces a shim without audio
  and every other symbol still links.
- `pw_load.c` resolves the fourteen non-inline PipeWire entry points through
  `dlopen("libpipewire-0.3.so.0")`. A host without the runtime library loads
  the shim normally and `dxpw_open()` returns `-1` with a reason; the tray
  element degrades to dim.
- A dedicated `pw_thread_loop` owns the graph connection. Registry globals,
  node `Props`, device `Profile`/`Route` params and the `default` metadata
  object are subscribed to; JS never polls the daemon.
- `dxpw_snapshot()` writes one JSON document into a fixed internal buffer when
  the state version changed, and returns `0` when it did not. JS reads it
  through `dxpw_buffer()`. Defaults, devices, profiles, ports, volume, mute and
  stream properties are all in that document.
- Writes are `dxpw_set_default(name, source)`, `dxpw_set_volume(id, milli)`
  (linear amplitude × 1000), `dxpw_set_mute`, `dxpw_set_profile` and
  `dxpw_set_port`. The cubic percentage the UI shows is computed in
  `../src/tray/audio/scale.js`, not here.
- `dxpw_open()` does two core syncs so the first snapshot already contains the
  registry and its info. A core error marks the connection dead; the next
  `dxpw_open()` tears the old thread loop down and reconnects. The provider
  calls `dxpw_reconcile()` every 30 s.

## Wayland host

`libdominux-wl.so.1` (built from `wayland.c`, `protocol/wl_bind.c` and the
vendored `protocol/xdg-shell-protocol.c`) is the `waylandX` host described by
`wayland.h`. It is a **separate** shared object: `libdominux.so.1` does not link
it and does not depend on Wayland.

- `libwayland-server.so.0` is `dlopen`ed in `dxwl_start()` and every core symbol
  is resolved with `dlsym`; there is no link-time dependency. A host without the
  library gets `DXWL_NO_LIB` and keeps serving X11.
- `protocol/*.xml` are the vendored upstream files (`xdg-shell`, `viewporter`,
  `linux-dmabuf-unstable-v1`, `xdg-decoration-unstable-v1` and
  `fractional-scale-v1`). The committed `.c`/`.h` are `wayland-scanner` 1.26
  output; `make` regenerates them from the XML only when `wayland-scanner` is
  on `PATH`, and otherwise uses the committed files.
- The socket is bound at `$XDG_RUNTIME_DIR/<name>` with exactly the name passed
  to `dxwl_start()`. `dxwl_fd()` is the `wl_event_loop` fd.
- Globals: `wl_compositor` v4, `wl_subcompositor` v1, `wl_shm` v1
  (ARGB8888/XRGB8888), `xdg_wm_base` v1, `wl_seat` v5 (pointer+keyboard),
  `wl_output` v3, `zwp_linux_dmabuf_v1` v3, `zxdg_decoration_manager_v1` v1,
  `wp_viewporter` v1, `wp_fractional_scale_manager_v1` v1 and
  `wl_data_device_manager` v3. The object versions follow the protocol headers
  at build time.
- `wl_shm` pools are `mmap`ed read-only and kept until the last buffer from the
  pool is destroyed. `dxwl_buffer_copy()` copies `width * 4` bytes per row from
  the buffer stride into the caller's stride; it answers `1` for a dmabuf
  buffer.
- `zwp_linux_dmabuf_v1` advertises ARGB8888 and XRGB8888 with the `LINEAR` and
  `INVALID` modifiers. `INVALID` means "implicit/unknown" and is treated as
  linear. A non-linear modifier is rejected: the params object gets the
  `invalid_format` protocol error (`unsupported dmabuf modifier`) and the
  client is disconnected. `dxwl_buffer_fd()` duplicates plane 0's fd into the
  caller's `int` and fills width/height/stride/format; the host keeps its own
  copy. Only plane 0 is described.
- `wl_subcompositor`/`wl_subsurface` track the parent, `set_position`,
  `place_above`/`place_below`, `set_sync`/`set_desync`. `get_subsurface` emits
  `DXWL_EV_SUBSURFACE` (child, parent), a position change emits
  `DXWL_EV_SUBSURFACE_PLACE` (child, x, y), and a child commit still emits
  `DXWL_EV_COMMIT` for the child surface.
- `xdg_popup` is real: `get_popup` places it from the positioner and emits
  `DXWL_EV_POPUP` (popup, parent, x, y), `grab`/`reposition` are accepted,
  `xdg_popup.destroy` and parent destruction emit `DXWL_EV_POPUP_DONE`, and
  `dxwl_popup_done()` sends `xdg_popup.popup_done`.
- `zxdg_decoration_manager_v1` defaults to server-side. `dxwl_decoration()`
  takes the ABI mode from `wayland.h` (`1` = server-side, `2` = client-side)
  and answers with that mode; the client's own `set_mode` only re-triggers the
  server decision.
- `wp_viewport.set_source`/`set_destination` are accepted. Every surface starts
  at `120` (1.0); `dxwl_surface_scale()` sends `preferred_scale` to the
  surface's `wp_fractional_scale_v1` object when one exists.
- `wl_data_device_manager` v3 serves the clipboard. A client-owned source that
  becomes the selection is wrapped in a host offer; `DXWL_EV_DATA_OFFER` carries
  its newline-separated mimes, `DXWL_EV_DATA_OFFER_DONE` ends the list and
  `DXWL_EV_SELECTION` names the readable offer. `dxwl_data_read()` creates a
  pipe, sends `wl_data_source.send` to the client and returns the read end.
- `dxwl_data_source()` creates a host source for the X side and broadcasts an
  offer to every data device. A Wayland client that calls `receive` gets a pipe
  write end; the host keeps it under a token and raises
  `DXWL_EV_DATA_SEND` (source, token, mime). `dxwl_data_supply()` writes the
  bytes and frees the token. Tokens outlive a tick and are closed with their
  source. `dxwl_selection_offer()` re-publishes an existing offer as the
  selection.
- `start_drag` is accepted and does nothing this round; `finish`, `set_actions`
  and `accept` are accepted, and `wl_data_source.cancelled` is reported as
  `DXWL_EV_DATA_CANCELLED` when a client destroys a source.
- Offers delivered to clients are never destroyed by the host: when a source
  goes away the offer resource stays until its client destroys it, because a
  freed server-side id cannot be reused while the client still reserves it.

Remaining stubs, on purpose:

- `wl_seat.get_touch` answers with a `missing_capability` error.
- `wl_shm_pool.resize` is ignored.
- `DXWL_EV_PING` is reported when a client answers `xdg_wm_base.pong`, with
  `a = 0` because a ping is not scoped to a surface (the header's event table
  shows `a = surface`). The host has no command that sends a ping.
- `dxwl_close_surface()` sends `xdg_toplevel.close` and then destroys the
  surface, xdg-surface, toplevel and any popup/subsurface/viewport/decoration
  resources, so late commands return `-1`.
