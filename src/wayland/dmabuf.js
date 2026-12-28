// dmabuf — a Wayland dma-buf plane reaches the compositor through the same
// pixmap import DRI3 uses, so no pixels are copied on the hot path. The cache
// is keyed by wl_buffer id, not surface, so double-buffering and several
// surfaces sharing a buffer reuse one import.

import { load_shim } from '../backend/shim.js'
import { drawable_destroy, image_for_pixmap } from '../server/drawables.js'
import { import_pixmap } from 'rt:x11/server/pictures.js'
import { next_id } from 'rt:x11/server/resources.js'

const PLANE_BYTES = 20
const PLANE_INFO_BYTES = 28
const FORMAT_TABLE_BYTES = 16
const ARGB8888 = 0x34325241
const XRGB8888 = 0x34325258
const ABGR8888 = 0x34324241
const XBGR8888 = 0x34324258
const XRGB2101010 = 0x30335258
const ABGR2101010 = 0x30334241
const XBGR2101010 = 0x30334258
const NV12 = 0x3231564e
const P010 = 0x30313050
export const MODIFIER_LINEAR = 0n
export const MODIFIER_INVALID = 0x00ffffffffffffffn

const FORMAT_TABLE = Object.freeze([
  Object.freeze({ format: ARGB8888, name: 'ARGB8888', planes: 1 }),
  Object.freeze({ format: XRGB8888, name: 'XRGB8888', planes: 1 }),
  Object.freeze({ format: ABGR8888, name: 'ABGR8888', planes: 1 }),
  Object.freeze({ format: XBGR8888, name: 'XBGR8888', planes: 1 }),
  Object.freeze({ format: XRGB2101010, name: 'XRGB2101010', planes: 1 }),
  Object.freeze({ format: ABGR2101010, name: 'ABGR2101010', planes: 1 }),
  Object.freeze({ format: XBGR2101010, name: 'XBGR2101010', planes: 1 }),
  Object.freeze({ format: NV12, name: 'NV12', planes: 2 }),
  Object.freeze({ format: P010, name: 'P010', planes: 2 }),
])
const FORMATS = new Map(FORMAT_TABLE.map((entry) => [entry.format, entry]))
export const DMABUF_FORMATS = Object.freeze({
  ARGB8888, XRGB8888, ABGR8888, XBGR8888, XRGB2101010, ABGR2101010, XBGR2101010, NV12, P010,
})
export const dmabuf_formats = () => FORMAT_TABLE.map((entry) => ({ ...entry }))
export const dmabuf_format_supported = (format) => FORMATS.has(format)
export const dmabuf_format_planes = (format) => FORMATS.get(format)?.planes ?? 0
export const dmabuf_format_name = (format) => FORMATS.get(format)?.name ?? ''

const to_big = (value) => {
  if (typeof value === 'bigint') return value
  if (typeof value === 'string') return BigInt(value)
  return BigInt(Math.trunc(Number(value) || 0))
}

export const modifier_supported = (modifier, advertised = []) => {
  const value = to_big(modifier)
  if (value === MODIFIER_INVALID || value === MODIFIER_LINEAR) return true
  for (const entry of advertised ?? []) if (to_big(entry) === value) return true
  return false
}

export const safe_modifier = (modifier, advertised = []) => {
  if (modifier === null || modifier === undefined) return MODIFIER_INVALID
  const value = to_big(modifier)
  return modifier_supported(value, advertised) ? value : null
}

const advertised_modifiers = (state) => {
  const listed = state?.waylandDmabufModifiers
  if (Array.isArray(listed) && listed.length > 0) return listed
  const plane = state?.backend?.planeModifiers
  if (Array.isArray(plane) && plane.length > 0) return plane
  return [MODIFIER_LINEAR, MODIFIER_INVALID]
}

export const parse_format_table = (bytes) => {
  if (bytes === null || bytes === undefined || bytes.length < FORMAT_TABLE_BYTES) return []
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const entries = []
  for (let offset = 0; offset + FORMAT_TABLE_BYTES <= bytes.length; offset += FORMAT_TABLE_BYTES) {
    const format = view.getUint32(offset, true)
    const lo = BigInt(view.getUint32(offset + 8, true))
    const hi = BigInt(view.getUint32(offset + 12, true))
    entries.push({ format, modifier: (hi << 32n) | lo })
  }
  return entries
}

