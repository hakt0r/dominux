// drm_atomic — property lookup by name and the atomic commit / page-flip paths.
// No numeric DRM property ids are assumed.

import { load_shim, read_bytes, write_bytes } from './shim.js'
import * as S from './structs.js'
import {
  IOCTL,
  DRM_MODE_OBJECT_CRTC,
  DRM_MODE_OBJECT_CONNECTOR,
  DRM_MODE_OBJECT_PLANE,
  DRM_PLANE_TYPE_PRIMARY,
  DRM_PLANE_TYPE_CURSOR,
  DRM_MODE_ATOMIC_FLAGS,
  DRM_MODE_PAGE_FLIP_EVENT,
  DRM_EVENT_FLIP_COMPLETE,
  DRM_FORMAT_XRGB8888,
  DRM_FORMAT_ARGB8888,
  error_for,
  u32_array,
  u64_array,
} from './drm_common.js'

const property_name = async (fd, propId, shim) => {
  const ptr = await shim.alloc(S.GET_PROPERTY.size)
  await S.write_get_property(ptr, { propId })
  const rc = await shim.ioctl(fd, IOCTL.GETPROPERTY, ptr)
  if (rc < 0) throw await error_for(shim, `GETPROPERTY ${propId}`)
  const { name } = await S.read_get_property(ptr)
  await shim.free(ptr)
  return name
}

export const object_properties = async (fd, objId, objType) => {
  const shim = await load_shim()
  const query = await shim.alloc(S.OBJ_GET_PROPERTIES.size)
  await S.write_obj_properties(query, { objId, objType })
  const first_rc = await shim.ioctl(fd, IOCTL.OBJ_GET_PROPERTIES, query)
  if (first_rc < 0) throw await error_for(shim, `OBJ_GET_PROPERTIES ${objId}`)
  const { countProps } = await S.read_obj_properties(query)
  if (countProps === 0) {
    await shim.free(query)
    return new Map()
  }
  const propsPtr = await shim.alloc(countProps * 4)
  const valuesPtr = await shim.alloc(countProps * 8)
  await S.write_obj_properties(query, { objId, objType, propsPtr, propValuesPtr: valuesPtr, countProps })
  const rc = await shim.ioctl(fd, IOCTL.OBJ_GET_PROPERTIES, query)
  if (rc < 0) throw await error_for(shim, `OBJ_GET_PROPERTIES ${objId} arrays`)
  const ids = await u32_array(propsPtr, countProps)
  const values = await u64_array(valuesPtr, countProps)
  const properties = new Map()
  for (let i = 0; i < ids.length; i++) {
    properties.set(await property_name(fd, ids[i], shim), { id: ids[i], value: values[i] })
  }
  await shim.free(propsPtr)
  await shim.free(valuesPtr)
  await shim.free(query)
  return properties
}

export const find_plane = async (fd, resources, crtcId, planeType) => {
  const shim = await load_shim()
  const crtcIndex = resources.crtcs.indexOf(crtcId)
  if (crtcIndex < 0) return null
  const res = await shim.alloc(S.PLANE_RES.size)
  await S.write_plane_res(res, {})
  const first_rc = await shim.ioctl(fd, IOCTL.GET_PLANE_RESOURCES, res)
  if (first_rc < 0) throw await error_for(shim, 'GET_PLANE_RESOURCES')
  const { countPlanes } = await S.read_plane_res(res)
  const idsBuf = await shim.alloc(Math.max(1, countPlanes) * 4)
  await S.write_plane_res(res, { planeIdPtr: idsBuf, countPlanes })
  const rc = await shim.ioctl(fd, IOCTL.GET_PLANE_RESOURCES, res)
  if (rc < 0) throw await error_for(shim, 'GET_PLANE_RESOURCES arrays')
  const ids = countPlanes === 0 ? [] : await u32_array(idsBuf, countPlanes)
  await shim.free(idsBuf)
  await shim.free(res)
  for (const id of ids) {
    const plane = await shim.alloc(S.GET_PLANE.size)
    await S.write_get_plane(plane, { planeId: id })
    const plane_rc = await shim.ioctl(fd, IOCTL.GET_PLANE, plane)
    if (plane_rc < 0) continue
    const info = await S.read_get_plane(plane)
    await shim.free(plane)
    if ((info.possibleCrtcs & (1 << crtcIndex)) === 0) continue
    const properties = await object_properties(fd, id, DRM_MODE_OBJECT_PLANE)
    if (Number(properties.get('type')?.value ?? 0n) === planeType) return { id, properties }
  }
  return null
}

