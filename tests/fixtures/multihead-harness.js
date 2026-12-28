// multihead-harness — fake KMS cards, ops and event capture for hotplug tests.

import { create_state } from '../../src/server/state.js'
import { merge_outputs } from '../../src/backend/outputs.js'
import { pick_mode } from '../../src/backend/drm.js'
import { install_extensions } from '../../src/server/extensions.js'
import { create_client, receive, take_output } from '../../src/server/connection.js'
import { RANDR, RANDR_NOTIFY_MASK } from 'rt:x11/server/protocol/randr.js'
import { request, setup_request, u16, u32 } from '../wire.js'

export const mode = (name, width, height, vrefresh = 60, flags = 0) => ({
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
  flags,
  type: 0,
})

export const connector = (id, name, modes, options = {}) => {
  const connected = options.connected !== false
  const picked = pick_mode({ modes })
  return {
    id,
    type: 0,
    typeId: 1,
    name,
    connected,
    mmWidth: options.mmWidth ?? 508,
    mmHeight: options.mmHeight ?? 285,
    crtcId: options.crtcId ?? 0,
    modes,
    mode: picked,
    width: picked?.hdisplay ?? 0,
    height: picked?.vdisplay ?? 0,
    encoder: { encoderId: id + 100, crtcId: options.crtcId ?? 0, possibleCrtcs: options.possible ?? 0 },
  }
}

export const makeCard = (options = {}) => ({
  index: options.index ?? 0,
  path: options.path ?? `/dev/dri/card${options.index ?? 0}`,
  drm: {
    fd: options.fd ?? 5,
    resources: { crtcs: options.crtcs ?? [40, 41, 42, 43] },
    connectors: options.connectors ?? [
      connector(10, 'DP-1', [mode('1920x1080', 1920, 1080), mode('1280x720', 1280, 720)], { crtcId: 40 }),
    ],
  },
})

export const makeRenderer = () => {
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
    free_image: (image) => freed.push(image),
    queue: () => {},
    flush: async () => null,
    pending: false,
    serial: Promise.resolve(),
    ops: [],
  }
  return renderer
}

export const makeOps = () => {
  const hooks = {
    fail_set: null,
    fail_plane: null,
    fail_refresh: null,
    fail_disable: false,
    drm: null,
    refresh_drm: null,
  }
  const calls = {
    set: [],
    disable: [],
    modes: [],
    modesDestroyed: [],
    allocs: [],
    disposes: [],
    released: [],
    planes: [],
    now: null,
  }
  let blob = 1
  let fb = 200
  const ops = {
    find_primary_plane: async (fd, resources, crtcId) => {
      calls.planes.push(crtcId)
      if (typeof hooks.fail_plane === 'function' && hooks.fail_plane(crtcId) === true) return null
      return { id: crtcId + 1000, properties: new Map() }
    },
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
      if (typeof hooks.fail_set === 'function' && hooks.fail_set(spec, calls) === true) {
        return new Error('set_crtc failed')
      }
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
    refresh_drm: async (drm) => {
      if (typeof hooks.refresh_drm === 'function') return hooks.refresh_drm(drm)
      if (hooks.fail_refresh === true) return new Error('refresh failed')
      return hooks.drm ?? drm
    },
  }
  if (calls.now !== null) ops.now = calls.now
  return { ops, calls, hooks }
}

export const setup = (options = {}) => {
  const cards = options.cards ?? [makeCard()]
  const state = create_state({
    width: options.width ?? 1920,
    height: options.height ?? 1080,
    config: options.config ?? {},
  })
  install_extensions(state)
  state.input.pointer = { x: 100, y: 100 }
  state.input.evdev = [{ width: state.screen.width, height: state.screen.height }]
  state.randrPrimary = 0
  const renderer = options.renderer ?? makeRenderer()
  const backend = {
    headless: false,
    nested: false,
    display: null,
    outputs: merge_outputs(cards),
    drms: new Map(cards.map((card) => [card.index, card])),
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
    hotplugSchedule: new Map(),
    autoDisabled: new Set(),
    autoLogged: new Set(),
    primaryCardIndex: cards[0]?.index ?? 0,
    destroyModeBlobs: true,
    hardwareCursor: false,
    residualDamage: [],
    wallpaperDirty: false,
    presentScanout: () => null,
  }
  state.backend = backend
  const { ops, calls, hooks } = makeOps()
  return { state, backend, cards, renderer, ops, calls, hooks }
}

export const watch_events = (state) => {
  const client = create_client(state, 0, 'watch')
  receive(state, client, setup_request())
  take_output(client)
  const major = state.byName.get('RANDR').major
  const mask = RANDR_NOTIFY_MASK.ScreenChange | RANDR_NOTIFY_MASK.CrtcChange |
    RANDR_NOTIFY_MASK.OutputChange | RANDR_NOTIFY_MASK.ResourceChange
  receive(state, client, request(major, RANDR.SelectInput, [...u32(state.screen.root), ...u16(mask), ...u16(0)]))
  take_output(client)
  const base = state.byName.get('RANDR').firstEvent
  const packet = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const drain = () => {
    const out = take_output(client)
    if (out === null) return []
    const events = []
    for (let at = 0; at + 32 <= out.bytes.length; at += 32) {
      const bytes = out.bytes.subarray(at, at + 32)
      const view = packet(bytes)
      const type = bytes[0] - base
      if (type === 0) {
        events.push({ kind: 'ScreenChange', width: view.getUint16(24, true), height: view.getUint16(26, true) })
      } else if (type === 1) {
        const notify = bytes[1]
        if (notify === 0) {
          events.push({
            kind: 'CrtcChange',
            timestamp: view.getUint32(4, true),
            crtc: view.getUint32(12, true),
            mode: view.getUint32(16, true),
            x: view.getInt16(24, true),
            y: view.getInt16(26, true),
            width: view.getUint16(28, true),
            height: view.getUint16(30, true),
          })
        } else if (notify === 1) {
          events.push({
            kind: 'OutputChange',
            timestamp: view.getUint32(4, true),
            output: view.getUint32(16, true),
            crtc: view.getUint32(20, true),
            mode: view.getUint32(24, true),
            connection: bytes[30],
          })
        } else if (notify === 5) {
          events.push({ kind: 'ResourceChange', timestamp: view.getUint32(4, true) })
        }
      }
    }
    return events
  }
  return { client, drain, clear: () => take_output(client) }
}

export const change_of = (target, options = {}) => {
  const picked = options.mode ?? target.mode ?? target.modes?.[0] ?? null
  return {
    crtc: target.crtc,
    crtcId: options.crtcId ?? target.drmCrtcId,
    outputId: target.id,
    outputIds: options.outputIds ?? [target.id],
    mode: picked,
    modeId: options.modeId ?? picked?.id ?? 0,
    x: options.x ?? 0,
    y: options.y ?? 0,
    rotation: options.rotation ?? 1,
    reflect: options.reflect ?? 0,
    off: options.off ?? false,
    primary: options.primary ?? false,
  }
}

export const target_of = (state, connectorId) =>
  state.backend.outputs.find((record) => record.connectorId === connectorId) ?? null
