# Roadmap

The goal is a server that runs a modern desktop session: a window manager, a
terminal, a browser, and a toolkit (GTK4/Qt6) with hardware rendering.

## 0 — bring-up (this tree)

- [x] connection setup, MIT-MAGIC-COOKIE-1, byte order
- [x] core request dispatch, replies, events, sequence accounting
- [x] resource / window / property / selection model
- [x] BIG-REQUESTS
- [x] XFIXES, XDAMAGE
- [x] XInput2 device model and event selection
- [x] DRI3 fd passing
- [x] RENDER formats, pictures, composite recording
- [x] PRESENT pixmap swap and completion events
- [x] RANDR output/crtc/mode listing
- [x] SHAPE rectangles/masks
- [x] COMPOSITE redirect + window pixmap
- [x] MIT-SHM, SYNC counters, XCMISC, Xinerama, XRes
- [x] XKB state and map responses
- [x] GLX 1.4 handshake with DRI3-backed buffers
- [x] full keymap from evdev → XKB map
- [x] Vulkan 2D pipeline: SPIR-V shaders, blend ops, textures, A8 glyph masks,
      triangles, scissor, uploads and readback
- [x] compositor over window images with parent clipping, borders and cursor
- [x] core draw ops and RENDER execute on the GPU
- [x] virtio-gpu KMS boot and scanout proven in QEMU
- [x] double-buffered page flips paced by vblank completion
- [x] hardware cursor plane
- [x] RENDER clip lists, repeat modes and all gradient types
- [x] XKB real keymap, modifiers and client overrides
- [x] venus/Vulkan dmabuf scanout exercised in QEMU
- [ ] dmabuf modifier negotiation for amdgpu/i915/nouveau

## 1 — daily driver

- [x] editable session profiles with `inherit → system → bundle` components
- [x] dominux+i3 session, rofi launcher, terminal theme and generated wallpaper
- [x] systemd display-manager mode with saved-previous restore
- [ ] `Xephyr`-grade nested mode for development
- [x] XInput2 master/slave hierarchy (`AddMaster`, `RemoveMaster`, attach/detach)
- [x] `-input eventN|name` device filter, so two sessions can split a seat's devices
- [ ] XTEST input synthesis used by automation
- [ ] clipboard ownership across seats
- [ ] multi-seat: one DRM master, several independent seats
- [ ] input routing per master device (the hierarchy exists; the core pair still receives events)
- [ ] RANDR hotplug through udev
- [ ] compositor-less direct scanout for fullscreen windows
- [ ] tear-free presentation with `VK_KHR_present_wait`
- [ ] Xinerama → RANDR migration for legacy apps

## 2 — beyond

- [x] network transparency (the X11 TCP transport, not a proxy): `-listen tcp`
  and `xhost` access control, see [docs/NETWORK.md](./docs/NETWORK.md)
- [ ] GPU process isolation: protocol parsing in one isolate
- [ ] live migration of a seat between dominux instances
- [x] wayland clients through a native protocol, not XWayland
  (0.3.0: surfaces, shm + dmabuf, popups, subsurfaces, input, clipboard,
  decoration, fractional scale — see [docs/WAYLAND.md](./docs/WAYLAND.md);
  drag-and-drop and primary-selection protocols are still open)

## Non-goals

- A software rasteriser. If there is no Vulkan device, dominux refuses to start.
- GLX driver modules. GLX is DRI3 plus the client's own Mesa.
- Xorg's driver ABI, DDX, or module system.
