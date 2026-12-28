// drm_common — ioctl encoding, DRM constants and small buffer helpers shared by
// the resource and atomic modules. Values are the Linux UAPI ones.

import { read_bytes } from './shim.js'
import * as S from './structs.js'

const IOC = Object.freeze({
  WRITE_READ: 3,
  NR_SHIFT: 0,
  TYPE_SHIFT: 8,
  SIZE_SHIFT: 16,
  DIR_SHIFT: 30,
  DRM_TYPE: 0x64,
})

const ioc = (dir, type, nr, size) =>
  (((dir << IOC.DIR_SHIFT) | (size << IOC.SIZE_SHIFT) | (type << IOC.TYPE_SHIFT) | nr) >>> 0)

const drm_iowr = (nr, size) => ioc(IOC.WRITE_READ, IOC.DRM_TYPE, nr, size)

export const IOCTL = Object.freeze({
  GETRESOURCES: drm_iowr(0xa0, S.CARD_RES.size),
  GETCRTC: drm_iowr(0xa1, S.CRTC.size),
  SETCRTC: drm_iowr(0xa2, S.CRTC.size),
  GETENCODER: drm_iowr(0xa6, S.ENCODER.size),
  GETCONNECTOR: drm_iowr(0xa7, S.CONNECTOR.size),
  GETPROPERTY: drm_iowr(0xaa, S.GET_PROPERTY.size),
  GETPROP_BLOB: drm_iowr(0xac, S.GET_BLOB.size),
  GETFB: drm_iowr(0xad, S.FB_CMD.size),
  PRIME_HANDLE_TO_FD: drm_iowr(0x2d, S.PRIME_HANDLE.size),
  PAGE_FLIP: drm_iowr(0xb0, S.PAGE_FLIP.size),
  CREATE_DUMB: drm_iowr(0xb2, S.CREATE_DUMB.size),
  MAP_DUMB: drm_iowr(0xb3, S.MAP_DUMB.size),
  GET_PLANE_RESOURCES: drm_iowr(0xb5, S.PLANE_RES.size),
  GET_PLANE: drm_iowr(0xb6, S.GET_PLANE.size),
  ADDFB2: drm_iowr(0xb8, S.FB_CMD2.size),
  OBJ_GET_PROPERTIES: drm_iowr(0xb9, S.OBJ_GET_PROPERTIES.size),
  ATOMIC: drm_iowr(0xbc, S.ATOMIC.size),
  CREATE_PROPBLOB: drm_iowr(0xbd, S.CREATE_BLOB.size),
  DESTROY_PROPBLOB: drm_iowr(0xbe, 4),
  CURSOR2: drm_iowr(0xbb, S.CURSOR2.size),
  CURSOR: drm_iowr(0xb1, S.CURSOR.size),
  PRIME_FD_TO_HANDLE: drm_iowr(0x2e, S.PRIME_HANDLE.size),
  WAIT_VBLANK: drm_iowr(0x3a, S.WAIT_VBLANK.size),
  GET_CAP: drm_iowr(0x0c, S.GET_CAP.size),
  RMFB: drm_iowr(0xaf, 4),
  CREATE_LEASE: drm_iowr(0xc6, 24),
  LIST_LESSEES: drm_iowr(0xc7, 16),
  GET_LEASE: drm_iowr(0xc8, 16),
  REVOKE_LEASE: drm_iowr(0xc9, 4),
  GEM_CLOSE: ioc(1, IOC.DRM_TYPE, 0x09, 8),
  SET_CLIENT_CAP: ioc(1, IOC.DRM_TYPE, 0x0d, 16),
})

export const PROT_READ = 1
export const PROT_WRITE = 2
export const MAP_SHARED = 1

export const DRM_MODE_CONNECTED = 1
export const DRM_MODE_TYPE_PREFERRED = 1 << 3
export const DRM_MODE_OBJECT_CRTC = 0xcccccccc
export const DRM_MODE_OBJECT_CONNECTOR = 0xc0c0c0c0
export const DRM_MODE_OBJECT_PLANE = 0xeeeeeeee
export const DRM_PLANE_TYPE_PRIMARY = 1
export const DRM_PLANE_TYPE_CURSOR = 2
export const DRM_CLIENT_CAP_UNIVERSAL_PLANES = 2
export const DRM_CLIENT_CAP_ATOMIC = 3
export const DRM_CLIENT_CAP_CURSOR_PLANE_HOTSPOT = 6
export const DRM_FORMAT_MOD_LINEAR = 0n
export const DRM_MODE_PAGE_FLIP_EVENT = 1
export const DRM_MODE_ATOMIC_FLAGS = Object.freeze({ PAGE_FLIP_EVENT: 1, ALLOW_MODESET: 2, NONBLOCK: 4 })
export const DRM_MODE_CURSOR_FLAGS = Object.freeze({ BO: 1, MOVE: 2 })
export const DRM_EVENT_VBLANK = 0x01
export const DRM_EVENT_FLIP_COMPLETE = 0x02
export const DRM_EVENT_HOTPLUG = 0x10

