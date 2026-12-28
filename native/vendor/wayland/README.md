# wayland (vendored)

libwayland-server 1.26.0 is vendored as rung (c) per `docs/specs/VENDORING.md`
§2.1: pinned upstream C source is built into a deterministic static archive and
statically linked into `libdominux-wl.so.1`. The upstream `COPYING` license is
kept verbatim as `LICENSE`.

Included from upstream `src/`: `wayland-util.c`, `wayland-server.c`,
`wayland-shm.c`, `event-loop.c`, `connection.c`, `wayland-os.c` and their
private headers. `src/wayland-protocol.c` and
`include/wayland-server-protocol.h` are unmodified `wayland-scanner 1.26.0`
output generated from `protocol/wayland.xml`. Client, cursor and scanner
sources are excluded.

`config.h` records the Linux configuration that meson would produce for this
release (`HAVE_ACCEPT4`, `HAVE_MEMFD_CREATE`, `HAVE_MREMAP`, `HAVE_GETTID`,
etc.). No upstream source file is patched; `PATCHES/` is empty.
