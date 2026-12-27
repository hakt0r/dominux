// randr-backend — the modeset hook contract over fake KMS ops: enable three
// heads, move, change mode, rollback, disable only one, re-enable and rescan.

import { test, assert } from 'test:runner'
import { create_state, ROOT_WINDOW } from '../src/server/state.js'
import { pick_mode } from '../src/backend/drm.js'
import { merge_outputs } from '../src/backend/outputs.js'
import { randr_configure, randr_rescan } from '../src/backend/modeset.js'
import { active_heads } from '../src/backend/head-model.js'
import { RANDR_ROTATION } from 'rt:x11/server/protocol/randr.js'
import { carry_damage } from '../src/server/damage-frame.js'

const mode = (name, width, height, vrefresh = 60) => ({
  name, clock: Math.round((width * height * vrefresh) / 1000), hdisplay: width, vdisplay: height,
  htotal: width + 160, vtotal: height + 40, hsyncStart: width + 8, hsyncEnd: width + 16,
  vsyncStart: height + 1, vsyncEnd: height + 4, vrefresh, flags: 0, type: 0,
})

const connector = (id, name, modes, crtcId = 0) => ({
  id, type: 0, typeId: 1, name, connected: true, mmWidth: 508, mmHeight: 285, crtcId, modes,
  mode: pick_mode({ modes }), width: pick_mode({ modes })?.hdisplay ?? 0, height: pick_mode({ modes })?.vdisplay ?? 0,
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
    headless: false, nested: false, display: null,
    outputs: merge_outputs([card]),
    drms: new Map([[0, card]]),
    renderer, vulkan: {}, heads: [], multihead: false,
    rootImage: null, needFullCompose: true, layoutOrigin: { x: 0, y: 0 }, layoutKey: '',
    cpuScanout: false, directEnabled: true, direct: null, directQueue: [], directPending: false,
    monoOffset: 0, pixmapFbs: new Set(), cursorInHardware: false, cursorProxied: false,
    cursorAt: null, planeModifiers: [], flipOps: null, hotplugEvents: [],
    residualDamage: [], wallpaperDirty: false,
  }
  state.backend = backend
  const { ops, calls, hooks } = makeOps()
  return { state, backend, renderer, card, ops, calls, hooks }
}

const targetOf = (state, connectorId) =>
  state.backend.outputs.find((record) => record.connectorId === connectorId)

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

await test('configure enables three heads with a 5520x1080 virtual root', async () => {
  const { state, backend, ops, calls } = setup()
  expectOk(await randr_configure(state, changeFor(state, 10, { x: 0, y: 0, primary: true }), ops))
  expectOk(await randr_configure(state, changeFor(state, 11, { x: 1920, y: 0 }), ops))
  expectOk(await randr_configure(state, changeFor(state, 12, { x: 3840, y: 0 }), ops))
  assert.equal(active_heads(backend).length, 3, 'all three outputs are active')
  assert.equal(calls.set.length, 0, 'CRTC commits wait for the first composed frame')
  assert.equal(active_heads(backend).every((head) => head.modeSet === false), true)
  assert.equal(calls.modes.length, 3)
  assert.equal(calls.allocs.length, 3)
  assert.equal(backend.multihead, true)
  assert.equal(backend.rootImage.width, 5520, 'the virtual root spans all three heads')
  assert.equal(backend.rootImage.height, 1080)
  assert.equal(state.screen.width, 5520)
  assert.equal(state.screen.height, 1080)
  assert.equal(state.resources.get(ROOT_WINDOW).width, 5520)
  assert.equal(state.resources.get(ROOT_WINDOW).height, 1080)
  assert.equal(state.input.evdev[0].width, 5520, 'input bounds follow the root')
  assert.equal(backend.kms.crtcId, 40, 'the legacy kms alias names the primary head')
  assert.equal(backend.kms.mode.name, '1920x1080')
  assert.equal(backend.drmFd, 5)
  const [left, middle, right] = state.backend.outputs
  assert.equal(left.active, true)
  assert.equal(left.primary, true)
  assert.equal(left.x, 0)
  assert.equal(middle.active, true)
  assert.equal(middle.x, 1920)
  assert.equal(right.active, true)
  assert.equal(right.x, 3840)
  assert.equal(right.width, 1680)
  assert.equal(right.mode.name, '1680x1050')
  const full = backend.residualDamage.at(-1)
  assert.deepEqual(full, { x: 0, y: 0, width: 5520, height: 1080 }, 'a layout sets full-root damage')
  carry_damage(state, [])
})

