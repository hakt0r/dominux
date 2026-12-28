// drm — KMS resources, modes, dumb buffers and PRIME handles. Atomic commits and
// page-flip events live in drm_atomic.js; ioctl numbers come from drm_common.js.

import { load_shim, NULL, read_bytes, write_bytes } from './shim.js'
import * as S from './structs.js'
import {
  IOCTL,
  PROT_READ,
  PROT_WRITE,
  MAP_SHARED,
  DRM_MODE_CONNECTED,
  DRM_MODE_TYPE_PREFERRED,
  DRM_CLIENT_CAP_UNIVERSAL_PLANES,
  DRM_CLIENT_CAP_ATOMIC,
  DRM_CLIENT_CAP_CURSOR_PLANE_HOTSPOT,
  DRM_FORMAT_XRGB8888,
  DRM_FORMAT_MOD_LINEAR,
  DRM_CAP_CURSOR_WIDTH,
  DRM_CAP_CURSOR_HEIGHT,
  CURSOR_FALLBACK_SIZE,
  connector_name,
  error_for,
  u32_array,
} from './drm_common.js'
import { invalidate_plane_cache } from './drm_atomic.js'

export { IOCTL, PROT_READ, PROT_WRITE, MAP_SHARED, DRM_MODE_CONNECTED, DRM_MODE_TYPE_PREFERRED }
export {
  DRM_MODE_OBJECT_CRTC,
  DRM_MODE_OBJECT_CONNECTOR,
  DRM_MODE_OBJECT_PLANE,
  DRM_PLANE_TYPE_PRIMARY,
  DRM_PLANE_TYPE_CURSOR,
  DRM_MODE_CURSOR_FLAGS,
  DRM_MODE_PAGE_FLIP_EVENT,
  DRM_FORMAT_MOD_LINEAR,
  DRM_MODE_ATOMIC_FLAGS,
  DRM_EVENT_VBLANK,
  DRM_EVENT_FLIP_COMPLETE,
  DRM_EVENT_HOTPLUG,
  DRM_FORMAT_XRGB8888,
  DRM_FORMAT_ARGB8888,
  CURSOR_FALLBACK_SIZE,
} from './drm_common.js'
export {
  object_properties,
  find_primary_plane,
  find_cursor_plane,
  cached_plane,
  invalidate_plane_cache,
  atomic_commit,
  atomic_flip,
  wait_page_flip,
  read_drm_events,
  read_page_flip_events,
  parse_flip_event,
  parse_drm_events,
  flip_crtc_id,
  drm_event_key,
  page_flip,
  cursor_ioctl,
  cursor_ioctl_legacy,
  plane_modifiers,
} from './drm_atomic.js'

const the_error = (error) => error

// _IO(DRM_IOCTL_BASE, nr): no direction, size or payload.
export const drm_io = (nr) => ((0x64 << 8) | nr) >>> 0

// linux/drm.h: DRM_IOCTL_SET_MASTER is 0x1e, DRM_IOCTL_DROP_MASTER is 0x1f.
export const DRM_IOCTL_SET_MASTER = drm_io(0x1e)
export const DRM_IOCTL_DROP_MASTER = drm_io(0x1f)

const parse_modes = (bytes, count) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return Array.from({ length: count }, (_, i) => S.modeinfo_at(view, i * S.MODEINFO.size))
}

const sized = (mode) => (mode?.hdisplay ?? 0) > 0 && (mode?.vdisplay ?? 0) > 0

const mode_key = (mode) => `${mode.hdisplay}x${mode.vdisplay}`

const mode_rank = (left, right) => {
  const area = left.hdisplay * left.vdisplay - right.hdisplay * right.vdisplay
  if (area !== 0) return area
  return (left.vrefresh ?? 0) - (right.vrefresh ?? 0)
}

const matches_wanted = (mode, wanted) => {
  const name = String(wanted).toLowerCase()
  return String(mode.name ?? '').toLowerCase() === name || mode_key(mode) === name
}

