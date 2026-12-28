# Backend contracts

Four layers: syscall shim, struct staging, DRM/KMS, Vulkan. Each is replaceable.
The native side is six shared objects, each with a flat `dx*` ABI and its own
manifest entry (`native/libs.manifest`) and size cap (`native/budget.json`):
`libdominux.so.1` (required base shim; syscall glue and the optional PipeWire
`dxpw_*` client), `libdominux-wl.so.1` (`dxwl_*` Wayland host), and the optional
`libdominux-popup.so.1`, `libdominux-audio.so.1`, `libdominux-bt.so.1` and
`libdominux-icon.so.1` feature libraries. `src/backend/native.js` is the shared
resolver (`open_native`); `src/backend/shim.js` remains the only door to the
base shim.

## 1. `shim.js` — syscalls

`native/dominux_shim.c` is the base shim. Its ABI is
`native/dominux_shim.h` (hidden visibility, `dominux_shim.map` exports only
`dx_*`); the core syscalls are:

| C signature |
| --- |
| `void *dx_alloc(size_t bytes)`, `void dx_free(void *ptr)` |
| `void *dx_mmap(size_t length, int prot, int flags, int fd, long offset)`, `int dx_munmap(void *ptr, size_t length)` |
| `int dx_open(const char *path, int flags, int mode)`, `int dx_close(int fd)`, `long dx_read(int fd, void *buf, size_t count)`, `long dx_write(int fd, const void *buf, size_t count)`, `int dx_open_card(const char *path)` |
| `int dx_ioctl(int fd, unsigned long request, void *arg)`, `int dx_ioctl_val(int fd, unsigned long request, long value)` |
| `int dx_socket_unix(void)`, `int dx_bind_unix(int fd, const char *path, int mode)`, `int dx_socket_dgram_unix(void)`, `int dx_bind_dgram_unix(int fd, const char *path, int mode)`, `long dx_send_dgram_unix(int fd, const char *path, const void *buf, long count)` |
| `int dx_socket_tcp(void)`, `int dx_bind_tcp(int fd, int port)`, `int dx_bind_tcp_host(int fd, const char *host, int port)`, `int dx_set_nodelay(int fd)`, `int dx_peer_addr(int fd, char *out, unsigned long len)`, `int dx_peer_cred(int fd, int *pid, unsigned int *uid, unsigned int *gid)` |
| `int dx_listen(int fd, int backlog)`, `int dx_accept(int fd)`, `int dx_set_nonblock(int fd)`, `int dx_connect_unix(const char *path)`, `int dx_set_timeout(int fd, int milliseconds)`, `long dx_recv(int fd, void *buf, size_t count)`, `long dx_send(int fd, const void *buf, size_t count)`, `long dx_recv_fds(int fd, void *buf, size_t count, int *fds, int max_fds)`, `long dx_send_fds(int fd, const void *buf, size_t count, const int *fds, int fd_count)` |
| `int dx_poll(void *fds, unsigned long nfds, int timeout_ms)` |
| `void *dx_shmat(int shmid)`, `void *dx_shmat_flags(int shmid, int flags)`, `int dx_shmdt(void *ptr)`, `long dx_shm_size(int shmid)`, `int dx_shm_new(long size)`, `int dx_shm_free(int shmid)`, `void *dx_ptr_offset(void *ptr, size_t offset)`, `long dx_fd_size(int fd)`, `int dx_memfd_create(const char *name, long size)`, `int dx_dup(int fd)`, `int dx_dup3(int oldfd, int newfd)` |
| `int dx_shmfence_trigger(void *addr)`, `int dx_shmfence_reset(void *addr)`, `int dx_shmfence_query(void *addr)` |
| `int dx_getpid(void)`, `int dx_getuid(void)`, `int dx_kill(int pid, int sig)`, `int dx_wait_status(int pid, int *code, int *signal)`, `int dx_spawn_activated(const char *argv_blob, int argc, const char *env_blob, int envc, const char *cwd, const int *fds, int fd_count, int *out_pid, int *out_stdout, int *out_stderr)` |
| `int dx_errno(void)`, `const char *dx_strerror(int err)` |
| `int dx_poke_ptr(void *base, size_t offset, void *value)`, `void *dx_peek_ptr(const void *base, size_t offset)` |

