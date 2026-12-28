import { build, emit, fill_struct, read_at, read_struct, write_struct } from './structs_base.js'
export * from './structs_atomic.js'
export * from './structs_input.js'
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
  nameBytes: 32,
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
export const CREATE_DUMB = Object.freeze({
  size: 32,
  height: 0,
  width: 4,
  bpp: 8,
  flags: 12,
  handle: 16,
  pitch: 20,
  size64: 24,
})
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
export const FB_CMD = Object.freeze({
  size: 28,
  fbId: 0,
  width: 4,
  height: 8,
  pitch: 12,
  bpp: 16,
  depth: 20,
  handle: 24,
})
export const PAGE_FLIP = Object.freeze({ size: 24, crtcId: 0, fbId: 4, flags: 8, reserved: 12, userData: 16 })
export const WAIT_VBLANK = Object.freeze({ size: 24 }), GET_CAP = Object.freeze({ size: 16, capability: 0, value: 8 })
const CARD_RES_ROWS = [
  ['countFbs', 'u32', 'countFbs'],
  ['countCrtcs', 'u32', 'countCrtcs'],
  ['countConnectors', 'u32', 'countConnectors'],
  ['countEncoders', 'u32', 'countEncoders'],
  ['minWidth', 'u32', 'minWidth'],
  ['maxWidth', 'u32', 'maxWidth'],
  ['minHeight', 'u32', 'minHeight'],
  ['maxHeight', 'u32', 'maxHeight'],
]
const MODE_ROWS = [
  ['clock', 'u32', 'clock'],
  ['hdisplay', 'u16', 'hdisplay'],
  ['hsyncStart', 'u16', 'hsyncStart'],
  ['hsyncEnd', 'u16', 'hsyncEnd'],
  ['htotal', 'u16', 'htotal'],
  ['hskew', 'u16', 'hskew'],
  ['vdisplay', 'u16', 'vdisplay'],
  ['vsyncStart', 'u16', 'vsyncStart'],
  ['vsyncEnd', 'u16', 'vsyncEnd'],
  ['vtotal', 'u16', 'vtotal'],
  ['vscan', 'u16', 'vscan'],
  ['vrefresh', 'u32', 'vrefresh'],
  ['flags', 'u32', 'flags'],
  ['type', 'u32', 'type'],
  ['name', 'str', 'name'],
]
const CONNECTOR_ROWS = [
  ['countModes', 'u32', 'countModes'],
  ['countProps', 'u32', 'countProps'],
  ['countEncoders', 'u32', 'countEncoders'],
  ['encoderId', 'u32', 'encoderId'],
  ['connectorId', 'u32', 'connectorId'],
  ['connectorType', 'u32', 'connectorType'],
  ['connectorTypeId', 'u32', 'connectorTypeId'],
  ['connection', 'u32', 'connection'],
  ['mmWidth', 'u32', 'mmWidth'],
  ['mmHeight', 'u32', 'mmHeight'],
  ['subpixel', 'u32', 'subpixel'],
]
const mode_rows = (mode) => MODE_ROWS.map(([name, type, field]) => [type, field, mode[field]])
export const modeinfo_at = (view, base) => read_at(view, MODEINFO, base, MODE_ROWS)
export const modeinfo_bytes = (mode) => fill_struct(new Uint8Array(MODEINFO.size), MODEINFO, 0, mode_rows(mode))
export const write_card_res = (ptr, res) =>
  write_struct(ptr, CARD_RES, [
    ['u32', 'countFbs', res.countFbs],
    ['u32', 'countCrtcs', res.countCrtcs],
    ['u32', 'countConnectors', res.countConnectors],
    ['u32', 'countEncoders', res.countEncoders],
    ['ptr', 'fbPtr', res.fbPtr],
    ['ptr', 'crtcPtr', res.crtcPtr],
    ['ptr', 'connectorPtr', res.connectorPtr],
    ['ptr', 'encoderPtr', res.encoderPtr],
  ])
export const read_card_res = (ptr) => read_struct(ptr, CARD_RES, CARD_RES_ROWS)
export const write_connector = (ptr, c) =>
  write_struct(ptr, CONNECTOR, [
    ['u32', 'countModes', c.countModes],
    ['u32', 'countProps', c.countProps],
    ['u32', 'countEncoders', c.countEncoders],
    ['u32', 'connectorId', c.connectorId],
    ['ptr', 'encodersPtr', c.encodersPtr],
    ['ptr', 'modesPtr', c.modesPtr],
    ['ptr', 'propsPtr', c.propsPtr],
    ['ptr', 'propValuesPtr', c.propValuesPtr],
  ])