export const pick_mode = (connector, wanted = null) => {
  const modes = (connector?.modes ?? []).filter(sized)
  if (wanted !== null && wanted !== undefined && wanted !== '') {
    const forced = modes.find((mode) => matches_wanted(mode, wanted))
    if (forced !== undefined) return forced
    console.error(`dominux: connector ${connector?.name ?? '?'} has no mode ${wanted}`)
  }
  const preferred = modes.find((mode) => (mode.type & DRM_MODE_TYPE_PREFERRED) !== 0)
  if (preferred !== undefined) return preferred
  let best = null
  for (const mode of modes) {
    if (best === null || mode_rank(mode, best) > 0) best = mode
  }
  return best
}

const query_resources = async (fd, shim) => {
  const ptr = await shim.alloc(S.CARD_RES.size)
  await S.write_card_res(ptr, {})
  const rc = await shim.ioctl(fd, IOCTL.GETRESOURCES, ptr)
  if (rc < 0) throw await error_for(shim, `GETRESOURCES on fd ${fd}`)
  const counts = await S.read_card_res(ptr)
  await shim.free(ptr)
  return counts
}

export const get_resources = async (fd) => {
  const shim = await load_shim()
  const counts = await query_resources(fd, shim)
  const fbBuf = await shim.alloc(Math.max(1, counts.countFbs) * 4)
  const crtcBuf = await shim.alloc(Math.max(1, counts.countCrtcs) * 4)
  const connectorBuf = await shim.alloc(Math.max(1, counts.countConnectors) * 4)
  const encoderBuf = await shim.alloc(Math.max(1, counts.countEncoders) * 4)
  const ptr = await shim.alloc(S.CARD_RES.size)
  await S.write_card_res(ptr, {
    fbPtr: fbBuf,
    crtcPtr: crtcBuf,
    connectorPtr: connectorBuf,
    encoderPtr: encoderBuf,
    countFbs: counts.countFbs,
    countCrtcs: counts.countCrtcs,
    countConnectors: counts.countConnectors,
    countEncoders: counts.countEncoders,
  })
  const rc = await shim.ioctl(fd, IOCTL.GETRESOURCES, ptr)
  if (rc < 0) throw await error_for(shim, `GETRESOURCES arrays on fd ${fd}`)
  const resources = {
    fbs: await u32_array(fbBuf, counts.countFbs),
    crtcs: await u32_array(crtcBuf, counts.countCrtcs),
    connectors: await u32_array(connectorBuf, counts.countConnectors),
    encoders: await u32_array(encoderBuf, counts.countEncoders),
  }
  for (const buffer of [fbBuf, crtcBuf, connectorBuf, encoderBuf, ptr]) await shim.free(buffer)
  return resources
}

const MODE_PROBE = 64
const ENCODER_PROBE = 8

const read_connector_with = async (fd, id, shim, modeCapacity, encoderCapacity) => {
  const modesBuf = await shim.alloc(Math.max(1, modeCapacity) * S.MODEINFO.size)
  const encodersBuf = await shim.alloc(Math.max(1, encoderCapacity) * 4)
  const ptr = await shim.alloc(S.CONNECTOR.size)
  await S.write_connector(ptr, {
    connectorId: id,
    modesPtr: modesBuf,
    encodersPtr: encodersBuf,
    countModes: modeCapacity,
    countEncoders: encoderCapacity,
  })
  const rc = await shim.ioctl(fd, IOCTL.GETCONNECTOR, ptr)
  if (rc < 0) throw await error_for(shim, `GETCONNECTOR ${id}`)
  const info = await S.read_connector(ptr)
  const modeCount = Math.min(info.countModes, modeCapacity)
  const encoderCount = Math.min(info.countEncoders, encoderCapacity)
  const modes = parse_modes(await read_bytes(modesBuf, modeCount * S.MODEINFO.size), modeCount)
  const encoders = await u32_array(encodersBuf, encoderCount)
  for (const buffer of [modesBuf, encodersBuf, ptr]) await shim.free(buffer)
  return { info, modes, encoders }
}