await test('moving a head changes layout without reallocating buffers or touching the CRTC', async () => {
  const { state, backend, ops, calls } = setup()
  await randr_configure(state, changeFor(state, 10, { x: 0, y: 0, primary: true }), ops)
  await randr_configure(state, changeFor(state, 11, { x: 1920, y: 0 }), ops)
  await randr_configure(state, changeFor(state, 12, { x: 3840, y: 0 }), ops)
  const sets = calls.set.length
  const allocs = calls.allocs.length
  const middle = active_heads(backend).find((head) => head.connectorId === 11)
  const before = middle.exportImages
  expectOk(await randr_configure(state, changeFor(state, 11, { x: 2000, y: 0 }), ops))
  assert.equal(calls.set.length, sets, 'no CRTC was reprogrammed for a move')
  assert.equal(calls.allocs.length, allocs, 'no scanout buffers were replaced for a move')
  assert.equal(middle.exportImages, before, 'the head kept its scanout buffers')
  assert.equal(middle.x, 2000)
  assert.equal(targetOf(state, 11).x, 2000)
  assert.equal(state.screen.width, 5520)
  assert.equal(state.input.evdev[0].width, 5520)
  carry_damage(state, [])
})

await test('mode change swaps buffers, updates the root and rolls back on CRTC failure', async () => {
  const { state, backend, ops, calls, hooks } = setup()
  await randr_configure(state, changeFor(state, 10, { x: 0, y: 0, primary: true }), ops)
  await randr_configure(state, changeFor(state, 11, { x: 1920, y: 0 }), ops)
  await randr_configure(state, changeFor(state, 12, { x: 3840, y: 0 }), ops)
  const right = active_heads(backend).find((head) => head.connectorId === 12)
  const oldImages = right.exportImages
  const oldFbs = [...right.exportFbs]
  const sets = calls.set.length
  const disposes = calls.disposes.length
  expectOk(await randr_configure(state, changeFor(state, 12, { x: 3840, y: 0, modeName: '1280x720' }), ops))
  assert.equal(calls.set.length, sets + 1, 'the new mode was committed once')
  assert.notEqual(right.exportImages, oldImages, 'new scanout targets replaced the old ones')
  assert.equal(right.mode.name, '1280x720')
  assert.equal(right.width, 1280)
  assert.equal(right.height, 720)
  assert.equal(targetOf(state, 12).width, 1280)
  assert.equal(targetOf(state, 12).mode.name, '1280x720')
  assert.equal(state.screen.width, 5120, 'the root shrank with the right head mode')
  assert.equal(state.screen.height, 1080)
  assert.equal(backend.rootImage.width, 5120)
  assert.ok(calls.disposes.length > disposes, 'the old targets were released after the commit')
  const committed = calls.set.at(-1)
  assert.equal(committed.mode.name, '1280x720')
  assert.equal(committed.fbId, right.exportFbs[0])
  assert.notEqual(committed.fbId, oldFbs[0])
  const keptImages = right.exportImages
  const keptFbs = [...right.exportFbs]
  const allocs = calls.allocs.length
  const setCount = calls.set.length
  hooks.fail_set = () => true
  const failed = await randr_configure(state, changeFor(state, 12, { x: 3840, y: 0, modeName: '1680x1050' }), ops)
  expectFailed(failed)
  hooks.fail_set = null
  assert.equal(calls.allocs.length, allocs + 1, 'the new buffers were allocated before the failed commit')
  assert.equal(calls.set.length, setCount + 1)
  const failedFbs = calls.allocs.at(-1).fbs
  assert.ok(calls.disposes.at(-1).fbs.includes(failedFbs[0]), 'the failed allocation was released')
  assert.equal(right.exportImages, keptImages, 'the old head keeps its buffers after rollback')
  assert.deepEqual(right.exportFbs, keptFbs)
  assert.equal(right.mode.name, '1280x720', 'the old mode stayed active')
  assert.equal(right.width, 1280)
  assert.equal(state.screen.width, 5120)
  carry_damage(state, [])
})