`src/backend/shim.js` binds the symbols in its `SYMBOLS` table and exports
`NULL`, `is_null`, `read_bytes`, `write_bytes`, `cstring` and `load_shim`. Bulk
memory crosses the boundary with `read_bytes`/`write_bytes`, which call
`rt:ffi`'s `readMemory`/`writeMemory`. Other `src/backend/` adapters load
feature libraries through `src/backend/native.js`: `wlhost.js` (`libdominux-wl`),
`audio.js` (`libdominux-audio`), `bt.js` (`libdominux-bt`), `popup.js`
(`libdominux-popup`), `icon.js` (`libdominux-icon`), plus `sock.js`,
`dbusd.js`, `lease.js` and `mesh.js` for shared descriptor/socket helpers.

## 2. Struct staging

Layouts are explicit byte offsets; no host `sizeof`. Verified values:

| Struct | Module | Size | Notable offsets |
| --- | --- | --- | --- |
| `pollfd` | `structs.js` | 8 | fd 0, events 4, revents 6 |
| `drm_mode_card_res` | `structs.js` | 64 | pointers 0/8/16/24, counts 32-44, min/max 48-60 |
| `drm_mode_get_connector` | `structs.js` | 80 | countModes 32, counts 32-40, id 48, connection 60, mm 64/68 |
| `drm_mode_modeinfo` | `structs.js` | 68 | clock 0, name 36 |
| `drm_mode_get_encoder` | `structs.js` | 20 | encoderId 0, crtcId 8, possibleCrtcs 12 |
| `drm_mode_crtc` | `structs.js` | 104 | crtcId 12, fbId 16, mode 36 |
| `drm_mode_create_dumb` | `structs.js` | 32 | width 4, bpp 8, handle 16, pitch 20, size 24 |
| `drm_mode_map_dumb` | `structs.js` | 16 | handle 0, offset 8 |
| `drm_mode_fb_cmd2` | `structs.js` | 104 | handles 20, pitches 36, offsets 52, modifiers 72 |
| `drm_mode_get_plane` | `structs_atomic.js` | 32 | planeId 0, crtcId 4, fbId 8, formats 20/24 |
| `drm_mode_get_plane_res` | `structs_atomic.js` | 16 | planeIdPtr 0, countPlanes 8 |
| `drm_mode_get_property` | `structs_atomic.js` | 64 | valuesPtr 0, propId 16, flags 20, name 24 |
| `drm_mode_obj_get_properties` | `structs_atomic.js` | 32 | propsPtr 0, valuesPtr 8, count 16, objId 20, objType 24 |
| `drm_mode_atomic` | `structs_atomic.js` | 56 | flags 0, countObjs 4, pointers 8-40, userData 48 |
| `drm_event` | `structs_atomic.js` | 8 | type 0, length 4 |
| `input_event` | `structs_input.js` | 24 | sec 0, usec 8, type 16, code 18, value 20 |

`drm_mode_modeinfo` also appears embedded at offset 36 of `drm_mode_crtc`.

## 3. DRM/KMS

Ioctl request numbers (`drm_common.js`, all `_IOWR('d', nr, size)`):

