// randr-backend — the modeset hook contract over fake KMS ops: enable three
// heads, move, change mode, rollback, disable only one, re-enable and rescan.

import { assert } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { pick_mode } from '../src/backend/drm.js'
import { merge_outputs } from '../src/backend/outputs.js'
import { RANDR_ROTATION } from 'rt:x11/server/protocol/randr.js'

const mode = (name, width, height, vrefresh = 60) => ({
  name,
  clock: Math.round((width * height * vrefresh) / 1000),
  hdisplay: width,
  vdisplay: height,
  htotal: width + 160,
  vtotal: height + 40,
  hsyncStart: width + 8,
  hsyncEnd: width + 16,
  vsyncStart: height + 1,
  vsyncEnd: height + 4,
  vrefresh,
  flags: 0,
  type: 0,
})

const connector = (id, name, modes, crtcId = 0) => ({
  id,
  type: 0,
  typeId: 1,
  name,
  connected: true,
  mmWidth: 508,
  mmHeight: 285,
  crtcId,
  modes,
  mode: pick_mode({ modes }),
  width: pick_mode({ modes })?.hdisplay ?? 0,
  height: pick_mode({ modes })?.vdisplay ?? 0,
  encoder: { encoderId: id + 100, crtcId, possibleCrtcs: 0 },
})

const LEFT = [mode('1920x1080', 1920, 1080)]
const MIDDLE = [mode('1920x1080', 1920, 1080), mode('1680x1050', 1680, 1050)]
const RIGHT = [mode('1680x1050', 1680, 1050), mode('1280x720', 1280, 720)]

const makeCard = () => ({
  index: 0,
  path: '/dev/dri/card0',
  drm: {
    fd: 5,
    resources: { crtcs: [40, 41, 42, 43] },
    connectors: [
      connector(10, 'DP-1', LEFT, 0),
      connector(11, 'HDMI-A-0', MIDDLE, 0),
      connector(12, 'HDMI-A-1', RIGHT, 0),
    ],
  },
})

const makeRenderer = () => {
  let handle = 1
  const freed = []
  const renderer = {
    freed,
    images: [],
    image: (width, height) => {
      const image = { handle: handle++, width, height, pixels: new Uint8Array(4) }
      renderer.images.push(image)
      return image
    },
    free_image: (image) => {
      freed.push(image)
    },
    queue: () => {},
    flush: async () => null,
    pending: false,
    serial: Promise.resolve(),
    ops: [],
  }
  return renderer
}

const makeOps = () => {
  const hooks = { fail_set: null, fail_disable: false, drm: null }
  const calls = { set: [], disable: [], modes: [], modesDestroyed: [], allocs: [], disposes: [], released: [] }
  let blob = 1
  let fb = 200
  const ops = {
    find_primary_plane: async (fd, resources, crtcId) => ({ id: crtcId + 1000, properties: new Map() }),
    find_cursor_plane: async (fd, resources, crtcId) => ({ id: crtcId + 2000 }),
    cursor_max_size: async () => ({ width: 64, height: 64 }),
    create_mode_blob: async (fd, wanted) => {
      calls.modes.push(wanted.name)
      return blob++
    },
    destroy_mode_blob: async (fd, modeId) => {
      calls.modesDestroyed.push(modeId)
      return null
    },
    set_crtc: async (fd, spec) => {
      calls.set.push({ ...spec })
      if (hooks.fail_set !== null && hooks.fail_set(spec, calls) === true) return new Error('set_crtc failed')
      return null
    },
    disable_crtc: async (fd, spec) => {
      calls.disable.push({ ...spec })
      return hooks.fail_disable === true ? new Error('disable_crtc failed') : null
    },
    create_scanout_targets: async (fd, vulkan, width, height, count) => {
      const images = []
      const fbs = []
      for (let index = 0; index < count; index++) {
        images.push({ handle: blob++, width, height, stride: width * 4, fd: blob++, scanout: true })
        fbs.push(fb++)
      }
      calls.allocs.push({ width, height, fbs, images })
      return { images, fbs }
    },
    dispose_scanout_targets: async (fd, images, fbs) => {
      calls.disposes.push({ fd, images, fbs })
      return null
    },
    create_scanout_buffers: async (fd, width, height) => [
      { dumb: { handle: 1, pitch: width * 4, size: width * 4 * height, mapPtr: null }, fbId: fb++ },
      { dumb: { handle: 2, pitch: width * 4, size: width * 4 * height, mapPtr: null }, fbId: fb++ },
    ],
    release_buffers: async (fd, buffers) => {
      calls.released.push(buffers)
      return null
    },
    refresh_drm: async (drm) => hooks.drm ?? drm,
  }
  return { ops, calls, hooks }
}

const setup = () => {
  const card = makeCard()
  const state = create_state({ width: 1920, height: 1080 })
  state.input.pointer = { x: 100, y: 100 }
  state.input.evdev = [{ width: 1920, height: 1080 }]
  state.randrPrimary = 0
  const renderer = makeRenderer()
  const backend = {
    headless: false,
    nested: false,
    display: null,
    outputs: merge_outputs([card]),
    drms: new Map([[0, card]]),
    renderer,
    vulkan: {},
    heads: [],
    multihead: false,
    rootImage: null,
    needFullCompose: true,
    layoutOrigin: { x: 0, y: 0 },
    layoutKey: '',
    cpuScanout: false,
    directEnabled: true,
    direct: null,
    directQueue: [],
    directPending: false,
    monoOffset: 0,
    pixmapFbs: new Set(),
    cursorInHardware: false,
    cursorProxied: false,
    cursorAt: null,
    planeModifiers: [],
    flipOps: null,
    hotplugEvents: [],
    residualDamage: [],
    wallpaperDirty: false,
  }
  state.backend = backend
  const { ops, calls, hooks } = makeOps()
  return { state, backend, renderer, card, ops, calls, hooks }
}

const targetOf = (state, connectorId) => state.backend.outputs.find((record) => record.connectorId === connectorId)

const rawMode = (target, name) => target.modes.find((entry) => entry.name === name) ?? target.modes[0]

const changeFor = (state, connectorId, options = {}) => {
  const target = targetOf(state, connectorId)
  const wanted = options.mode ?? rawMode(target, options.modeName)
  return {
    crtc: target.crtc,
    crtcId: options.crtcId ?? target.drmCrtcId,
    outputId: target.id,
    outputIds: options.outputIds ?? [target.id],
    mode: wanted,
    modeId: wanted.id ?? 0,
    x: options.x ?? 0,
    y: options.y ?? 0,
    rotation: options.rotation ?? RANDR_ROTATION.Rotate0,
    reflect: options.reflect ?? 0,
    off: options.off ?? false,
    primary: options.primary ?? false,
  }
}

const expectOk = (result) => {
  assert.equal(result.ok, true)
  assert.equal(result.status, 0)
}

const expectFailed = (result) => {
  assert.equal(result.ok, false)
  assert.equal(result.status, 3)
}

export {
  changeFor,
  connector,
  expectFailed,
  expectOk,
  LEFT,
  makeCard,
  makeOps,
  makeRenderer,
  MIDDLE,
  mode,
  rawMode,
  RIGHT,
  setup,
  targetOf,
}