await test('disabling the middle head touches only that CRTC and keeps the others intact', async () => {
  const { state, backend, ops, calls, hooks } = setup()
  await randr_configure(state, changeFor(state, 10, { x: 0, y: 0, primary: true }), ops)
  await randr_configure(state, changeFor(state, 11, { x: 1920, y: 0 }), ops)
  await randr_configure(state, changeFor(state, 12, { x: 3840, y: 0 }), ops)
  const [left, middle, right] = active_heads(backend)
  const leftImages = left.exportImages
  const rightImages = right.exportImages
  const disables = calls.disable.length
  hooks.fail_disable = true
  expectFailed(await randr_configure(state, changeFor(state, 11, { off: true, outputIds: [] }), ops))
  hooks.fail_disable = false
  assert.equal(active_heads(backend).length, 3, 'a failed disable leaves the head active')
  assert.equal(calls.disable.length, disables + 1)
  const target = targetOf(state, 11)
  const off = {
    crtc: target.crtc, crtcId: target.drmCrtcId, outputId: target.id, outputIds: [],
    mode: null, modeId: 0, x: 0, y: 0, rotation: RANDR_ROTATION.Rotate0, reflect: 0, off: true, primary: false,
  }
  expectOk(await randr_configure(state, off, ops))
  assert.equal(calls.disable.length, disables + 2, 'only the middle CRTC was disabled')
  assert.equal(calls.disable.at(-1).crtcId, middle.drmCrtcId)
  assert.equal(active_heads(backend).length, 2, 'two heads remain active')
  assert.equal(middle.active, false)
  assert.equal(left.active, true)
  assert.equal(right.active, true)
  assert.equal(left.exportImages, leftImages, 'the left head was untouched')
  assert.equal(right.exportImages, rightImages, 'the right head was untouched')
  assert.equal(targetOf(state, 11).active, false)
  assert.equal(targetOf(state, 11).mode, null)
  assert.equal(targetOf(state, 11).width, 0)
  assert.equal(targetOf(state, 11).height, 0)
  assert.equal(state.screen.width, 5520, 'the right head still defines the 5520 root')
  assert.equal(state.screen.height, 1080)
  assert.equal(backend.rootImage.width, 5520)
  assert.equal(active_heads(backend).find((head) => head.connectorId === 10).primary, true)
  carry_damage(state, [])
  expectOk(await randr_configure(state, changeFor(state, 11, { x: 1920, y: 0 }), ops))
  assert.equal(active_heads(backend).length, 3, 're-enabling the middle head restores three')
  assert.equal(targetOf(state, 11).active, true)
  assert.equal(targetOf(state, 11).x, 1920)
  assert.equal(targetOf(state, 11).width, 1920)
  assert.equal(state.screen.width, 5520)
  carry_damage(state, [])
})

await test('configure rejects clones, non-zero rotation/reflection and a moved crtc', async () => {
  const { state, backend, ops, calls } = setup()
  await randr_configure(state, changeFor(state, 10, { x: 0, y: 0, primary: true }), ops)
  const left = targetOf(state, 10)
  const right = targetOf(state, 12)
  const before = { set: calls.set.length, allocs: calls.allocs.length, modes: calls.modes.length }
  expectFailed(await randr_configure(state, {
    ...changeFor(state, 10, { x: 0, y: 0 }),
    outputIds: [left.id, right.id],
  }, ops))
  expectFailed(await randr_configure(state, changeFor(state, 10, { x: 0, y: 0, rotation: RANDR_ROTATION.Rotate90 }), ops))
  expectFailed(await randr_configure(state, changeFor(state, 10, { x: 0, y: 0, reflect: RANDR_ROTATION.ReflectX }), ops))
  expectFailed(await randr_configure(state, changeFor(state, 10, { x: 0, y: 0, crtcId: 41 }), ops))
  assert.deepEqual({ set: calls.set.length, allocs: calls.allocs.length, modes: calls.modes.length }, before,
    'invalid changes reached no KMS operation')
  assert.equal(active_heads(backend)[0].drmCrtcId, 40)
  carry_damage(state, [])
})

await test('rescan keeps active heads and auto-enables usable connectors right of them', async () => {
  const { state, backend, card, ops, hooks } = setup()
  await randr_configure(state, changeFor(state, 10, { x: 0, y: 0, primary: true }), ops)
  await randr_configure(state, changeFor(state, 12, { x: 1920, y: 0 }), ops)
  const keptBefore = active_heads(backend)
    .map((head) => [head.connectorId, head.x, head.width, head.mode.name])
    .filter(([id]) => id === 10 || id === 12)
  const hotplug = connector(13, 'DP-2', [mode('2560x1440', 2560, 1440)], 0)
  hooks.drm = { ...card.drm, connectors: [...card.drm.connectors, hotplug] }
  state.randrRescanAt = undefined
  const changed = await randr_rescan(state, ops)
  assert.equal(changed, true)
  const outputs = state.backend.outputs
  const kept = active_heads(backend)
    .map((head) => [head.connectorId, head.x, head.width, head.mode.name])
    .filter(([id]) => id === 10 || id === 12)
  assert.deepEqual(kept, keptBefore, 'existing heads kept their mode and position')
  for (const record of outputs) {
    if (record.connectorId === 10 || record.connectorId === 11 || record.connectorId === 12 || record.connectorId === 13) {
      assert.equal(record.active, true, `${record.name} enabled`)
    }
  }
  const added = outputs.find((record) => record.connectorId === 13)
  assert.ok(added !== undefined, 'the hotplugged connector appears in the table')
  assert.equal(added.name, 'DP-2')
  assert.equal(added.connected, true)
  assert.equal(added.mode.name, '2560x1440', 'auto-enable picked the preferred mode')
  assert.equal(added.x, 5520, 'placed right of the existing layout')
  assert.equal(state.screen.width, 8080, 'the root grew to include the new head')
  carry_damage(state, [])
  state.randrRescanAt = 0
  assert.equal(await randr_rescan(state, ops), false, 'an unchanged rescan reports no change')
})
