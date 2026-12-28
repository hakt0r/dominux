import { load_shim, NULL, read_bytes, write_bytes } from './shim.js'
import { the_error } from '../async.js'
import * as S from './structs.js'
import {
  connector_name,
  CURSOR_FALLBACK_SIZE,
  DRM_CAP_CURSOR_HEIGHT,
  DRM_CAP_CURSOR_WIDTH,
  DRM_CLIENT_CAP_ATOMIC,
  DRM_CLIENT_CAP_CURSOR_PLANE_HOTSPOT,
  DRM_CLIENT_CAP_UNIVERSAL_PLANES,
  DRM_FORMAT_MOD_LINEAR,
  DRM_FORMAT_XRGB8888,
  DRM_MODE_CONNECTED,
  DRM_MODE_TYPE_PREFERRED,
  error_for,
  IOCTL,
  MAP_SHARED,
  PROT_READ,
  PROT_WRITE,
  u32_array,
} from './drm_common.js'
export { DRM_MODE_CONNECTED, DRM_MODE_TYPE_PREFERRED, IOCTL, MAP_SHARED, PROT_READ, PROT_WRITE }
export {
  CURSOR_FALLBACK_SIZE,
  DRM_EVENT_FLIP_COMPLETE,
  DRM_EVENT_HOTPLUG,
  DRM_EVENT_VBLANK,
  DRM_FORMAT_ARGB8888,
  DRM_FORMAT_MOD_LINEAR,
  DRM_FORMAT_XRGB8888,
  DRM_MODE_ATOMIC_FLAGS,
  DRM_MODE_CURSOR_FLAGS,
  DRM_MODE_OBJECT_CONNECTOR,
  DRM_MODE_OBJECT_CRTC,
  DRM_MODE_OBJECT_PLANE,
  DRM_MODE_PAGE_FLIP_EVENT,
  DRM_PLANE_TYPE_CURSOR,
  DRM_PLANE_TYPE_PRIMARY,
} from './drm_common.js'
export {
  atomic_commit,
  atomic_flip,
  cached_plane,
  cursor_ioctl,
  cursor_ioctl_legacy,
  drm_event_key,
  find_cursor_plane,
  find_primary_plane,
  flip_crtc_id,
  invalidate_plane_cache,
  object_properties,
  page_flip,
  parse_drm_events,
  parse_flip_event,
  plane_modifiers,
  read_drm_events,
  read_page_flip_events,
  wait_page_flip,
} from './drm_atomic.js'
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
  if (wanted != null && wanted !== '') {
    const forced = modes.find((mode) => matches_wanted(mode, wanted))
    if (forced !== undefined) return forced
    console.error(`dominux: connector ${connector?.name ?? '?'} has no mode ${wanted}`)
  }
  const preferred = modes.find((mode) => (mode.type & DRM_MODE_TYPE_PREFERRED) !== 0)
  if (preferred !== undefined) return preferred
  let best = null
  for (const mode of modes) if (best === null || mode_rank(mode, best) > 0) best = mode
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
const get_resources = async (fd) => {
  const shim = await load_shim()
  const counts = await query_resources(fd, shim), fbBuf = await shim.alloc(Math.max(1, counts.countFbs) * 4)
  const crtcBuf = await shim.alloc(Math.max(1, counts.countCrtcs) * 4)
  const connectorBuf = await shim.alloc(Math.max(1, counts.countConnectors) * 4)
  const encoderBuf = await shim.alloc(Math.max(1, counts.countEncoders) * 4), ptr = await shim.alloc(S.CARD_RES.size)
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
const MODE_PROBE = 64, ENCODER_PROBE = 8
const read_connector_with = async (fd, id, shim, modeCapacity, encoderCapacity) => {
  const modesBuf = await shim.alloc(Math.max(1, modeCapacity) * S.MODEINFO.size)
  const encodersBuf = await shim.alloc(Math.max(1, encoderCapacity) * 4), ptr = await shim.alloc(S.CONNECTOR.size)
  await S.write_connector(ptr, {
    connectorId: id,
    modesPtr: modesBuf,
    encodersPtr: encodersBuf,
    countModes: modeCapacity,
    countEncoders: encoderCapacity,
  })
  const rc = await shim.ioctl(fd, IOCTL.GETCONNECTOR, ptr)
  if (rc < 0) throw await error_for(shim, `GETCONNECTOR ${id}`)
  const info = await S.read_connector(ptr), modeCount = Math.min(info.countModes, modeCapacity)
  const encoderCount = Math.min(info.countEncoders, encoderCapacity)
  const modes = parse_modes(await read_bytes(modesBuf, modeCount * S.MODEINFO.size), modeCount)
  const encoders = await u32_array(encodersBuf, encoderCount)
  for (const buffer of [modesBuf, encodersBuf, ptr]) await shim.free(buffer)
  return { info, modes, encoders }
}
const get_connector = async (fd, id, shim) => {
  let modeCapacity = MODE_PROBE
  let encoderCapacity = ENCODER_PROBE, result = await read_connector_with(fd, id, shim, modeCapacity, encoderCapacity)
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
  const ptr = await shim.alloc(16), bytes = new Uint8Array(16), view = new DataView(bytes.buffer)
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
const get_cap = async (fd, capability) => {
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
  return { fd, card: card_path, resources, encoders, connectors, leased: options.lease === true || supplied !== null }
}
export const refresh_drm = async (drm) => {
  const shim = await load_shim()
  const { resources, encoders, connectors } = await read_connectors(drm.fd, shim)
  return { ...drm, resources, encoders, connectors }
}
export { drm_io, DRM_IOCTL_DROP_MASTER, DRM_IOCTL_SET_MASTER } from './drm-buffers.js'
export {
  add_fb2,
  create_dumb,
  create_mode_blob,
  create_scanout_buffers,
  destroy_mode_blob,
  disable_crtc,
  drop_master,
  gem_close,
  prime_fd_to_handle,
  prime_handle_to_fd,
  rm_fb,
  set_crtc,
  set_master,
  write_dumb_full,
} from './drm-buffers.js'