// Fetching with a buffer is cheap; the count-only GETCONNECTOR is not (it
// probes the connector and costs ~125 ms on nvidia-drm), so start with a
// generous capacity and only retry when the driver reports more.
const get_connector = async (fd, id, shim) => {
  let modeCapacity = MODE_PROBE
  let encoderCapacity = ENCODER_PROBE
  let result = await read_connector_with(fd, id, shim, modeCapacity, encoderCapacity)
  while (result.info.countModes > modeCapacity || result.info.countEncoders > encoderCapacity) {
    modeCapacity = Math.max(result.info.countModes, modeCapacity)
    encoderCapacity = Math.max(result.info.countEncoders, encoderCapacity)
    result = await read_connector_with(fd, id, shim, modeCapacity, encoderCapacity)
  }
  const { info, modes, encoders } = result
  const connector = {
    id: info.connectorId,
    type: info.connectorType,
    typeId: info.connectorTypeId,
    name: connector_name(info.connectorType, info.connectorTypeId),
    connected: info.connection === DRM_MODE_CONNECTED,
    mmWidth: info.mmWidth,
    mmHeight: info.mmHeight,
    subpixel: info.subpixel,
    encoderId: info.encoderId,
    encoders,
    modes,
  }
  const mode = pick_mode(connector)
  connector.mode = mode
  connector.width = mode?.hdisplay ?? 0
  connector.height = mode?.vdisplay ?? 0
  return connector
}

const get_encoder = async (fd, id, shim) => {
  const ptr = await shim.alloc(S.ENCODER.size)
  await S.write_encoder(ptr, id)
  const rc = await shim.ioctl(fd, IOCTL.GETENCODER, ptr)
  if (rc < 0) throw await error_for(shim, `GETENCODER ${id}`)
  const info = await S.read_encoder(ptr)
  await shim.free(ptr)
  return info
}

const set_client_cap = async (fd, capability, value) => {
  const shim = await load_shim()
  const ptr = await shim.alloc(16)
  const bytes = new Uint8Array(16)
  const view = new DataView(bytes.buffer)
  view.setBigUint64(0, BigInt(capability), true)
  view.setBigUint64(8, BigInt(value), true)
  await write_bytes(ptr, bytes)
  const rc = await shim.ioctl(fd, IOCTL.SET_CLIENT_CAP, ptr)
  await shim.free(ptr)
  if (rc < 0) throw await error_for(shim, `SET_CLIENT_CAP ${capability}`)
}

const try_client_cap = async (fd, capability, value) => {
  await set_client_cap(fd, capability, value).catch(the_error)
}

export const get_cap = async (fd, capability) => {
  const shim = await load_shim()
  const ptr = await shim.alloc(S.GET_CAP.size)
  await S.write_get_cap(ptr, capability)
  const rc = await shim.ioctl(fd, IOCTL.GET_CAP, ptr)
  if (rc < 0) {
    const error = await error_for(shim, `GET_CAP ${capability}`)
    await shim.free(ptr)
    throw error
  }
  const value = await S.read_get_cap(ptr)
  await shim.free(ptr)
  return value
}

// The kernel documents 64x64 as the fallback when a driver exposes no cursor
// size. i915 reports 256x256 but only accepts square power-of-two cursors.
export const cursor_max_size = async (fd) => {
  const width = await get_cap(fd, DRM_CAP_CURSOR_WIDTH).catch(the_error)
  const height = await get_cap(fd, DRM_CAP_CURSOR_HEIGHT).catch(the_error)
  return {
    width: width instanceof Error || width <= 0 ? CURSOR_FALLBACK_SIZE : width,
    height: height instanceof Error || height <= 0 ? CURSOR_FALLBACK_SIZE : height,
  }
}

const read_connectors = async (fd, shim) => {
  const resources = await get_resources(fd)
  const encoders = []
  for (const id of resources.encoders) encoders.push(await get_encoder(fd, id, shim))
  const connectors = []
  for (const id of resources.connectors) {
    const connector = await get_connector(fd, id, shim)
    const encoder = encoders.find((entry) => entry.encoderId === connector.encoderId) ?? null
    connectors.push({ ...connector, encoder, crtcId: encoder?.crtcId ?? 0 })
  }
  return { resources, encoders, connectors }
}

