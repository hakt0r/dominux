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
| RENDER | 26 minor opcodes; clip lists, repeat modes, linear/radial/conical gradients, glyphs and traps draw through the Vulkan pipeline |
| PRESENT | 6 minor opcodes |
| SHAPE | 9 minor opcodes |
| Composite | 9 minor opcodes |
| RANDR | 20 minor opcodes |
| MIT-SHM | 8 minor opcodes |
| SYNC | 20 minor opcodes |
| XKEYBOARD | 9 minor opcodes; real keymap/modifier state, client overrides, StateNotify |
| GLX | 18 minor opcodes |
| XTEST | 4 minor opcodes |
| XC-MISC | 3 minor opcodes |
| Xinerama | 6 minor opcodes |
| X-Resource | 6 minor opcodes |
| DRM/KMS output | `SETCRTC` modeset plus double-buffered page flips with vblank completion, hardware cursor plane, dmabuf scanout |
| Vulkan | SPIR-V shaders, blend pipelines (over/src/add/in/out/atop/xor), textures, A8 glyph masks, triangle path, dmabuf import/export, device entry points via `vkGetDeviceProcAddr` |
| Text rasterisation | 8x8 core font plus an A8 RENDER glyph atlas |
| Compositor | walks the window tree, clips to parents, draws borders and the software cursor into the scanout image |
| evdev input | key/button/axis translation, XI2 events |
| Software fallback | none: the CPU path only copies the Vulkan result to a dumb framebuffer when dmabuf export is unavailable |

The backend `open_display` path wires DRM/KMS, Vulkan and evdev. The renderer
lives in `src/backend/vk/`; `src/backend/compositor.js` stacks window images and
`src/server/render_ops.js` is the only bridge from protocol drawing to GPU ops.

## Verified, not promised

```sh
# Vulkan 2D pipeline on lavapipe, with a pixel readback assertion
VK_ICD_FILENAMES=/usr/share/vulkan/icd.d/lvp_icd.json \
  jsrex run projects/dominux/scripts/renderer-selftest.js

# boot the tiny kernel on virtio-gpu, run an X11 client, read the scanout
sh projects/dominux/scripts/vmtest.sh

# same, but with virtio-gpu-gl + venus so the server uses the dmabuf path
sh projects/dominux/scripts/vmtest.sh --venus
```

The default (`cpu`) run ends with a QMP screendump analysed on the host. Last
run:

```
screen 1280x800
black=944000/1024000 (92.2%) window-red=70715 window-white=3405 window-nonblack=80000
vmtest: PASS
```

The `--venus` run selects `SCANOUT prime`: Mesa's virtio driver, dmabuf export,
GEM import, `ADDFB2` and `SETCRTC` all succeed. Pixel verification there is
limited to the client's RENDER markers: QEMU's `egl-headless` backend cannot
screendump, and the venus dmabuf is not mmappable from the guest. That is a
verification gap, not a rendering gap.

The honest gaps are listed in [`docs/RUNTIME-GAPS.md`](./docs/RUNTIME-GAPS.md).

## Install, launch and update

`dominux` is the user-facing command: a launcher TUI, a minimal installer, an
updater and a session runner. It is compiled into a standalone executable with
`jsrex compile`; no `jsrex run` is involved at runtime. Published builds live at
<https://dominux.hktr.de>.

```sh
curl -fsSL https://dominux.hktr.de/install.sh | sh

dominux                  # launcher TUI
dominux session          # server + profile: i3, theme, launcher, terminal, services
dominux session --plan   # show the resolved component plan
dominux dm enable --now  # systemd display manager on tty1
dominux update           # verify and swap a release
dominux doctor           # DRM, Vulkan, libraries, components, install integrity
dominux service install --now   # systemd user units
```

The installer verifies the release SHA-256 before installing; `update` does the
same and keeps the old version on any failure. A release is one self-contained
executable — the CLI, the X server and every asset (theme, wallpaper, fonts,
native shim) are inside it. `--help` works on every command.
See [`docs/CLI.md`](./docs/CLI.md) for the full surface, the session config, the
systemd units, the launcher keys and troubleshooting,
[`docs/BUNDLES.md`](./docs/BUNDLES.md) for the component policy and the display
manager, and [`docs/RELEASE.md`](./docs/RELEASE.md) for the auditable build.

## Run

The release ships one standalone executable. It is the CLI, and it is the X
server when invoked as `--server`; `dominux session` spawns it that way and
sets `DOMINUX_SHIM`/`LD_LIBRARY_PATH` for the native shim it installs into
`versions/<v>/lib`. The JS tree is only a build input.

```sh
bin/dominux --server -- :1 -auth ~/.Xauthority
```

On a TTY with a DRM device it claims the master. The expected deployment is the
initramfs made by `scripts/make-initramfs.sh`.

```sh
DISPLAY=:1 xeyes
DISPLAY=:1 glxgears     # GLX handshake; swap enters the present queue
```

Inside a jsrex checkout, build the artifacts and run them:

```sh
make standalone            # dist/standalone/bin/{dominux,dominux-server}
dist/standalone/bin/dominux doctor
jsrex run projects/dominux/src/main.js -- :1 -auth ~/.Xauthority   # dev only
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
tools/          the dominux CLI: session profiles, components, dm, TUI
contrib/        text-only theme assets and the bundle drop-in directory
scripts/        build-kernel, make-initramfs, run-qemu, check
docs/           architecture, protocol, bundles, backend, runtime gaps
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