export const encode_format_table = (entries) => {
  const list = Array.isArray(entries) ? entries : []
  const bytes = new Uint8Array(list.length * FORMAT_TABLE_BYTES)
  const view = new DataView(bytes.buffer)
  list.forEach((entry, index) => {
    const offset = index * FORMAT_TABLE_BYTES
    const modifier = to_big(entry.modifier ?? 0)
    view.setUint32(offset, entry.format >>> 0, true)
    view.setUint32(offset + 8, Number(modifier & 0xffffffffn), true)
    view.setUint32(offset + 12, Number((modifier >> 32n) & 0xffffffffn), true)
  })
  return bytes
}

export const vulkan_modifiers = (state) => {
  const listed = state?.waylandDmabufModifiers ?? state?.backend?.planeModifiers ?? []
  const values = [MODIFIER_LINEAR, MODIFIER_INVALID]
  for (const entry of Array.isArray(listed) ? listed : []) {
    const value = to_big(entry)
    if (!values.includes(value)) values.push(value)
  }
  return values
}

const the_null = () => null
const the_error = (error) => error
const noop = () => {}

const decode_plane = (bytes) => {
  if (bytes === null || bytes.length < PLANE_BYTES) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const width = view.getInt32(0, true)
  const height = view.getInt32(4, true)
  const stride = view.getInt32(8, true)
  const format = view.getUint32(12, true)
  const fd = view.getInt32(16, true)
  const modifierLo = bytes.length >= PLANE_INFO_BYTES ? view.getUint32(24, true) : 0
  const modifierHi = bytes.length >= PLANE_INFO_BYTES ? view.getUint32(20, true) : 0
  const offset = 0
  const modifier = (BigInt(modifierHi) << 32n) | BigInt(modifierLo)
  return width > 0 && height > 0 && stride > 0 && fd >= 0
    ? { width, height, stride, format, fd, offset, modifier }
    : null
}

const close_fd = (fd) => {
  if (!(fd >= 0)) return
  load_shim().then((shim) => shim.close(fd)).catch(the_error)
}

const alloc_bytes = async (shim, size) => {
  const block = await shim.alloc(size).catch(the_null)
  if (block === null) return null
  await shim.write_bytes(block, new Uint8Array(size)).catch(noop)
  return block
}

// The host answers a dup of the plane fd; the caller owns that descriptor.
export const buffer_plane = async (commands, buffer, plane = 0) => {
  const shim = await load_shim().catch(the_null)
  if (shim === null) return null
  if (typeof commands?.buffer_plane_info === 'function') {
    const block = await alloc_bytes(shim, PLANE_INFO_BYTES)
    if (block === null) return null
    const result = await Promise.resolve(commands.buffer_plane_info(buffer, plane, block, PLANE_INFO_BYTES)).catch(the_error)
    const bytes = result === 0 ? await shim.read_bytes(block, PLANE_INFO_BYTES).catch(the_null) : null
    await shim.free(block).catch(noop)
    const decoded = bytes === null ? null : decode_plane(bytes)
    if (decoded === null && bytes !== null) {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      const fd = view.getInt32(16, true)
      if (fd >= 0) close_fd(fd)
    }
    return decoded
  }
  if (typeof commands?.buffer_fd !== 'function' || plane !== 0) return null
  const block = await alloc_bytes(shim, PLANE_BYTES)
  if (block === null) return null
  const offsets = await Promise.all([0, 4, 8, 12, 16].map(async (delta) => {
    if (delta === 0) return block
    return shim.ptr_offset(block, delta).catch(the_null)
  }))
  if (offsets.some((pointer) => pointer === null)) {
    await shim.free(block).catch(noop)
    return null
  }
  const result = await Promise.resolve(commands.buffer_fd(buffer, ...offsets)).catch(the_error)
  const bytes = result === 0 ? await shim.read_bytes(block, PLANE_BYTES).catch(the_null) : null
  await shim.free(block).catch(noop)
  return bytes === null ? null : decode_plane(bytes)
}

export const buffer_planes = async (commands, buffer) => {
  let count = 1
  if (typeof commands?.buffer_plane_count === 'function') {
    const reported = await Promise.resolve(commands.buffer_plane_count(buffer)).catch(the_error)
    if (typeof reported === 'number' && reported > 0) count = reported
    if (typeof reported === 'number' && reported <= 0) return []
  }
  const planes = []
  for (let index = 0; index < count; index++) {
    const plane = await buffer_plane(commands, buffer, index)
    if (plane === null) {
      for (const previous of planes) close_fd(previous.fd)
      return null
    }
    planes.push(plane)
  }
  return planes
}

const cache_of = (state) => {
  if (!(state.waylandDmabuf instanceof Map)) state.waylandDmabuf = new Map()
  return state.waylandDmabuf
}

