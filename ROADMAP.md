# Roadmap

The goal is a daily-driver X11 desktop on DRM/KMS + Vulkan: a window manager,
terminal, browser, video, games and the bundled bar/launcher/tray/notifier.

## Shipped

- X11 wire codec, 102 core requests, 19 extensions; DRM/KMS atomic modeset and
  page flips, Vulkan 2D compositor, hardware cursor, direct scanout, dmabuf
  scanout, TCP transport with `xhost`.
- Real XKB layouts compiled with libxkbcommon (groups, AltGr/Level3, dead keys,
  modifiers, indicators, LEDs) — see [`docs/XKB.md`](./docs/XKB.md).
- Core + XI2 pointer crossings, structural focus updates, grabs and `confineTo`.
- evdev hotplug, real XI2 slave devices (classes, properties, hierarchy events),
  hi-res/fractional scroll valuators, device-filtered selection.
- SHAPE 1.1 consumed by the compositor and hit-testing; XFixes cursor capture,
  save-set and region clips; XFree86-VidModeExtension; DRI3/Present/Sync fences.
- Simultaneous multi-head RandR outputs with hotplug auto-enable/disable,
  per-head scanout and virtual-root compositing — see
  [`docs/RANDR.md`](./docs/RANDR.md).
- VT ownership with `VT_PROCESS`/`KD_GRAPHICS`, DRM master handover and a sysfs
  active-VT watcher fallback — see [`docs/VT.md`](./docs/VT.md).
- Eight-scenario daily-driver harness on real hardware — see
  [`docs/DAILY-DRIVER.md`](./docs/DAILY-DRIVER.md) and
  [`docs/DAILY-RUN.md`](./docs/DAILY-RUN.md).
- Session profiles and systemd display manager; native Wayland clients; bar,
  launcher, notifications, tray and XSETTINGS.

## Open

- **Composite**: real backing storage and redirection for `RedirectWindow` and
  `NameWindowPixmap` (external compositors and window-capture tools).
- **Xv** (`PutImage` / `ShmPutImage`) for legacy video outputs.
- **XI2 touch and gesture events** (TouchBegin/Update/End, pinch/swipe) and
  pointer barriers (`XFixes` barriers + `XIBarrierReleasePointer`).
- **Runtime layout switching** through `XKB GetKbdByName` (`setxkbmap`); the
  startup layout and `SetMap`/`SetCompatMap` uploads already work.
- **RANDR hotplug through udev** for output discovery beyond DRM hotplug events
  (the current path is event-driven with an 80 ms debounce, one 350 ms retry
  and a 5 s fallback), and output property/mode mutation requests.
- **Multi-seat / per-master routing**: the device tree is real, but input still
  targets the core pointer/keyboard pair.
- **Wayland** drag-and-drop and primary-selection protocols.
- **GPU process isolation** (protocol parsing in its own isolate) and live
  migration of a seat between instances.

## Non-goals

- A software rasteriser. If there is no Vulkan device, dominux refuses to start.
- GLX driver modules. GLX is DRI3 plus the client's own Mesa.
- Xorg's driver ABI, DDX, or module system.
