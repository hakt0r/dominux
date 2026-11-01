// structs — DRM card/connector/mode/crtc/framebuffer layouts verified against
// `make -C native layout`. Plane/property/atomic and input structs are re-exported.

import { build, emit, poke_fields, put_name, text_at, view_of } from './structs_base.js'
import { load_shim } from './shim.js'

export * from './structs_atomic.js'
export * from './structs_input.js'

export const POLLFD = Object.freeze({ size: 8, fd: 0, events: 4, revents: 6 })
export const CARD_RES = Object.freeze({
  size: 64,
  fbPtr: 0,
  crtcPtr: 8,
  connectorPtr: 16,
  encoderPtr: 24,
  countFbs: 32,
  countCrtcs: 36,
  countConnectors: 40,
  countEncoders: 44,
  minWidth: 48,
  maxWidth: 52,
  minHeight: 56,
  maxHeight: 60,
})
export const CONNECTOR = Object.freeze({
  size: 80,
  encodersPtr: 0,
  modesPtr: 8,
  propsPtr: 16,
  propValuesPtr: 24,
  countModes: 32,
  countProps: 36,
  countEncoders: 40,
  encoderId: 44,
  connectorId: 48,
  connectorType: 52,
  connectorTypeId: 56,
  connection: 60,
  mmWidth: 64,
  mmHeight: 68,
  subpixel: 72,
})
export const MODEINFO = Object.freeze({
  size: 68,
  clock: 0,
  hdisplay: 4,
  hsyncStart: 6,
  hsyncEnd: 8,
  htotal: 10,
  hskew: 12,
  vdisplay: 14,
  vsyncStart: 16,
  vsyncEnd: 18,
  vtotal: 20,
  vscan: 22,
  vrefresh: 24,
  flags: 28,
  type: 32,
  name: 36,
})
export const ENCODER = Object.freeze({
  size: 20,
  encoderId: 0,
  encoderType: 4,
  crtcId: 8,
  possibleCrtcs: 12,
  possibleClones: 16,
})
export const CRTC = Object.freeze({
  size: 104,
  setConnectorsPtr: 0,
  countConnectors: 8,
  crtcId: 12,
  fbId: 16,
  x: 20,
  y: 24,
  gammaSize: 28,
  modeValid: 32,
  mode: 36,
})
export const CREATE_DUMB = Object.freeze({ size: 32, height: 0, width: 4, bpp: 8, flags: 12, handle: 16, pitch: 20, size64: 24 })
export const MAP_DUMB = Object.freeze({ size: 16, handle: 0, pad: 4, offset: 8 })
export const FB_CMD2 = Object.freeze({
  size: 104,
  fbId: 0,
  width: 4,
  height: 8,
  pixelFormat: 12,
  flags: 16,
  handles: 20,
  pitches: 36,
  offsets: 52,
  modifiers: 72,
})
export const FB_CMD = Object.freeze({ size: 28, fbId: 0, width: 4, height: 8, pitch: 12, bpp: 16, depth: 20, handle: 24 })
export const PAGE_FLIP = Object.freeze({ size: 24, crtcId: 0, fbId: 4, flags: 8, reserved: 12, userData: 16 })
export const WAIT_VBLANK = Object.freeze({ size: 24 })
export const GET_CAP = Object.freeze({ size: 16, capability: 0, value: 8 })

export const write_pollfd = (ptr, event) =>
  emit(ptr, build(POLLFD.size, (view) => {
    view.setInt32(POLLFD.fd, event.fd ?? 0, true)
    view.setInt16(POLLFD.events, event.events ?? 0, true)
    view.setInt16(POLLFD.revents, event.revents ?? 0, true)
  }))

export const read_pollfd = async (ptr) => {
  const view = await view_of(ptr, POLLFD.size)
  return {
    fd: view.getInt32(POLLFD.fd, true),
    events: view.getInt16(POLLFD.events, true),
    revents: view.getInt16(POLLFD.revents, true),
  }
}

