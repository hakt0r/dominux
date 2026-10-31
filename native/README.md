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

## Wayland host

`libdominux-wl.so.1` (built from `wayland.c`, `protocol/wl_bind.c` and the
vendored `protocol/xdg-shell-protocol.c`) is the `waylandX` host described by
`wayland.h`. It is a **separate** shared object: `libdominux.so.1` does not link
it and does not depend on Wayland.

- `libwayland-server.so.0` is `dlopen`ed in `dxwl_start()` and every core symbol
  is resolved with `dlsym`; there is no link-time dependency. A host without the
  library gets `DXWL_NO_LIB` and keeps serving X11.
- `protocol/xdg-shell.xml` is the vendored upstream file. The committed
  `.c`/`.h` are `wayland-scanner` 1.26 output; `make` regenerates them from the
  XML only when `wayland-scanner` is on `PATH`, and otherwise uses the committed
  files.
- The socket is bound at `$XDG_RUNTIME_DIR/<name>` with exactly the name passed
  to `dxwl_start()`. `dxwl_fd()` is the `wl_event_loop` fd.
- Globals: `wl_compositor` v4, `wl_shm` v1 (ARGB8888/XRGB8888), `xdg_wm_base` v1,
  `wl_seat` v5 (pointer+keyboard) and `wl_output` v3. The object versions
  follow the protocol headers at build time.
- `wl_shm` pools are `mmap`ed read-only and kept until the last buffer from the
  pool is destroyed. `dxwl_buffer_copy()` copies `width * 4` bytes per row from
  the buffer stride into the caller's stride.

Milestone-1 stubs, on purpose:

- `xdg_popup` and `xdg_positioner` are accepted and ignored (no child windows
  yet).
- `wl_seat.get_touch` answers with a `missing_capability` error.
- No `wl_keyboard.keymap` is sent (libxkbcommon arrives in milestone 2);
  `dxwl_keyboard_enter` therefore announces an empty pressed-key array.
- `wl_shm_pool.resize` is ignored.
- `dxwl_buffer_fd()` always returns `-1`: dmabuf is milestone 3.
- `DXWL_EV_PING` is reported when a client answers `xdg_wm_base.pong`, with
  `a = 0` because a ping is not scoped to a surface (the header's event table
  shows `a = surface`). The host has no command that sends a ping this
  milestone.
- `dxwl_close_surface()` sends `xdg_toplevel.close` and then destroys the
  surface, xdg-surface and toplevel resources, so late commands return `-1`.