const forget_record = (state, pixmap) => {
  drawable_destroy(state, pixmap)
  state.resources.delete(pixmap.id)
  if (pixmap.fd >= 0) close_fd(pixmap.fd)
  pixmap.fd = -1
}

const free_record = (state, record) => {
  if (record.pixmap !== null) {
    forget_record(state, record.pixmap)
    record.pixmap = null
  }
  record.image = null
  for (const plane of record.planes) {
    if (record.pixmap !== null && record.pixmap.fd === plane.fd) continue
    if (plane.fd >= 0) close_fd(plane.fd)
    plane.fd = -1
  }
  return null
}

export const drop_buffer = (state, buffer) => {
  if (!(state?.waylandDmabuf instanceof Map)) return null
  const record = state.waylandDmabuf.get(buffer)
  if (record === undefined) return null
  state.waylandDmabuf.delete(buffer)
  free_record(state, record)
  for (const entry of state.waylandSurfaces?.values?.() ?? []) {
    if (entry?.plane === record) entry.plane = null
  }
  return null
}

export const forget_buffer = drop_buffer

export const drop_plane = (state, entry) => {
  if (entry === null || entry === undefined || entry.plane === null || entry.plane === undefined) return null
  entry.plane = null
  return null
}

const depth_of = (format) => {
  if (format === ARGB8888 || format === ABGR8888) return 32
  if (format === XRGB2101010 || format === ABGR2101010 || format === XBGR2101010) return 30
  return 24
}

const import_plane = async (state, entry, buffer, planes) => {
  const plane = planes[0]
  const cache = cache_of(state)
  const record = { buffer, planes, pixmap: null, image: null, failed: false, format: plane.format }
  cache.set(buffer, record)
  const allowed = advertised_modifiers(state)
  if (!dmabuf_format_supported(plane.format) ||
      planes.length !== dmabuf_format_planes(plane.format) ||
      safe_modifier(plane.modifier, allowed) === null ||
      state.backend?.vulkan === null || state.backend?.vulkan === undefined) {
    record.failed = true
    free_record(state, record)
    return null
  }
  if (planes.length > 1) {
    record.failed = true
    free_record(state, record)
    return null
  }
  const pixmap = import_pixmap(state, entry.client, next_id(entry.client), {
    width: plane.width,
    height: plane.height,
    depth: depth_of(plane.format),
    bpp: 32,
    stride: plane.stride,
    strides: [plane.stride],
    offsets: [plane.offset ?? 0],
    fd: plane.fd,
    format: plane.format,
    modifier: plane.modifier,
  })
  record.pixmap = pixmap
  plane.fd = -1
  const image = await image_for_pixmap(state, pixmap).catch(the_error)
  if (image === null || image === undefined || image instanceof Error || image.imported !== true) {
    forget_record(state, pixmap)
    record.pixmap = null
    record.failed = true
    return null
  }
  record.image = image
  entry.plane = record
  return image
}

// Returns the imported image (reusing the one bound to this buffer), or null
// when the host refused the fd or the backend has no Vulkan device.
export const plane_image = async (state, entry, commands, buffer) => {
  const cache = cache_of(state)
  const cached = cache.get(buffer)
  if (cached !== undefined) {
    entry.plane = cached.image === null ? null : cached
    return cached.image
  }
  const planes = await buffer_planes(commands, buffer)
  if (planes === null || planes.length === 0) return null
  return import_plane(state, entry, buffer, planes)
}

const u64_text = (value) => to_big(value).toString()

export const dmabuf_config_text = (state) => {
  const modifiers = advertised_modifiers(state).map((value) => to_big(value))
  const lines = []
  for (const { format } of FORMAT_TABLE) {
    for (const modifier of modifiers) lines.push(`${format} ${u64_text(modifier)}`)
  }
  return lines.join('\n')
}

export const sync_dmabuf = async (state, commands) => {
  if (typeof commands?.dmabuf_config !== 'function') return 0
  const result = await Promise.resolve(commands.dmabuf_config(dmabuf_config_text(state), -1, -1)).catch(the_error)
  if (result instanceof Error) return 0
  return 1
}

export const sync_syncobj_device = async (state, commands) => {
  if (typeof commands?.syncobj_device !== 'function') return 0
  const fd = state?.backend?.drmFd ?? state?.backend?.heads?.[0]?.cardFd ?? null
  if (!Number.isInteger(fd) || fd < 0) return 0
  const result = await Promise.resolve(commands.syncobj_device(fd)).catch(the_error)
  return result instanceof Error ? 0 : 1
}