export const write_card_res = async (ptr, res) => {
  const shim = await load_shim()
  await emit(ptr, build(CARD_RES.size, (view) => {
    view.setUint32(CARD_RES.countFbs, res.countFbs ?? 0, true)
    view.setUint32(CARD_RES.countCrtcs, res.countCrtcs ?? 0, true)
    view.setUint32(CARD_RES.countConnectors, res.countConnectors ?? 0, true)
    view.setUint32(CARD_RES.countEncoders, res.countEncoders ?? 0, true)
  }))
  await poke_fields(shim, ptr, [
    [CARD_RES.fbPtr, res.fbPtr],
    [CARD_RES.crtcPtr, res.crtcPtr],
    [CARD_RES.connectorPtr, res.connectorPtr],
    [CARD_RES.encoderPtr, res.encoderPtr],
  ])
  return ptr
}

export const read_card_res = async (ptr) => {
  const view = await view_of(ptr, CARD_RES.size)
  return {
    countFbs: view.getUint32(CARD_RES.countFbs, true),
    countCrtcs: view.getUint32(CARD_RES.countCrtcs, true),
    countConnectors: view.getUint32(CARD_RES.countConnectors, true),
    countEncoders: view.getUint32(CARD_RES.countEncoders, true),
    minWidth: view.getUint32(CARD_RES.minWidth, true),
    maxWidth: view.getUint32(CARD_RES.maxWidth, true),
    minHeight: view.getUint32(CARD_RES.minHeight, true),
    maxHeight: view.getUint32(CARD_RES.maxHeight, true),
  }
}

const fill_modeinfo = (view, bytes, base, mode) => {
  view.setUint32(base + MODEINFO.clock, mode.clock ?? 0, true)
  view.setUint16(base + MODEINFO.hdisplay, mode.hdisplay ?? 0, true)
  view.setUint16(base + MODEINFO.hsyncStart, mode.hsyncStart ?? 0, true)
  view.setUint16(base + MODEINFO.hsyncEnd, mode.hsyncEnd ?? 0, true)
  view.setUint16(base + MODEINFO.htotal, mode.htotal ?? 0, true)
  view.setUint16(base + MODEINFO.hskew, mode.hskew ?? 0, true)
  view.setUint16(base + MODEINFO.vdisplay, mode.vdisplay ?? 0, true)
  view.setUint16(base + MODEINFO.vsyncStart, mode.vsyncStart ?? 0, true)
  view.setUint16(base + MODEINFO.vsyncEnd, mode.vsyncEnd ?? 0, true)
  view.setUint16(base + MODEINFO.vtotal, mode.vtotal ?? 0, true)
  view.setUint16(base + MODEINFO.vscan, mode.vscan ?? 0, true)
  view.setUint32(base + MODEINFO.vrefresh, mode.vrefresh ?? 0, true)
  view.setUint32(base + MODEINFO.flags, mode.flags ?? 0, true)
  view.setUint32(base + MODEINFO.type, mode.type ?? 0, true)
  put_name(bytes, base + MODEINFO.name, 32, mode.name)
}

export const modeinfo_at = (view, base) => ({
  clock: view.getUint32(base + MODEINFO.clock, true),
  hdisplay: view.getUint16(base + MODEINFO.hdisplay, true),
  hsyncStart: view.getUint16(base + MODEINFO.hsyncStart, true),
  hsyncEnd: view.getUint16(base + MODEINFO.hsyncEnd, true),
  htotal: view.getUint16(base + MODEINFO.htotal, true),
  hskew: view.getUint16(base + MODEINFO.hskew, true),
  vdisplay: view.getUint16(base + MODEINFO.vdisplay, true),
  vsyncStart: view.getUint16(base + MODEINFO.vsyncStart, true),
  vsyncEnd: view.getUint16(base + MODEINFO.vsyncEnd, true),
  vtotal: view.getUint16(base + MODEINFO.vtotal, true),
  vscan: view.getUint16(base + MODEINFO.vscan, true),
  vrefresh: view.getUint32(base + MODEINFO.vrefresh, true),
  flags: view.getUint32(base + MODEINFO.flags, true),
  type: view.getUint32(base + MODEINFO.type, true),
  name: text_at(view, base + MODEINFO.name, 32),
})

export const modeinfo_bytes = (mode) => build(MODEINFO.size, (view, bytes) => fill_modeinfo(view, bytes, 0, mode))

