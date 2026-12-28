# Architecture

The wire protocol and generic X server state live in the jsrex runtime
(`js/rt/x11/server/{protocol,core,ext,grabs}`). dominux supplies the policy,
rendering, input, display and feature adapters around that engine.

```
clients ── unix socket ──► connection.js ──► dispatch.js ──► core/* or ext/*
        (jsrex rt:x11/server)                              │
                                                    state.js (resources,
                                                    windows, input, damage)
                                                             │ hooks
                                       src/server/state.js ──► backend/display.js
                                                             │ drm_atomic.js
                                                             │ vkimage.js / vkrender.js
```

## Tick

One loop iteration (`server/loop.js`):

1. `dx_poll` waits on the listening socket, every client, **every opened DRM
   card fd** and every evdev fd.
2. Readable clients are drained. A read may contain many requests; each is
   dispatched in order and its replies are appended to the client's output
   buffer.
3. `display.drain` reads DRM events from every card, routes flip completions by
   `(cardIndex, crtcId)` to the matching scanout head, flushes pending renders
   and consumes evdev input; XI2 events are queued, never written straight to a
   socket. Hotplug events are collected per card and schedule a debounced RandR
   rescan (plus one settle retry and the 5 s fallback), and the poll timeout
   carries the next rescan deadline.
4. `display.present` takes screen damage once per tick. In single-head mode it
   composes directly into the free export buffer; in multi-head mode it
   composes once into the virtual-root image, blits each head's crop into that
   head's free export buffer, and submits one Vulkan command buffer per frame
   before flipping each affected CRTC on its own.
5. `state.damageFlush` emits DAMAGE notifications.
6. Each client's output buffer is written once. A short write keeps the
   remainder for the next tick.

There is no per-event wakeup of the JS isolate. This matches jsrex's one-drain,
one-flush contract.

## Ownership

- **A client owns every resource it creates.** `resource-id-base` and
  `resource-id-mask` in the setup reply carve the ID space. `resources.js`
  stores `id → record` and forbids cross-client access by construction.
- **Windows form a tree rooted at the screen root.** Children are an ordered
  array; restacking is an array permutation.
- **Pixmaps are the only pixel containers.** RENDER pictures and DRI3 buffers
  resolve to a pixmap record.
- **Input devices are server-owned.** The virtual core pointer/keyboard always
  exist; evdev devices are slaves. XI2 device IDs and master pairs are stable
  for a session (`src/server/input/*`, `rt:x11/server/input/masters.js`).

## Why no EGL/GBM

`dominux` is Vulkan-only. A client that wants GL uses its own Mesa driver and
hands us a dmabuf through DRI3; the server never loads a GL driver.

```
client dmabuf ──► VkImage (DMA_BUF import) ──► blit ──► scanout VkImage
                                                              │
                                          dmabuf ──► drmModeAddFB2 ──► plane
```

## Files and responsibilities

### `js/rt/x11/server/` (jsrex engine)

| Path | Owns |
| --- | --- |
| `protocol/` | opcodes, extension constants, setup/reply/event codecs, reader/writer, atoms, Xauthority, schema |
| `connection.js` · `dispatch.js` · `ctx.js` | framing, routing, per-request context |
| `state.js` · `resources.js` · `windows.js` | generic state record, ID space, ownership, window tree |
| `properties.js` · `selections.js` · `damage.js` · `regions.js` · `pictures.js` | properties, selections, damage, rectangle algebra, RENDER pictures |
| `core/*` | one file per core request family; `core/index.js` merges `*_HANDLERS` |
| `ext/*` | one file per extension; `ext/index.js` exports `MODULES` |
| `grabs*` · `input/masters.js` · `keymap.js` | grabs, MPX masters, generic keymap |

### `src/server/` (dominux policy and adapters)

| File | Owns |
| --- | --- |
| `state.js` · `hooks.js` | creates the engine state and supplies dominux hooks for draw, input, cursor, present, RandR, XKB |
| `loop.js` · `listen.js` · `discovery.js` | poll/drain/flush loop, listeners, session discovery |
| `input.js` · `input/*` | dominux input model, per-master pointer/keyboard/cursor, barriers |
| `devices.js` · `render_ops.js` · `drawables.js` | device sources, compositor op bridge, drawable/pixel ownership |
| `present.js` · `present-fence.js` · `present-source.js` | Present queue, fences, source retention |
| `damage-frame.js` · `scale.js` · `xsettings.js` | damage framing, live UI scale, XSETTINGS manager |
| `boot.js` · `bootfeed.js` · `splash.js` | boot state, journal/kernel feed, splash and askpass |
| `migrate/*` · `compositor-selection.js` | live session snapshot/restore and compositing selection |