| Name | nr | Struct size |
| --- | --- | --- |
| `GETRESOURCES` | 0xA0 | 64 |
| `GETCRTC` | 0xA1 | 104 |
| `SETCRTC` | 0xA2 | 104 |
| `GETENCODER` | 0xA6 | 20 |
| `GETCONNECTOR` | 0xA7 | 80 |
| `GETPROPERTY` | 0xAA | 64 |
| `GETFB` | 0xAD | 28 |
| `PAGE_FLIP` | 0xB0 | 24 |
| `CREATE_DUMB` | 0xB2 | 32 |
| `MAP_DUMB` | 0xB3 | 16 |
| `GET_PLANE_RESOURCES` | 0xB5 | 16 |
| `GET_PLANE` | 0xB6 | 32 |
| `ADDFB2` | 0xB8 | 104 |
| `OBJ_GET_PROPERTIES` | 0xB9 | 32 |
| `ATOMIC` | 0xBC | 56 |
| `CREATEPROPBLOB` | 0xBD | 16 |
| `DESTROYPROPBLOB` | 0xBE | 4 |
| `PRIME_FD_TO_HANDLE` | 0x2E | 12 |
| `WAIT_VBLANK` | 0x3A | 24 |

Property names are looked up by `GETPROPERTY`; no numeric property IDs are
assumed (`drm_atomic.js`). Atomic commits set `ACTIVE`, `MODE_ID`, connector
`CRTC_ID`, and the primary plane's `FB_ID`/`CRTC_ID`/`SRC_*`/`CRTC_*`. Page-flip
completion comes from `read(2)` on the DRM fd, parsed as `drm_event` records.

Backend entry points:

| Module | Exports |
| --- | --- |
| `drm_common.js` | `IOCTL`, `PROT_READ`, `PROT_WRITE`, `MAP_SHARED`, `DRM_MODE_CONNECTED`, `DRM_MODE_TYPE_PREFERRED`, `DRM_MODE_OBJECT_CRTC/CONNECTOR/PLANE`, `DRM_PLANE_TYPE_PRIMARY`, `DRM_FORMAT_MOD_LINEAR`, `DRM_MODE_ATOMIC_FLAGS`, `DRM_EVENT_VBLANK/FLIP_COMPLETE`, `DRM_FORMAT_XRGB8888/ARGB8888`, `connector_name`, `error_for`, `u32_array`, `u64_array` |
| `drm.js` | `pick_mode`, `get_resources`, `open_drm`, `create_dumb`, `add_fb2`, `prime_fd_to_handle`, `create_mode_blob`; re-exports the constants and the atomic functions |
| `drm_atomic.js` | `object_properties`, `find_primary_plane`, `atomic_commit`, `wait_page_flip` |
| `structs_base.js` | `addr`, `emit`, `build`, `view_of`, `text_at`, `put_name` |
| `structs.js` | layout objects plus `write_*`/`read_*`/`modeinfo_at`/`modeinfo_bytes`; re-exports `structs_atomic.js` and `structs_input.js` |
| `structs_atomic.js` | plane/property/atomic/event/PRIME/blob layouts plus their writers and readers |
| `structs_input.js` | `INPUT_EVENT`, `INPUT_ABSINFO`, `input_event_at`, `read_input_event`, `read_absinfo` |

## 4. Vulkan

`vulkan.js` loads `libvulkan.so.1`, resolves `vkGetInstanceProcAddr`, then every
entry point by name. The instance requests the available subset of
`VK_KHR_get_physical_device_properties2` and
`VK_KHR_external_memory_capabilities`. Device creation requests the available
subset of `VK_KHR_external_memory`, `VK_KHR_external_memory_fd`,
`VK_EXT_external_memory_dma_buf`, `VK_KHR_image_format_list`,
`VK_KHR_bind_memory2`, `VK_KHR_maintenance1`,
`VK_KHR_get_memory_requirements2`, `VK_KHR_sampler_ycbcr_conversion` and
`VK_EXT_image_drm_format_modifier`.

Device selection follows the driven DRM card. `create_vulkan` reads the card's
vendor/device and PCI slot from sysfs (`device/vendor`, `device/device`,
`device/uevent` `PCI_SLOT_NAME`; a supplied `deviceUUID` is also honoured), then
`select_device` picks a device with a GRAPHICS|COMPUTE queue that advertises
`VK_EXT_external_memory_dma_buf` and `VK_KHR_external_memory_fd` and matches
the card's vendor/device, PCI bus/device/function (when reported) and
normalised deviceUUID. It logs
`dominux: Vulkan device <deviceName> (<vendor>:<device>) card <path>`; no
matching device or an unidentifiable card is an error.

