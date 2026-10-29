# Architecture

```
clients ── unix socket ──► connection.js ──► dispatch.js ──► core/* or ext/*
                                                             │
                                                    state.js (resources,
                                                    windows, input, damage)
                                                             │
                                       backend/display.js ──► drm_atomic.js
                                                             │ vkimage.js
                                                             │ vkrender.js
```

## Tick

One loop iteration (`server/loop.js`):

1. `dx_poll` waits on the listening socket, every client, the DRM fd and every
   evdev fd.
2. Readable clients are drained. A read may contain many requests; each is
   dispatched in order and its replies are appended to the client's output
   buffer.
3. `display.drain` consumes DRM page-flip events and evdev input; XI2 events are
   queued, never written straight to a socket.
4. `display.present` fills damaged rectangles and submits one Vulkan command
   buffer.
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
  exist; evdev devices are slaves. XI2 device IDs are stable for a session.

## Why no EGL/GBM

`dominux` is Vulkan-only. A client that wants GL uses its own Mesa driver and
hands us a dmabuf through DRI3; the server never loads a GL driver.

```
client dmabuf ──► VkImage (DMA_BUF import) ──► blit ──► scanout VkImage
                                                              │
                                          dmabuf ──► drmModeAddFB2 ──► plane
```

## Files and responsibilities

### `src/protocol/`

| File | Owns |
| --- | --- |
| `reader.js` · `writer.js` | byte cursors, endianness, padding, header helpers |
| `setup.js` · `events.js` · `replies.js` · `errors.js` | handshake and 32-byte packets |
| `opcodes.js` | core opcodes, event/error codes, masks and enums |
| `atoms.js` · `xauth.js` · `schema.js` | atom table, Xauthority, request fixtures |
| `extensions.js` · `<extension>.js` | registry and per-extension constants |

### `src/server/`

| File | Owns |
| --- | --- |
| `connection.js` · `dispatch.js` · `ctx.js` | framing, routing, per-request context |
| `loop.js` · `state.js` | poll/drain/flush loop and the mutable server record |
| `resources.js` · `windows.js` | ID space, ownership, window tree |
| `properties.js` · `selections.js` · `present.js` | properties, selections, present queue |
| `input.js` · `keymap.js` · `events.js` | input model, keymap, mask delivery |
| `damage.js` · `regions.js` · `pictures.js` | damage records, rectangle algebra, RENDER pictures |
| `extensions.js` | binds module handlers to majors 128+ |

### `src/server/core/`

| File | Covers |
| --- | --- |
| `index.js` | merges every `*_HANDLERS` map into `CORE_HANDLERS` |
| `windows.js` · `atoms.js` · `selection.js` | tree, attributes, atoms, properties, selections |
| `draw.js` · `draw_paths.js` · `draw_text.js` · `gc.js` | pixmaps, GCs, images, paths, text |
| `input.js` · `keyboard.js` · `fonts.js` | pointer/focus, keymap/control, font metrics |
| `colormap.js` · `cursor.js` · `misc.js` | colormaps, cursors, extensions, screen saver |
| `helpers.js` | CW parsing and delivery helpers (not a handler map) |

### `src/ext/`

One file per extension. `index.js` is the ordered `MODULES` list that
`server/extensions.js` binds to the registry.

### `src/backend/`

| File | Owns |
| --- | --- |
| `shim.js` | the only `rt:ffi` consumer; loads `libdominux.so.1` |
| `drm_common.js` · `structs_base.js` | ioctl encoding, DRM constants, byte helpers |
| `structs.js` · `structs_atomic.js` · `structs_input.js` | DRM and input struct layouts |
| `drm.js` · `drm_atomic.js` | resources, modes, dumb buffers, atomic commit, page flip |
| `vkbase.js` · `vkstructs.js` · `vkcmds.js` | Vulkan staging helpers and struct layouts |
| `vkimage.js` · `vkrender.js` · `vulkan.js` | dmabuf import/export, fill/blit, instance/device |
| `evdev.js` · `cursor.js` · `framebuffer.js` | input, cursor bitmaps, dirty regions, present queue |
| `display.js` | the KMS + Vulkan + evdev contract `main.js` drives |