export const open_drm = async (card_path, options = {}) => {
  const shim = options.shim ?? await load_shim()
  const supplied = Number.isInteger(options.fd) && options.fd >= 0 ? options.fd : null
  const fd = supplied !== null ? supplied : await shim.open_card(card_path)
  if (fd < 0) throw await error_for(shim, `open ${card_path}`)
  await shim.set_nonblock(fd)
  const set_cap = options.lease === true || supplied !== null ? try_client_cap : set_client_cap
  await set_cap(fd, DRM_CLIENT_CAP_UNIVERSAL_PLANES, 1)
  await set_cap(fd, DRM_CLIENT_CAP_ATOMIC, 1)
  await try_client_cap(fd, DRM_CLIENT_CAP_CURSOR_PLANE_HOTSPOT, 1)
  const { resources, encoders, connectors } = await read_connectors(fd, shim)
  return {
    fd,
    card: card_path,
    resources,
    encoders,
    connectors,
    leased: options.lease === true || supplied !== null,
  }
}

export const refresh_drm = async (drm) => {
  const shim = await load_shim()
  const { resources, encoders, connectors } = await read_connectors(drm.fd, shim)
  return { ...drm, resources, encoders, connectors }
}

export const close_drm = async (fd) => {
  invalidate_plane_cache(fd)
  const shim = await load_shim()
  await shim.close(fd)
  return null
}

export const create_dumb = async (fd, width, height, bpp = 32) => {
  const shim = await load_shim()
  const ptr = await shim.alloc(S.CREATE_DUMB.size)
  await S.write_create_dumb(ptr, { width, height, bpp })
  const rc = await shim.ioctl(fd, IOCTL.CREATE_DUMB, ptr)
  if (rc < 0) throw await error_for(shim, `CREATE_DUMB ${width}x${height}`)
  const dumb = await S.read_create_dumb(ptr)
  await S.write_map_dumb(ptr, { handle: dumb.handle })
  const map_rc = await shim.ioctl(fd, IOCTL.MAP_DUMB, ptr)
  if (map_rc < 0) throw await error_for(shim, `MAP_DUMB ${dumb.handle}`)
  const { offset } = await S.read_map_dumb(ptr)
  await shim.free(ptr)
  const mapPtr = await shim.mmap(dumb.size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, offset)
  if (mapPtr === null) throw new Error(`dominux: mmap of dumb buffer ${dumb.handle} failed`)
  return { handle: dumb.handle, pitch: dumb.pitch, size: dumb.size, mapPtr, mapOffset: offset }
}

export const add_fb2 = async (fd, dumb, width, height, pixelFormat = DRM_FORMAT_XRGB8888, modifier = 0n, flags = modifier !== 0n ? 2 : 0) => {
  const shim = await load_shim()
  const ptr = await shim.alloc(S.FB_CMD2.size)
  await S.write_fb_cmd2(ptr, {
    width,
    height,
    pixelFormat,
    flags,
    handles: [dumb.handle],
    pitches: [dumb.pitch],
    offsets: [dumb.offset ?? 0],
    modifiers: [modifier],
  })
  const rc = await shim.ioctl(fd, IOCTL.ADDFB2, ptr)
  if (rc < 0) throw await error_for(shim, `ADDFB2 ${width}x${height}`)
  const { fbId } = await S.read_fb_cmd2(ptr)
  await shim.free(ptr)
  return fbId
}

export const rm_fb = async (fd, fbId) => {
  const shim = await load_shim()
  const ptr = await shim.alloc(4)
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, fbId, true)
  await write_bytes(ptr, bytes)
  const rc = await shim.ioctl(fd, IOCTL.RMFB, ptr)
  await shim.free(ptr)
  if (rc < 0) throw await error_for(shim, `RMFB ${fbId}`)
  return null
}

export const gem_close = async (fd, handle) => {
  const shim = await load_shim()
  const ptr = await shim.alloc(8)
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setUint32(0, handle, true)
  await write_bytes(ptr, bytes)
  const rc = await shim.ioctl(fd, IOCTL.GEM_CLOSE, ptr)
  await shim.free(ptr)
  if (rc < 0) throw await error_for(shim, `GEM_CLOSE ${handle}`)
  return null
}

export const prime_handle_to_fd = async (fd, handle) => {
  const shim = await load_shim()
  const ptr = await shim.alloc(S.PRIME_HANDLE.size)
  await S.write_prime_handle(ptr, { handle, flags: 0 })
  const rc = await shim.ioctl(fd, IOCTL.PRIME_HANDLE_TO_FD, ptr)
  if (rc < 0) return error_for(shim, `PRIME_HANDLE_TO_FD ${handle}`).then(() => -1)
  const { fd: out } = await S.read_prime_handle(ptr)
  await shim.free(ptr)
  return out
}