Entry points:

| Module | Exports |
| --- | --- |
| `vkbase.js` | `ST` (`sType` values), `addr`, `put`, `write`, `read`, `text_at` |
| `vkstructs.js` | Vulkan struct layouts and `write_*`/`read_*` helpers; re-exports `vkcmds.js` |
| `vkcmds.js` | barrier, blit, command-pool/buffer, submit, fence, clear-color structs and writers |
| `vkimage.js` | constants; `owned_image`, `import_dmabuf`, `export_dmabuf`, `create_scanout_image` |
| `vkrender.js` | `fill_rects`, `composite`, `present` |
| `vulkan.js` | `load_vulkan`, `create_vulkan`; re-exports the image and render functions |
| `shim.js` | `NULL`, `is_null`, `read_bytes`, `write_bytes`, `cstring`, `load_shim` |
| `display.js` | `open_display` |
| `vt.js` · `console.js` | VT ownership, DRM master handover and VT ioctl plumbing |
| `evdev.js` | `open_input` |
| `cursor.js` | `CURSOR_WIDTH`, `CURSOR_HEIGHT`, `cursor_names`, `set_cursor`, `hide_cursor`, `show_cursor` |
| `framebuffer.js` | `note_damage`, `dirty_for`, `clear_dirty`, `take_dirty`, `queue_present`, `take_present`, `complete_present` |

Current compositor scope:

- `vkrender.js` and the `vk/` pipeline record solid fills and textured blits
  into one command buffer per tick. A fill is a 1x1 `VkImage` cleared to the
  colour, then blitted.
- Text uses an 8x8 core-font glyph atlas (`server/render_ops.js`,
  `backend/font8x8.js`) painted as mask draws; RENDER glyph sets share the
  A8 atlas in `backend/glyphs.js`.
- `import_dmabuf` takes an optional usage/tiling/stride check. Plain imports
  default to `IMPORT_USAGE` (`TRANSFER_SRC | TRANSFER_DST | SAMPLED`) and linear
  tiling; scanout imports request `SCANOUT_USAGE`
  (`TRANSFER_SRC | TRANSFER_DST | COLOR_ATTACHMENT`) with an explicit LINEAR
  `VK_EXT_image_drm_format_modifier` layout whose rowPitch is the source
  stride, and optionally verify the imported rowPitch with
  `vkGetImageSubresourceLayout`. Driver-specific modifiers are not negotiated.
- `create_scanout_image` allocates a linear scanout image with `SCANOUT_USAGE`,
  exports it as a dmabuf, and the head scanout path turns that into a GEM
  handle and an FB2. It is also the fallback when a dumb-buffer import fails or
  its pitch does not match. The renderer rejects any target without
  `COLOR_ATTACHMENT` or with a non-B8G8R8A8_UNORM format (`vk/frame.js`).

## Multi-head scanout (M1)

`display.js` builds one `head` record per usable connected output on the
primary card (`backend.heads`). Each head owns a CRTC, primary plane, mode blob
and per-head scanout targets (three dmabuf export buffers, or a CPU dumb-buffer
pair). Attach does not commit the CRTC (`modeSet = false`, `firstFrame = true`):
the first composed frame issues `SETCRTC` with the composed framebuffer through
`head-present.js`, including for hotplug- and RandR-added heads. Legacy scalar
fields on `backend` (`kms`, `drmFd`, `exportImages`, `scanoutImage`, flip
counters, ...) are getter/setter aliases of the primary head, kept so
single-output presentation and older fakes keep working.

- **Single head**: composition still lands directly in the free export buffer
  (prime path) or in the dedicated scanout image (CPU path), and direct
  scanout remains available.