// struct drm_event_vblank: type, length, user_data, tv_sec, tv_usec,
// sequence, crtc_id. The sequence is 0 on drivers without a vblank counter
// (nvidia-drm), so callers must not treat it as the only clock source.
const VBLANK_EVENT = Object.freeze({
  size: 32,
  userData: 8,
  tvSec: 16,
  tvUsec: 20,
  frame: 24,
  crtcId: 28,
})

export const DRM_CAP_CURSOR_WIDTH = 0x8
export const DRM_CAP_CURSOR_HEIGHT = 0x9
export const CURSOR_FALLBACK_SIZE = 64

const fourcc = (a, b, c, d) => a | (b << 8) | (c << 16) | (d << 24)
export const DRM_FORMAT_XRGB8888 = fourcc(0x58, 0x52, 0x32, 0x34)
export const DRM_FORMAT_ARGB8888 = fourcc(0x41, 0x52, 0x32, 0x34)

const CONNECTOR_TYPES = Object.freeze([
  'Unknown', 'VGA', 'DVI-I', 'DVI-D', 'DVI-A', 'Composite', 'SVIDEO', 'LVDS', 'Component',
  'DIN', 'DP', 'HDMI-A', 'HDMI-B', 'TV', 'eDP', 'Virtual', 'DSI', 'DPI', 'Writeback', 'SPI', 'USB',
])

export const connector_name = (type, typeId) => `${CONNECTOR_TYPES[type] ?? 'Unknown'}-${typeId}`

export const error_for = async (shim, what) => new Error(`dominux: ${what}: ${await shim.strerror(await shim.errno())}`)

export const u32_array = async (ptr, count) => {
  const bytes = await read_bytes(ptr, count * 4)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return Array.from({ length: count }, (_, i) => view.getUint32(i * 4, true))
}

export const u64_array = async (ptr, count) => {
  const bytes = await read_bytes(ptr, count * 8)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return Array.from({ length: count }, (_, i) => view.getBigUint64(i * 8, true))
}

export const parse_flip_event = (bytes, offset = 0) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const header = event_header(view, bytes.length, offset)
  if (header === null || header.type !== DRM_EVENT_FLIP_COMPLETE || header.length < VBLANK_EVENT.size) return null
  return vblank_event(view, offset, header.type, header.length)
}

// A single read(2) on a DRM fd returns whole events; trailing partial bytes are
// ignored so one truncated record cannot desynchronise the rest of a batch.
export const parse_drm_events = (bytes, cardIndex = null) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const events = []
  let offset = 0
  while (bytes.length - offset >= S.DRM_EVENT.size) {
    const header = event_header(view, bytes.length, offset)
    if (header === null) break
    const event = event_at(view, offset, header)
    if (event !== null) events.push(tag_card(event, cardIndex))
    offset += header.length
  }
  return events
}

export const flip_crtc_id = (event) =>
  event !== null && event !== undefined &&
  (event.type === DRM_EVENT_FLIP_COMPLETE || event.type === DRM_EVENT_VBLANK)
    ? event.crtcId ?? null
    : null

export const drm_event_key = (event, cardIndex = event?.cardIndex ?? 0) => {
  const crtcId = flip_crtc_id(event)
  if (crtcId !== null) return `crtc:${cardIndex}:${crtcId}`
  if (event?.type === DRM_EVENT_HOTPLUG) return `hotplug:${cardIndex}`
  return `event:${cardIndex}:${event?.type ?? 0}`
}

const event_header = (view, available, offset) => {
  if (offset < 0 || available - offset < S.DRM_EVENT.size) return null
  const type = view.getUint32(offset, true)
  const length = view.getUint32(offset + S.DRM_EVENT.length, true)
  if (length < S.DRM_EVENT.size || length > available - offset) return null
  return { type, length }
}

const event_at = (view, offset, header) => {
  if (header.type === DRM_EVENT_VBLANK || header.type === DRM_EVENT_FLIP_COMPLETE) {
    if (header.length < VBLANK_EVENT.size) return null
    return vblank_event(view, offset, header.type, header.length)
  }
  return { type: header.type, length: header.length }
}

const vblank_event = (view, offset, type, length) => {
  const tvSec = view.getUint32(offset + VBLANK_EVENT.tvSec, true)
  const tvUsec = view.getUint32(offset + VBLANK_EVENT.tvUsec, true)
  return {
    type,
    length,
    userData: view.getBigUint64(offset + VBLANK_EVENT.userData, true),
    tvSec,
    tvUsec,
    ust: tvSec * 1000000 + tvUsec,
    frame: view.getUint32(offset + VBLANK_EVENT.frame, true),
    crtcId: view.getUint32(offset + VBLANK_EVENT.crtcId, true),
  }
}

const tag_card = (event, cardIndex) =>
  cardIndex === null || cardIndex === undefined ? event : { ...event, cardIndex }
