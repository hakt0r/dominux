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
- Built-in service model: catalog, resolver, supervisor, socket activation,
  systemd unit rendering, control/health and doctor rows (`dominux subsystem`),
  with built-in catalog workers for `dbus` (session and opt-in system bus),
  `audio`, `bluetooth`, `notify`, `sni` and `mesh`, plus the `dbus-system`
  opt-in system bus.
- Built-in sound server (`audio` worker + `libdominux-audio.so.1`): PulseAudio
  native and PipeWire native subsets, ALSA PCM via `dlopen`, mixing/resampling,
  cards/profiles/ports, hotplug, null modules, control socket/CLI and A2DP
  nodes — see [`docs/AUDIO.md`](./docs/AUDIO.md).
- Bluetooth stack (`bluetooth` worker + `libdominux-bt.so.1`): kernel mgmt/HCI
  control, adapters, discovery, pairing/agents, classic HID and BLE HOGP/GATT,
  A2DP/AVRCP/SBC, optional HFP/OBEX/PAN, and BlueZ-compatible `org.bluez` D-Bus
  — checklists in [`docs/BLUETOOTH.md`](./docs/BLUETOOTH.md).
- Tray split into isolated `notify` and `sni` services with framed control
  sockets, full SNI/dbusmenu, icon decoding/theme pipeline
  (`libdominux-icon.so.1`), offscreen popup host (`libdominux-popup.so.1`),
  multi-output panels and full XEmbed dock — see [`docs/TRAY.md`](./docs/TRAY.md).
- Wayland host (`waylandX`): `xdg-shell`, outputs, dmabuf, subsurfaces/popups,
  data device + primary selection + DnD, touch/gestures/constraints/text-input,
  activation/icons/idle, capture/screencopy (gated), layer-shell (gated) with
  vendored static `libwayland-server` 1.26 + `libffi` 3.4.6 — see
  [`docs/WAYLAND.md`](./docs/WAYLAND.md).
- Multiseat/multiuser/mesh: XInput2 master pairs, seat config/plan/state,
  per-seat DM workers with separate cookies/displays/VTs, sysfs+netlink+udev
  discovery (no libudev), logind device fds, shared-GPU DRM leases through the
  DM coordinator, parked fast-switch servers, and the rootless mesh proxy agent
  (loopback-default bind policy, HMAC tokens, own mDNS, no Avahi).

## Open

- **Composite**: real backing storage and redirection for `RedirectWindow` and
  `NameWindowPixmap` (external compositors and window-capture tools).
- **Xv** (`PutImage` / `ShmPutImage`) for legacy video outputs.
- **XI2 touch event delivery** (TouchBegin/Update/End, ownership/raw) — pointer
  barriers (`XFixes` barriers + `XIBarrierReleasePointer`) are implemented.
- **Runtime layout switching** through `XKB GetKbdByName` (`setxkbmap`); the
  startup layout and `SetMap`/`SetCompatMap` uploads already work.
- **RANDR hotplug discovery beyond DRM events** (udev/sysfs) and output
  property/mode mutation requests.
- **GPU/process isolation** (protocol parsing in its own isolate) and the
  end-to-end migration endpoint/socket handoff (snapshot, wire, plan and restore
  modules exist; see [`docs/MIGRATION.md`](./docs/MIGRATION.md)).

## Non-goals

- A software rasteriser. If there is no Vulkan device, dominux refuses to start.
- GLX driver modules. GLX is DRI3 plus the client's own Mesa.
- Xorg's driver ABI, DDX, or module system.
