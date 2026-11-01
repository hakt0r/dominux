# Runtime gaps

dominux is written against today's jsrex surface. This page tracks the
primitives it needs that are missing or still settling. Resolved items stay for
one release as a record of where the support lives.

## 1. Memory read/write over an FFI handle — resolved

`rt:ffi` can now read and write the memory a pointer handle names:

```text
op_ffi_read(handle: u64, len: u32) -> Uint8Array
op_ffi_write(handle: u64, bytes: Uint8Array) -> void
```

- Registry: `crates/rt-ffi/src/registry.rs` (`read_memory`, `write_memory`).
- Ops: `crates/rt-core/src/engine/ops/ffi.rs` (`op_ffi_read`, `op_ffi_write`,
  registered in `ops/mod.rs`).
- JS: `js/rt/ffi/memory.js` (`readMemory`, `writeMemory`).

`dominux` reaches them through `src/backend/shim.js` (`read_bytes`,
`write_bytes`). The handle stays opaque; JS never learns the address. `op_ffi_read`
caps a single read at 64 MiB. A later zero-copy variant can return a `BufRef`
into an arena without changing the call sites.

## 2. `dx_connect_unix` — being added

The shim C ABI has `int dx_connect_unix(const char *path)` for a blocking
`AF_UNIX`/`SOCK_STREAM` connect, plus `int dx_set_timeout(int fd, int
milliseconds)`. Both are declared in `native/dominux_shim.h`, implemented in
`native/dominux_shim.c`, and are not yet in the `SYMBOLS` table of
`src/backend/shim.js`. Nothing in the server uses them today.

## 3. Raw socket transport — still required

`loop.js` accepts X11 clients with `dx_socket_unix` / `dx_bind_unix`,
`dx_socket_tcp` / `dx_bind_tcp`, `dx_listen` / `dx_accept`, reads with
`dx_recv_fds`, writes with `dx_send` or `dx_send_fds`, and passes DRI3
descriptors through `SCM_RIGHTS`. `rt:net` is an HTTP/1.1 server
(`js/rt/net/server.js`), not a byte-stream listener, so the shim owns these
calls. This is the largest piece of C in the project and it is still only
syscalls. `dx_peer_addr` supplies the TCP peer for access control.

## 4. DRM event reads — still required

`ioctl(DRM_IOCTL_MODE_GETRESOURCES)` is request/response, but KMS delivers
page-flip and hotplug events by `read(2)` on the DRM fd. `wait_page_flip` in
`src/backend/drm_atomic.js` uses `dx_read` and parses `drm_event` records. No
runtime change is needed; it is listed because it is an unusual fd.

## 5. Vulkan loader — no change

`vkGetInstanceProcAddr` returns function pointers, which `rt:ffi` models as
opaque `ptr` handles. Structs are staged with `dx_alloc` plus
`write_bytes`/`read_bytes`. The only care is keeping `VkInstance`/`VkDevice`
handles in the pointer table.

## 6. Timers for the compositor — no change

`rt:std` signals give a tick source. dominux uses the page-flip event as its
clock and only arms a timer when the queue is empty.

## 7. Auth file parsing — no change

Xauthority is a big-endian record file. `src/protocol/xauth.js` parses it with
`DataView`; it never needs `libXau`.

## Accepted limitation

Polling every client with `dx_poll` is one syscall per tick, not one per event.
At 100 clients and 60 Hz this is negligible. If it ever matters, the shim can
expose `epoll` and the connection list becomes an fd set without touching the
protocol.
