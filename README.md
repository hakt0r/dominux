# dominux

A Vulkan-only DRM/KMS X11 server written in plain jsrex JavaScript, with FFI as
the only escape hatch to the kernel and the GPU.

`dominux` is not an Xorg fork, not XWayland, and not a Wayland compositor. It
speaks the X11 wire protocol to clients, owns the DRM master, scans out through
KMS, and renders through Vulkan. Nothing in the display path goes through GLX,
EGL, GBM, Pixman, or a software rasteriser.

```
clients ── unix socket ──► x11 codec ──► server state ──► Vulkan/dmabuf
                                                            │
                                               DRM/KMS atomic commit
```

## The rig

1. **The smallest bootable Linux kernel** that has DRM, evdev, unix sockets and
   initramfs. `kernel/dominux.config` is a `tinyconfig` fragment;
   `scripts/build-kernel.sh` builds it.
2. **Only the runtime deps jsrex needs**: libc, libdrm, libvulkan (plus one
   ICD), and whatever the protocol needs to load. `scripts/make-initramfs.sh`
   stages exactly those and the `jsrex` binary.
3. **dominux itself**, which is this directory.

`scripts/run-qemu.sh` boots the pair on `virtio-gpu` so the whole server can be
developed on a laptop.

## Status

This is a bring-up tree, not a 1.0. The wire layer, resource model, core request
set and extension dispatch are in place. The renderer and KMS backends are
deliberately separated so either can be replaced without touching the protocol.

| Area | State |
| --- | --- |
| X11 connection setup, auth, byte order | implemented |
| Core requests, replies, events, sequences | 102 opcodes implemented; see `docs/PROTOCOL.md` |
| Resource / window / property / selection model | implemented |
| BIG-REQUESTS | 1 minor opcode (`Enable`), framing in `connection.js` |
| XFIXES | 35 minor opcodes |
| DAMAGE | 5 minor opcodes |
| XInput2 | 25 minor opcodes (device model, selection, warp, grabs) |
| DRI3 | 9 minor opcodes (fd passing, pixmap records, fences, modifiers reply) |
| RENDER | 26 minor opcodes; drawing recorded, damage queued |
| PRESENT | 6 minor opcodes |
| SHAPE | 9 minor opcodes |
| Composite | 9 minor opcodes |
| RANDR | 20 minor opcodes |
| MIT-SHM | 8 minor opcodes |
| SYNC | 20 minor opcodes |
| XKEYBOARD | 9 minor opcodes |
| GLX | 18 minor opcodes |
| XTEST | 4 minor opcodes |
| XC-MISC | 3 minor opcodes |
| Xinerama | 6 minor opcodes |
| X-Resource | 6 minor opcodes |
| DRM/KMS output | atomic commit and page-flip events implemented |
| Vulkan | dmabuf import/export implemented; compositor solid-fill/blit only |
| Text rasterisation | none; glyph requests are parsed and damage is queued |
| evdev input | key/button/axis translation, XI2 events |
| Software fallback | none, by design |

The backend `open_display` path wires DRM/KMS, Vulkan and evdev. The optional
backend hooks used by RENDER, DRI3 export and MIT-SHM (`composite`, `draw`,
`text`, `render_node_fd`, `export_pixmap`, `shm_*`) are not all supplied by that
path; the request layer records state and damage regardless.

The honest gaps are listed in [`docs/RUNTIME-GAPS.md`](./docs/RUNTIME-GAPS.md).

## Run

Inside a jsrex checkout:

```sh
jsrex run projects/dominux/src/main.js -- :1 -auth ~/.Xauthority
```

On a TTY with a DRM device it claims the master. The expected deployment is the
initramfs made by `scripts/make-initramfs.sh`.

```sh
DISPLAY=:1 xeyes
DISPLAY=:1 glxgears     # GLX handshake; swap enters the present queue
```

## Run the smoke

Headless, no DRM device:

```sh
sh scripts/smoke.sh
```

Boot the kernel and initramfs under QEMU with `virtio-gpu`:

```sh
sh scripts/run-qemu.sh --kernel kernel/out/bzImage --initrd dist/initramfs.cpio.gz
```

`scripts/run-qemu.sh` also accepts `--disk`, `--display gtk|none|egl-headless`,
`--memory MB` and `--cpus N`. `scripts/check.sh` runs the runtime tests, the
native build and a shell syntax pass.

## Layout

```
src/protocol/   wire codec and constants: opcodes, extensions, per-extension
src/server/     state machine: connection, dispatch, resources, windows, input
src/server/core/  one file per core request family; index.js merges handlers
src/ext/        one file per X extension, all behind the same handler shape
src/backend/    shim, DRM/KMS (drm*.js, structs*.js), Vulkan (vk*.js),
                evdev, cursor, display, framebuffer
native/         single C file: mmap/ioctl/socket/SCM_RIGHTS glue and layout probe
kernel/         tinyconfig fragment
rootfs/         initramfs init script and /etc/dominux.json
scripts/        build-kernel, make-initramfs, run-qemu, check
docs/           architecture, protocol coverage, constants, backend, runtime gaps
tests/          codec and fixture tests
```

## Design rules

- **The wire is the ABI.** Every request is parsed from bytes; no Xlib structs,
  no generated headers, no C server types.
- **JS owns policy, C owns syscalls.** `native/dominux_shim.c` is a flat C ABI
  over `open`/`ioctl`/`mmap`/`recvmsg`. It contains no display logic.
- **One tick, one flush.** Input, KMS events and client requests are drained per
  loop iteration and every client's output is flushed once, mirroring jsrex's
  batch contract.
- **Small files.** A module over ~250 lines has two concerns; split it.

## License

MIT. See [`LICENSE`](./LICENSE).