export const find_primary_plane = (fd, resources, crtcId) =>
  find_plane(fd, resources, crtcId, DRM_PLANE_TYPE_PRIMARY)

export const find_cursor_plane = (fd, resources, crtcId) =>
  find_plane(fd, resources, crtcId, DRM_PLANE_TYPE_CURSOR)

const property_entry = (properties, name, value) => {
  const property = properties.get(name)
  return property === undefined ? null : { id: property.id, value, name }
}

const pack_atomic = (entries) => {
  const total = entries.reduce((sum, entry) => sum + entry.props.length, 0)
  const objs = new Uint8Array(entries.length * 4)
  const counts = new Uint8Array(entries.length * 4)
  const props = new Uint8Array(total * 4)
  const values = new Uint8Array(total * 8)
  const objView = new DataView(objs.buffer)
  const countView = new DataView(counts.buffer)
  const propView = new DataView(props.buffer)
  const valueView = new DataView(values.buffer)
  let offset = 0
  entries.forEach((entry, index) => {
    objView.setUint32(index * 4, entry.objId, true)
    countView.setUint32(index * 4, entry.props.length, true)
    for (const prop of entry.props) {
      propView.setUint32(offset * 4, prop.id, true)
      valueView.setBigUint64(offset * 8, BigInt(prop.value), true)
      offset += 1
    }
  })
  return { objs, counts, props, values }
}

export const atomic_commit = async (fd, options) => {
  const { crtcId, planeId = null, fbId = 0, x = 0, y = 0, modeId = 0, connectors = [], width = 0, height = 0 } = options
  const crtc = await object_properties(fd, crtcId, DRM_MODE_OBJECT_CRTC)
  const crtcProps = [property_entry(crtc, 'ACTIVE', 1), property_entry(crtc, 'MODE_ID', modeId)]
  const entries = [{ objId: crtcId, props: crtcProps.filter((prop) => prop !== null) }]
  for (const connectorId of connectors) {
    const connector = await object_properties(fd, connectorId, DRM_MODE_OBJECT_CONNECTOR)
    const props = [property_entry(connector, 'CRTC_ID', crtcId)].filter((prop) => prop !== null)
    entries.push({ objId: connectorId, props })
  }
  if (planeId !== null && width > 0 && height > 0) {
    entries.push(await plane_entries(fd, planeId, { crtcId, fbId, x, y, width, height }))
  }
  const F = DRM_MODE_ATOMIC_FLAGS
  const candidates = [F.PAGE_FLIP_EVENT | F.NONBLOCK | F.ALLOW_MODESET, F.ALLOW_MODESET, F.PAGE_FLIP_EVENT | F.NONBLOCK, 0]
  let result = null
  for (const flags of candidates) {
    result = await apply_atomic(fd, entries, flags)
    if (result.ok === true) {
      if (flags !== candidates[0]) console.error(`dominux: atomic accepted flags=${flags}`)
      return null
    }
  }
  console.error(`dominux: atomic failed crtc=${crtcId} plane=${planeId} fb=${fbId} mode=${modeId}`, JSON.stringify(entries))
  throw new Error(`dominux: ATOMIC: ${result.message}`)
}

const plane_entries = async (fd, planeId, { crtcId, fbId, x, y, width, height }) => {
  const plane = await object_properties(fd, planeId, DRM_MODE_OBJECT_PLANE)
  const props = [
    property_entry(plane, 'FB_ID', fbId),
    property_entry(plane, 'CRTC_ID', crtcId),
    property_entry(plane, 'SRC_X', 0),
    property_entry(plane, 'SRC_Y', 0),
    property_entry(plane, 'SRC_W', width << 16),
    property_entry(plane, 'SRC_H', height << 16),
    property_entry(plane, 'CRTC_X', x),
    property_entry(plane, 'CRTC_Y', y),
    property_entry(plane, 'CRTC_W', width),
    property_entry(plane, 'CRTC_H', height),
  ].filter((prop) => prop !== null)
  return { objId: planeId, props }
}

