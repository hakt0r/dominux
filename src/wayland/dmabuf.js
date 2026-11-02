// dmabuf — a Wayland dma-buf plane reaches the compositor through the same
// pixmap import DRI3 uses, so no pixels are copied on the hot path.

import { load_shim } from '../backend/shim.js'
import { drawable_destroy, image_for_pixmap } from '../server/drawables.js'
import { import_pixmap } from 'rt:x11/server/pictures.js'
import { next_id } from 'rt:x11/server/resources.js'

const PLANE_BYTES = 20
const ARGB8888 = 0x34325241
const ABGR8888 = 0x34324241
const ALPHA_FORMATS = new Set([ARGB8888, ABGR8888])
const the_null = () => null
const the_error = (error) => error
const noop = () => {}

const decode_plane = (bytes) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const width = view.getInt32(0, true)
  const height = view.getInt32(4, true)
  const stride = view.getInt32(8, true)
  const format = view.getUint32(12, true)
  const fd = view.getInt32(16, true)
  return width > 0 && height > 0 && stride > 0 && fd >= 0 ? { width, height, stride, format, fd } : null
}

// The host answers a dup of the plane fd; the caller owns that descriptor.
export const buffer_plane = async (commands, buffer) => {
  if (typeof commands.buffer_fd !== 'function') return null
  const shim = await load_shim().catch(the_null)
  if (shim === null) return null
  const block = await shim.alloc(PLANE_BYTES).catch(the_null)
  if (block === null) return null
  await shim.write_bytes(block, new Uint8Array(PLANE_BYTES)).catch(noop)
  const result = await Promise.resolve(commands.buffer_fd(buffer, block)).catch(the_error)
  const bytes = result === 0 ? await shim.read_bytes(block, PLANE_BYTES).catch(the_null) : null
  await shim.free(block).catch(noop)
  return bytes === null ? null : decode_plane(bytes)
}

// The host hands over a dup of the plane fd, so this side closes it once the
// imported image and its pixmap are gone.
const close_fd = (fd) => {
  if (!(fd >= 0)) return
  load_shim().then((shim) => shim.close(fd)).catch(the_error)
}

const forget_record = (state, pixmap) => {
  drawable_destroy(state, pixmap)
  state.resources.delete(pixmap.id)
  close_fd(pixmap.fd)
  pixmap.fd = -1
}

export const drop_plane = (state, entry) => {
  if (entry.plane === null) return null
  forget_record(state, entry.plane.pixmap)
  entry.plane = null
  return null
}

const import_plane = async (state, entry, buffer, plane) => {
  if (state.backend?.vulkan === null || state.backend?.vulkan === undefined) {
    close_fd(plane.fd)
    return null
  }
  const pixmap = import_pixmap(state, entry.client, next_id(entry.client), {
    width: plane.width,
    height: plane.height,
    depth: ALPHA_FORMATS.has(plane.format) ? 32 : 24,
    bpp: 32,
    stride: plane.stride,
    strides: [plane.stride],
    offsets: [0],
    fd: plane.fd,
  })
  const image = await image_for_pixmap(state, pixmap).catch(the_error)
  if (image === null || image === undefined || image instanceof Error || image.imported !== true) {
    forget_record(state, pixmap)
    return null
  }
  drop_plane(state, entry)
  entry.plane = { buffer, pixmap, image }
  return image
}

// Returns the imported image (reusing the one bound to this buffer), or null
// when the host refused the fd or the backend has no Vulkan device.
export const plane_image = async (state, entry, commands, buffer) => {
  if (entry.plane !== null && entry.plane.buffer === buffer) return entry.plane.image
  const plane = await buffer_plane(commands, buffer)
  if (plane === null) return null
  return import_plane(state, entry, buffer, plane)
}