export const prime_fd_to_handle = async (fd, dmabuf) => {
  const shim = await load_shim()
  const ptr = await shim.alloc(S.PRIME_HANDLE.size)
  await S.write_prime_handle(ptr, { fd: dmabuf, flags: 0 })
  const rc = await shim.ioctl(fd, IOCTL.PRIME_FD_TO_HANDLE, ptr)
  if (rc < 0) throw await error_for(shim, `PRIME_FD_TO_HANDLE ${dmabuf}`)
  const { handle } = await S.read_prime_handle(ptr)
  await shim.free(ptr)
  return handle
}

const master_ioctl = async (fd, request, name) => {
  const shim = await load_shim()
  const rc = await shim.ioctl(fd, request, NULL)
  if (rc < 0) throw await error_for(shim, name)
  return null
}

export const set_master = (fd) => master_ioctl(fd, DRM_IOCTL_SET_MASTER, 'SET_MASTER')

export const drop_master = (fd) => master_ioctl(fd, DRM_IOCTL_DROP_MASTER, 'DROP_MASTER')

const apply_crtc = async (fd, { crtcId, fbId = 0, connectors = [], mode = null }) => {
  const shim = await load_shim()
  const list = await shim.alloc(Math.max(1, connectors.length) * 4)
  const bytes = new Uint8Array(connectors.length * 4)
  const view = new DataView(bytes.buffer)
  connectors.forEach((id, index) => view.setUint32(index * 4, id, true))
  await write_bytes(list, bytes)
  const ptr = await shim.alloc(S.CRTC.size)
  await S.write_crtc(ptr, {
    countConnectors: connectors.length,
    crtcId,
    fbId,
    x: 0,
    y: 0,
    gammaSize: 0,
    modeValid: mode === null ? 0 : 1,
    mode: mode ?? {},
    setConnectorsPtr: list,
  })
  const rc = await shim.ioctl(fd, IOCTL.SETCRTC, ptr)
  await shim.free(ptr)
  await shim.free(list)
  if (rc < 0) throw await error_for(shim, `SETCRTC ${crtcId}`)
  return null
}

export const set_crtc = (fd, spec) => apply_crtc(fd, spec)

export const disable_crtc = (fd, spec) => apply_crtc(fd, { ...spec, fbId: 0, mode: null })

export const create_mode_blob = async (fd, mode) => {
  const shim = await load_shim()
  const data = await shim.alloc(S.MODEINFO.size)
  await write_bytes(data, S.modeinfo_bytes(mode))
  const ptr = await shim.alloc(S.CREATE_BLOB.size)
  await S.write_create_blob(ptr, { data, length: S.MODEINFO.size })
  const rc = await shim.ioctl(fd, IOCTL.CREATE_PROPBLOB, ptr)
  if (rc < 0) throw await error_for(shim, 'CREATE_PROPBLOB mode')
  const { blobId } = await S.read_create_blob(ptr)
  await shim.free(ptr)
  await shim.free(data)
  return blobId
}

export const destroy_mode_blob = async (fd, blobId) => {
  const shim = await load_shim()
  const ptr = await shim.alloc(4)
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, blobId, true)
  await write_bytes(ptr, bytes)
  const rc = await shim.ioctl(fd, IOCTL.DESTROY_PROPBLOB, ptr)
  await shim.free(ptr)
  if (rc < 0) throw await error_for(shim, `DESTROYPROPBLOB ${blobId}`)
  return null
}

export const create_scanout_buffers = async (fd, width, height, bpp = 32) => {
  const buffers = []
  for (let index = 0; index < 2; index++) {
    const dumb = await create_dumb(fd, width, height, bpp)
    const fbId = await add_fb2(fd, dumb, width, height, DRM_FORMAT_XRGB8888, DRM_FORMAT_MOD_LINEAR)
    buffers.push({ dumb, fbId })
  }
  return buffers
}

export const write_dumb_full = async (dumb, bytes) => {
  const shim = await load_shim()
  await shim.write_bytes(dumb.mapPtr, bytes)
  return null
}