const apply_atomic = async (fd, entries, flags) => {
  const shim = await load_shim()
  const packed = pack_atomic(entries)
  const arrays = [packed.objs, packed.counts, packed.props, packed.values]
  const buffers = await Promise.all(arrays.map((bytes) => shim.alloc(Math.max(1, bytes.length))))
  await Promise.all(buffers.map((buffer, index) => write_bytes(buffer, arrays[index])))
  const atomic = await shim.alloc(S.ATOMIC.size)
  await S.write_atomic(atomic, {
    flags,
    countObjs: entries.length,
    objsPtr: buffers[0],
    countPropsPtr: buffers[1],
    propsPtr: buffers[2],
    propValuesPtr: buffers[3],
  })
  const rc = await shim.ioctl(fd, IOCTL.ATOMIC, atomic)
  const errno = rc < 0 ? await shim.errno() : 0
  for (const buffer of [...buffers, atomic]) await shim.free(buffer)
  if (rc >= 0) return { ok: true, flags }
  return { ok: false, errno, flags, message: await shim.strerror(errno) }
}

export const atomic_flip = async (fd, options) => {
  const { crtcId, planeId, fbId, width, height } = options
  if (planeId === null || planeId === undefined || width === 0 || height === 0) {
    return { ok: false, errno: 0, message: 'no plane for an atomic flip' }
  }
  const entries = [await plane_entries(fd, planeId, { crtcId, fbId, x: 0, y: 0, width, height })]
  const F = DRM_MODE_ATOMIC_FLAGS
  const candidates = [F.PAGE_FLIP_EVENT | F.NONBLOCK, F.PAGE_FLIP_EVENT]
  let result = null
  for (const flags of candidates) {
    result = await apply_atomic(fd, entries, flags)
    if (result.ok === true) return result
  }
  return result
}

// struct drm_event_vblank: type, length, user_data, tv_sec, tv_usec,
// sequence, crtc_id. The sequence is 0 on drivers without a vblank counter
// (nvidia-drm), so callers must not treat it as the only clock source.
export const parse_flip_event = (bytes, offset = 0) => {
  if (bytes.length - offset < 32) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(offset, true) !== DRM_EVENT_FLIP_COMPLETE) return null
  if (view.getUint32(offset + 4, true) < 32) return null
  return {
    type: DRM_EVENT_FLIP_COMPLETE,
    frame: view.getUint32(offset + 24, true),
    tvSec: view.getUint32(offset + 16, true),
    tvUsec: view.getUint32(offset + 20, true),
  }
}

const FLIP_READ_BYTES = 1024
const FLIP_READ_LIMIT = 64

const parse_flip_events = (bytes) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const events = []
  let offset = 0
  while (offset + S.DRM_EVENT.size <= bytes.length) {
    const event = S.read_drm_event(view, offset)
    if (event.length < S.DRM_EVENT.size || offset + event.length > bytes.length) break
    const flip = parse_flip_event(bytes, offset)
    if (flip !== null) events.push(flip)
    offset += event.length
  }
  return events
}

export const read_page_flip_events = async (fd) => {
  const shim = await load_shim()
  const buffer = await shim.alloc(FLIP_READ_BYTES)
  const events = []
  while (events.length < FLIP_READ_LIMIT) {
    const got = await shim.read(fd, buffer, FLIP_READ_BYTES)
    if (got <= 0) break
    const bytes = await read_bytes(buffer, got)
    events.push(...parse_flip_events(bytes))
  }
  await shim.free(buffer)
  return events
}

export const wait_page_flip = async (fd) => {
  const events = await read_page_flip_events(fd)
  return events[0] ?? null
}

export const page_flip = async (fd, crtcId, fbId) => {
  const shim = await load_shim()
  const ptr = await shim.alloc(S.PAGE_FLIP.size)
  await S.write_page_flip(ptr, { crtcId, fbId, flags: DRM_MODE_PAGE_FLIP_EVENT, userData: 0n })
  const rc = await shim.ioctl(fd, IOCTL.PAGE_FLIP, ptr)
  if (rc >= 0) {
    await shim.free(ptr)
    return { ok: true }
  }
  const errno = await shim.errno()
  const message = await shim.strerror(errno)
  await shim.free(ptr)
  return { ok: false, errno, message }
}