export const write_connector = async (ptr, connector) => {
  const shim = await load_shim()
  await emit(ptr, build(CONNECTOR.size, (view) => {
    view.setUint32(CONNECTOR.countModes, connector.countModes ?? 0, true)
    view.setUint32(CONNECTOR.countProps, connector.countProps ?? 0, true)
    view.setUint32(CONNECTOR.countEncoders, connector.countEncoders ?? 0, true)
    view.setUint32(CONNECTOR.connectorId, connector.connectorId ?? 0, true)
  }))
  await poke_fields(shim, ptr, [
    [CONNECTOR.encodersPtr, connector.encodersPtr],
    [CONNECTOR.modesPtr, connector.modesPtr],
    [CONNECTOR.propsPtr, connector.propsPtr],
    [CONNECTOR.propValuesPtr, connector.propValuesPtr],
  ])
  return ptr
}

export const read_connector = async (ptr) => {
  const view = await view_of(ptr, CONNECTOR.size)
  return {
    countModes: view.getUint32(CONNECTOR.countModes, true),
    countProps: view.getUint32(CONNECTOR.countProps, true),
    countEncoders: view.getUint32(CONNECTOR.countEncoders, true),
    encoderId: view.getUint32(CONNECTOR.encoderId, true),
    connectorId: view.getUint32(CONNECTOR.connectorId, true),
    connectorType: view.getUint32(CONNECTOR.connectorType, true),
    connectorTypeId: view.getUint32(CONNECTOR.connectorTypeId, true),
    connection: view.getUint32(CONNECTOR.connection, true),
    mmWidth: view.getUint32(CONNECTOR.mmWidth, true),
    mmHeight: view.getUint32(CONNECTOR.mmHeight, true),
    subpixel: view.getUint32(CONNECTOR.subpixel, true),
  }
}

export const write_encoder = (ptr, encoderId) =>
  emit(ptr, build(ENCODER.size, (view) => view.setUint32(ENCODER.encoderId, encoderId ?? 0, true)))

export const read_encoder = async (ptr) => {
  const view = await view_of(ptr, ENCODER.size)
  return {
    encoderId: view.getUint32(ENCODER.encoderId, true),
    encoderType: view.getUint32(ENCODER.encoderType, true),
    crtcId: view.getUint32(ENCODER.crtcId, true),
    possibleCrtcs: view.getUint32(ENCODER.possibleCrtcs, true),
    possibleClones: view.getUint32(ENCODER.possibleClones, true),
  }
}

export const write_crtc = async (ptr, crtc) => {
  const shim = await load_shim()
  await emit(ptr, build(CRTC.size, (view, bytes) => {
    view.setUint32(CRTC.countConnectors, crtc.countConnectors ?? 0, true)
    view.setUint32(CRTC.crtcId, crtc.crtcId ?? 0, true)
    view.setUint32(CRTC.fbId, crtc.fbId ?? 0, true)
    view.setUint32(CRTC.x, crtc.x ?? 0, true)
    view.setUint32(CRTC.y, crtc.y ?? 0, true)
    view.setUint32(CRTC.gammaSize, crtc.gammaSize ?? 0, true)
    view.setUint32(CRTC.modeValid, crtc.modeValid ?? 0, true)
    fill_modeinfo(view, bytes, CRTC.mode, crtc.mode ?? {})
  }))
  await poke_fields(shim, ptr, [[CRTC.setConnectorsPtr, crtc.setConnectorsPtr]])
  return ptr
}

export const read_crtc = async (ptr) => {
  const view = await view_of(ptr, CRTC.size)
  return {
    crtcId: view.getUint32(CRTC.crtcId, true),
    fbId: view.getUint32(CRTC.fbId, true),
    x: view.getUint32(CRTC.x, true),
    y: view.getUint32(CRTC.y, true),
    gammaSize: view.getUint32(CRTC.gammaSize, true),
    modeValid: view.getUint32(CRTC.modeValid, true),
    mode: modeinfo_at(view, CRTC.mode),
  }
}