export const read_connector = (ptr) => read_struct(ptr, CONNECTOR, CONNECTOR_ROWS)
export const write_encoder = (ptr, encoderId) => write_struct(ptr, ENCODER, [['u32', 'encoderId', encoderId]])
export const read_encoder = (ptr) =>
  read_struct(ptr, ENCODER, [
    ['encoderId', 'u32', 'encoderId'],
    ['encoderType', 'u32', 'encoderType'],
    ['crtcId', 'u32', 'crtcId'],
    ['possibleCrtcs', 'u32', 'possibleCrtcs'],
    ['possibleClones', 'u32', 'possibleClones'],
  ])
export const write_crtc = (ptr, crtc) =>
  write_struct(ptr, CRTC, [
    ['u32', 'countConnectors', crtc.countConnectors],
    ['u32', 'crtcId', crtc.crtcId],
    ['u32', 'fbId', crtc.fbId],
    ['u32', 'x', crtc.x],
    ['u32', 'y', crtc.y],
    ['u32', 'gammaSize', crtc.gammaSize],
    ['u32', 'modeValid', crtc.modeValid],
    ['ptr', 'setConnectorsPtr', crtc.setConnectorsPtr],
  ], (bytes) => fill_struct(bytes, MODEINFO, CRTC.mode, mode_rows(crtc.mode ?? {})))
export const write_create_dumb = (ptr, dumb) =>
  write_struct(ptr, CREATE_DUMB, [
    ['u32', 'height', dumb.height],
    ['u32', 'width', dumb.width],
    ['u32', 'bpp', dumb.bpp ?? 32],
    ['u32', 'flags', dumb.flags],
  ])
export const read_create_dumb = (ptr) =>
  read_struct(ptr, CREATE_DUMB, [
    ['handle', 'u32', 'handle'],
    ['pitch', 'u32', 'pitch'],
    ['size', 'u64', 'size64'],
  ])
export const write_page_flip = (ptr, flip) =>
  write_struct(ptr, PAGE_FLIP, [
    ['u32', 'crtcId', flip.crtcId],
    ['u32', 'fbId', flip.fbId],
    ['u32', 'flags', flip.flags],
    ['u64', 'userData', flip.userData],
  ])
export const write_map_dumb = (ptr, dumb) => write_struct(ptr, MAP_DUMB, [['u32', 'handle', dumb.handle]])
export const read_crtc = (ptr) =>
  read_struct(ptr, CRTC, [['crtcId', 'u32', 'crtcId'], ['fbId', 'u32', 'fbId'], ['x', 'u32', 'x'], ['y', 'u32', 'y'], [
    'gammaSize',
    'u32',
    'gammaSize',
  ], ['modeValid', 'u32', 'modeValid']])
export const read_map_dumb = (ptr) => read_struct(ptr, MAP_DUMB, [['offset', 'u64', 'offset']])
export const write_fb_cmd2 = (ptr, fb) =>
  emit(
    ptr,
    build(FB_CMD2.size, (view) => {
      const words = (values, offset) => {
        for (let i = 0; i < 4; i++) view.setUint32(offset + i * 4, values?.[i] ?? 0, true)
      }
      view.setUint32(FB_CMD2.fbId, fb.fbId ?? 0, true)
      view.setUint32(FB_CMD2.width, fb.width ?? 0, true)
      view.setUint32(FB_CMD2.height, fb.height ?? 0, true)
      view.setUint32(FB_CMD2.pixelFormat, fb.pixelFormat ?? 0, true)
      view.setUint32(FB_CMD2.flags, fb.flags ?? 0, true)
      words(fb.handles, FB_CMD2.handles)
      words(fb.pitches, FB_CMD2.pitches)
      words(fb.offsets, FB_CMD2.offsets)
      for (let i = 0; i < 4; i++) view.setBigUint64(FB_CMD2.modifiers + i * 8, BigInt(fb.modifiers?.[i] ?? 0), true)
    }),
  )
export const read_fb_cmd2 = (ptr) => read_struct(ptr, FB_CMD2, [['fbId', 'u32', 'fbId']])
export const write_get_cap = (ptr, capability) => write_struct(ptr, GET_CAP, [['u64', 'capability', capability]])
export const read_get_cap = (ptr) => read_struct(ptr, GET_CAP, [['value', 'u64', 'value']]).then((row) => row.value)
