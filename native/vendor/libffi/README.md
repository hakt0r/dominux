# libffi (vendored)

libffi 3.4.6 is vendored as rung (c) per `docs/specs/VENDORING.md` §2.1 and
statically linked with libwayland-server into `libdominux-wl.so.1`. The
upstream `LICENSE` (MIT) is kept verbatim.

Included: generic core sources (`prep_cif.c`, `types.c`, `raw_api.c`,
`java_raw_api.c`, `closures.c`, `tramp.c`, `dlmalloc.c`) and the
x86_64-linux-gnu backend (`x86/ffi64.c`, `x86/ffiw64.c`, `x86/unix64.S`,
`x86/win64.S` and headers).
Other architectures are excluded. `include/fficonfig.h` and `include/ffi.h`
are the configure output for `--host=x86_64-pc-linux-gnu --disable-shared
--enable-static --disable-docs`. No upstream source file is patched.