export const write_create_dumb = (ptr, dumb) =>
  emit(ptr, build(CREATE_DUMB.size, (view) => {
    view.setUint32(CREATE_DUMB.height, dumb.height ?? 0, true)
    view.setUint32(CREATE_DUMB.width, dumb.width ?? 0, true)
    view.setUint32(CREATE_DUMB.bpp, dumb.bpp ?? 32, true)
    view.setUint32(CREATE_DUMB.flags, dumb.flags ?? 0, true)
  }))

export const read_create_dumb = async (ptr) => {
  const view = await view_of(ptr, CREATE_DUMB.size)
  return {
    handle: view.getUint32(CREATE_DUMB.handle, true),
    pitch: view.getUint32(CREATE_DUMB.pitch, true),
    size: Number(view.getBigUint64(CREATE_DUMB.size64, true)),
  }
}

export const write_page_flip = (ptr, flip) =>
  emit(ptr, build(PAGE_FLIP.size, (view) => {
    view.setUint32(PAGE_FLIP.crtcId, flip.crtcId ?? 0, true)
    view.setUint32(PAGE_FLIP.fbId, flip.fbId ?? 0, true)
    view.setUint32(PAGE_FLIP.flags, flip.flags ?? 0, true)
    view.setBigUint64(PAGE_FLIP.userData, BigInt(flip.userData ?? 0), true)
  }))

export const write_map_dumb = (ptr, dumb) =>
  emit(ptr, build(MAP_DUMB.size, (view) => {
    view.setUint32(MAP_DUMB.handle, dumb.handle ?? 0, true)
    view.setUint32(MAP_DUMB.pad, 0, true)
  }))

export const read_map_dumb = async (ptr) => {
  const view = await view_of(ptr, MAP_DUMB.size)
  return { offset: Number(view.getBigUint64(MAP_DUMB.offset, true)) }
}

const plane_array = (values, offset, view) => {
  for (let i = 0; i < 4; i++) view.setUint32(offset + i * 4, values?.[i] ?? 0, true)
}

export const write_fb_cmd = async (ptr, fb) =>
  emit(ptr, build(FB_CMD.size, (view) => {
    view.setUint32(FB_CMD.fbId, fb.fbId ?? 0, true)
  }))

export const read_fb_cmd = async (ptr) => {
  const view = await view_of(ptr, FB_CMD.size)
  return {
    fbId: view.getUint32(FB_CMD.fbId, true),
    width: view.getUint32(FB_CMD.width, true),
    height: view.getUint32(FB_CMD.height, true),
    pitch: view.getUint32(FB_CMD.pitch, true),
    bpp: view.getUint32(FB_CMD.bpp, true),
    depth: view.getUint32(FB_CMD.depth, true),
    handle: view.getUint32(FB_CMD.handle, true),
  }
}

export const write_fb_cmd2 = (ptr, fb) =>
  emit(ptr, build(FB_CMD2.size, (view) => {
    view.setUint32(FB_CMD2.fbId, fb.fbId ?? 0, true)
    view.setUint32(FB_CMD2.width, fb.width ?? 0, true)
    view.setUint32(FB_CMD2.height, fb.height ?? 0, true)
    view.setUint32(FB_CMD2.pixelFormat, fb.pixelFormat ?? 0, true)
    view.setUint32(FB_CMD2.flags, fb.flags ?? 0, true)
    plane_array(fb.handles, FB_CMD2.handles, view)
    plane_array(fb.pitches, FB_CMD2.pitches, view)
    plane_array(fb.offsets, FB_CMD2.offsets, view)
    for (let i = 0; i < 4; i++) view.setBigUint64(FB_CMD2.modifiers + i * 8, BigInt(fb.modifiers?.[i] ?? 0), true)
  }))

export const read_fb_cmd2 = async (ptr) => {
  const view = await view_of(ptr, FB_CMD2.size)
  return { fbId: view.getUint32(FB_CMD2.fbId, true) }
}

export const write_get_cap = (ptr, capability) =>
  emit(ptr, build(GET_CAP.size, (view) => view.setBigUint64(GET_CAP.capability, BigInt(capability), true)))

export const read_get_cap = async (ptr) => {
  const view = await view_of(ptr, GET_CAP.size)
  return Number(view.getBigUint64(GET_CAP.value, true))
}