export const cursor_ioctl = async (fd, cursor) => {
  const shim = await load_shim()
  const ptr = await shim.alloc(S.CURSOR2.size)
  await S.write_cursor2(ptr, cursor)
  const rc = await shim.ioctl(fd, IOCTL.CURSOR2, ptr)
  if (rc >= 0) {
    await shim.free(ptr)
    return null
  }
  const errno = await shim.errno()
  const message = await shim.strerror(errno)
  await shim.free(ptr)
  throw new Error(`dominux: CURSOR2 crtc ${cursor.crtcId}: ${message}`)
}

export const cursor_ioctl_legacy = async (fd, cursor) => {
  const shim = await load_shim()
  const ptr = await shim.alloc(S.CURSOR.size)
  await S.write_cursor(ptr, cursor)
  const rc = await shim.ioctl(fd, IOCTL.CURSOR, ptr)
  if (rc >= 0) {
    await shim.free(ptr)
    return null
  }
  const errno = await shim.errno()
  const message = await shim.strerror(errno)
  await shim.free(ptr)
  throw new Error(`dominux: CURSOR crtc ${cursor.crtcId}: ${message}`)
}

const read_blob = async (fd, blobId) => {
  const shim = await load_shim()
  const ptr = await shim.alloc(S.GET_BLOB.size)
  await S.write_get_blob(ptr, { blobId })
  const first_rc = await shim.ioctl(fd, IOCTL.GETPROP_BLOB, ptr)
  if (first_rc < 0) {
    const errno = await shim.errno()
    await shim.free(ptr)
    throw new Error(`dominux: GETPROPBLOB ${blobId}: ${await shim.strerror(errno)}`)
  }
  const { length } = await S.read_get_blob(ptr)
  const data = await shim.alloc(Math.max(1, length))
  await S.write_get_blob(ptr, { blobId, length, data })
  const rc = await shim.ioctl(fd, IOCTL.GETPROP_BLOB, ptr)
  if (rc < 0) {
    const errno = await shim.errno()
    await shim.free(data)
    await shim.free(ptr)
    throw new Error(`dominux: GETPROPBLOB ${blobId} data: ${await shim.strerror(errno)}`)
  }
  const bytes = await read_bytes(data, length)
  await shim.free(data)
  await shim.free(ptr)
  return bytes
}

const FORMAT_MODIFIER_SIZE = 24

const format_modifiers = (bytes) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 24) return { formats: [], modifiers: [] }
  const countFormats = view.getUint32(8, true)
  const formatsOffset = view.getUint32(12, true)
  const countModifiers = view.getUint32(16, true)
  const modifiersOffset = view.getUint32(20, true)
  const formats = Array.from({ length: countFormats }, (_, i) => view.getUint32(formatsOffset + i * 4, true))
  const modifiers = Array.from({ length: countModifiers }, (_, i) => {
    const base = modifiersOffset + i * FORMAT_MODIFIER_SIZE
    return {
      formats: view.getBigUint64(base, true),
      offset: view.getUint32(base + 8, true),
      modifier: view.getBigUint64(base + 16, true),
    }
  })
  return { formats, modifiers }
}

const modifiers_for = (bytes, format) => {
  const { formats, modifiers } = format_modifiers(bytes)
  const index = formats.indexOf(format)
  if (index < 0) return []
  return modifiers.filter((entry) => {
    const shift = BigInt(index - entry.offset)
    return shift >= 0n && shift < 64n && ((entry.formats >> shift) & 1n) === 1n
  }).map((entry) => entry.modifier)
}

export const plane_modifiers = async (fd, properties, format = null) => {
  const property = properties.get('IN_FORMATS')
  if (property === undefined) return []
  const bytes = await read_blob(fd, Number(property.value))
  if (format !== null && format !== undefined) return modifiers_for(bytes, format)
  const modifiers = [...modifiers_for(bytes, DRM_FORMAT_XRGB8888), ...modifiers_for(bytes, DRM_FORMAT_ARGB8888)]
  return [...new Set(modifiers)]
}