- **Multiple heads**: `head-layout.js` keeps one virtual-root Vulkan image sized
  to the layout bounds; `head-present.js` composes root damage once into it and
  blits each damaged head's crop into a free per-head export buffer. Each head
  tracks its own missed-buffer damage, residual damage and pending flip. One
  composed frame binds presents to a token covering the heads that carry it;
  the presents complete only after all of those heads flip. Present source
  retention and idle fences wait on `heads_flipping` across all heads. The
  MSC/UST clock stays canonical and is anchored to the primary/first active
  head. The splash frame and splash-damage box use the primary head bounds,
  while the wallpaper cache spans the virtual root and a single-head shrink
  frees the old root image.
- `drm-drain.js` reads events from every opened card fd with
  `read_drm_events` and routes `DRM_EVENT_FLIP_COMPLETE` by
  `(cardIndex, crtcId)`. `DRM_EVENT_HOTPLUG` events are collected and schedule a
  per-card debounced rescan with one settle retry (`hotplug.js`); the poll
  timeout carries that deadline (`kms-timeout.js`).
- Direct scanout is refused while more than one head is active; multi-head
  uses the composed per-head path. Hardware cursors are replaced by software
  cursor composition into the virtual root in multi-head mode (single-head keeps
  the hardware cursor plane). Input device bounds follow the virtual root size.
- `modeset.js` implements `hooks.ext.randr.configure/rescan/outputs` over an
  injectable KMS ops record: per-head enable/move/mode-change/disable with
  rollback, layout/screen/millimetre/pointer/view updates, full-root damage on
  layout or mode changes, and hotplug-safe rescan that preserves active heads.
  `modeset-auto.js` auto-enables newly usable connectors on the driven card and
  disables/removes lost heads with full resource cleanup; `head-mode.js`
  switches between the single-head presenter/cursor/direct path and the
  multi-head virtual root as the active head count crosses one;
  `randr-serial.js` serializes configure against rescan.

## Presentation

`PRESENT` and `GLX_SwapBuffers` both enter the same queue in
`server/present.js`; `backend/framebuffer.js` holds the per-drawable dirty sets
and the present queue.

```
queue_present(state, window, pixmap, options)
  → render at the next vblank
  → emit PresentCompleteNotify (kind: pixmap, mode: copy/flip)
  → emit PresentIdleNotify when the old pixmap is reusable
```

The page-flip event is the clock.

## Input

`evdev.js` opens `/dev/input/event*` and translates `input_event` records using
the 24-byte layout above. `EV_KEY` codes map to X keycodes through
`server/keymap.js`; EV_REL becomes motion; EV_ABS is scaled through the device
ranges read with `EVIOCGABS`.

## Failure policy

If `/dev/dri/card0` cannot be opened, an output has no mode, or Vulkan has no
physical device, dominux exits with a diagnostic. Headless mode (`-headless`)
is an explicit configuration, not a fallback renderer.

## Boot splash text

The splash starts with the server, so on a real systemd machine its text is a
**replay** of the current boot's journal followed live — not a view from the
first kernel message. `backend/journal.js` runs `journalctl -b -o cat -n 250`
and then follows `journalctl -b -o cat -f`, synthesising a line only for unit
transitions systemd actually reported; `backend/console.js` falls back to
`/dev/vcs1` (the active VT, then `/dev/console`) on hosts without journald.
Those console lines are what the QEMU rig shows. The kernel path now backfills
with `busybox dmesg` (falling back to `dmesg`) before following `/dev/kmsg`, so
the rig gets the real ring instead of a single record. A true first-frame boot
splash needs dominux in the initramfs; until then the earliest journal line is
already behind the server's start. The look can be checked without booting:
`scripts/preview-splash.js` renders 1920×1080 2× and 956×1011 1× frames through
the production painter and writes `dist/splash-preview*.ppm` plus PNGs when
ImageMagick is available. The initramfs stages the bundled regular font so the
rig uses the TTF at 1× rather than the bitmap fallback.
