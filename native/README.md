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