### `src/ext/index.js`

Re-exports the engine `MODULES` and gates advertised extensions (GLX and DRI3
are hidden only when nested inside another X server).

### `src/backend/`

| File | Owns |
| --- | --- |
| `native.js` · `shim.js` | shared native library resolver; base shim bindings (`libdominux.so.1`) |
| `wlhost.js` · `audio.js` · `bt.js` · `popup.js` · `icon.js` | feature-library adapters (`libdominux-{wl,audio,bt,popup,icon}`) |
| `sock.js` · `dbusd.js` · `lease.js` · `mesh.js` | shared descriptor/socket helpers, system-bus and lease/mesh transport |
| `drm_common.js` · `structs_base.js` · `structs*.js` | ioctl encoding, DRM constants, byte layouts |
| `drm.js` · `drm_atomic.js` | resources, modes, dumb buffers, atomic commit, page flip |
| `vkbase.js` · `vkstructs.js` · `vkcmds.js` · `vkimage.js` · `vkrender.js` · `vulkan.js` | Vulkan staging, dmabuf import/export, fill/blit, instance/device |
| `evdev.js` · `evdev_*.js` · `cursor.js` · `framebuffer.js` | input, touchpad/gesture parsing, cursor bitmaps, dirty regions, present queue |
| `display.js` · `vt.js` · `console.js` · `journal.js` | the KMS + Vulkan + evdev contract `main.js` drives, VT handover, boot logs |
| `head-*.js` · `kms-*.js` · `drm-drain.js` · `render-wait.js` | per-head modeset/present/flip, poll deadlines, VT reacquire, event drain/routing |
| `modeset*.js` · `hotplug.js` · `randr-serial.js` | RandR configure/rescan, hotplug auto-enable/remove and serialization |
| `nested.js` · `xkb.js` · `xkb-ffi.js` · `displayfd.js` · `askpass.js` | nested host X, XKB (libxkbcommon), display-fd, askpass |
| `compositor.js` · `direct.js` · `cursor-art.js` · `pixmap.js` · `scanout*.js` | CPU composite/present paths, direct scanout, scanout targets |

### Feature subsystems

| Path | Owns |
| --- | --- |
| `src/audio/` | built-in sound server engine facade, Pulse/PipeWire wire codec, service state/control, BT A2DP policy |
| `src/bt/` | kernel-API Bluetooth stack (mgmt, adapter/devices, pairing, GATT, HID/HOGP, A2DP, HFP, OBEX, PAN) and `org.bluez` D-Bus |
| `src/dbus/` · `src/dbusd/` | D-Bus client (codec, message, bus, fd passing) and built-in broker (`org.freedesktop.DBus` driver) |
| `src/icon/` | PNG/XPM and native JPEG/GIF/BMP/SVG decoding, XDG theme resolution, scale/composite/cache |
| `src/mesh/` | direct-TCP window proxy agent: config/bind policy, sessions, capture, presentation, input/clipboard bridges, mDNS |
| `src/seat/` | seat config/plan/state, sysfs+netlink+udev-parser discovery, logind fds, DRM lease protocol, parked sessions |
| `src/service/` | catalog definition/resolver, supervisor, sockets/readiness, cgroup/privileges, systemd delegation, control/health |
| `src/subsystems/` | built-in worker entries: `dbus`, `audio`, `bluetooth`, `notify`, `sni`, `mesh` |
| `src/tray/` | providers, registry, menu kit, popup host/service client, SNI watcher/item/menu, XEmbed dock |
| `src/wayland/` | waylandX JS host: surfaces/windows, seat/input, data/dnd, presentation, capture, layer, outputs |
| `src/x11p/` | minimal X11 client presenter (DRI3/Present/PutImage) for bar/popup/mesh |
| `src/notify/` | notification model, icons, toasts/centre, provider |
| `src/bar/` · `src/launcher/` · `src/greeter/` | status strip, desktop launcher, graphical greeter |
