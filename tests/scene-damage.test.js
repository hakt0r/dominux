// scene-damage — window tree changes wake the display so the scene delta is recomposed.

import { assert, test } from 'test:runner'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { create_state, ROOT_WINDOW } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { take_screen_damage } from '../src/server/damage-frame.js'
import { renderer_of } from '../src/server/render_ops.js'
import { scene_changed } from '../src/server/drawables.js'
import { kms_timeout, present_kms } from '../src/backend/display.js'
import { i16, request, send, setup_request, u16, u32 } from './wire.js'

const open_scene = (width, height) => {
  const state = create_state({ width, height })
  state.backend = { headless: true, display: { poll_fds: [] }, wallpaperDirty: false }
  state.resources.get(state.screen.root).attributes.backgroundPixel = 0x00ffffff
  install_extensions(state)
  const client = create_client(state, 0, 'test')
  receive(state, client, setup_request())
  take_output(client)
  return { state, client }
}

const create = (state, client, id, x, y, width, height) =>
  send(
    state,
    client,
    request(CORE.CreateWindow, 0, [
      ...u32(id),
      ...u32(ROOT_WINDOW),
      ...i16(x),
      ...i16(y),
      ...u16(width),
      ...u16(height),
      ...u16(0),
      ...u16(1),
      ...u32(0),
      ...u32(0),
    ]),
  )

const map = (state, client, id) => send(state, client, request(CORE.MapWindow, 0, u32(id)))
const unmap = (state, client, id) => send(state, client, request(CORE.UnmapWindow, 0, u32(id)))

const configure_x = (state, client, id, x) =>
  send(state, client, request(CORE.ConfigureWindow, 0, [...u32(id), ...u16(1), 0, 0, ...u32(x)]))

const kms_state = (width = 16, height = 8) => {
  const { state, client } = open_scene(width, height)
  renderer_of(state)
  const presented = []
  Object.assign(state.backend, {
    kms: { mode: { vrefresh: 60 } },
    modeSet: true,
    outputOff: false,
    direct: null,
    exportImages: null,
    primeFront: 0,
    primeBack: 0,
    primeFlipTo: null,
    primeStaged: null,
    primeMissed: [],
    primeAwait: null,
    primeAwaitAt: 0,
    flipPending: false,
    directPending: false,
    nextFrameAt: 0,
    flipIssuedAt: 0,
    cursorAt: null,
    cursorInHardware: false,
    residualDamage: [],
    presentScanout: async (target, rects) => {
      presented.push(rects.map((box) => ({ ...box })))
      return null
    },
  })
  return { state, client, presented }
}

await test('configuring a mapped window marks the scene dirty and damages both positions', () => {
  const { state, client } = open_scene(16, 8)
  const id = client.base | 1
  create(state, client, id, 0, 0, 2, 2)
  map(state, client, id)
  take_screen_damage(state)
  state.backend.sceneDirty = false

  configure_x(state, client, id, 4)

  assert.equal(state.backend.sceneDirty, true, 'a geometry change marks the scene dirty')
  assert.deepEqual(take_screen_damage(state), [
    { x: 0, y: 0, width: 2, height: 2 },
    { x: 4, y: 0, width: 2, height: 2 },
  ], 'both the vacated and the new rect are dirty')
})

await test('unmapping a mapped window marks the scene dirty and damages the vacated box', () => {
  const { state, client } = open_scene(16, 8)
  const id = client.base | 1
  create(state, client, id, 2, 1, 2, 2)
  map(state, client, id)
  take_screen_damage(state)
  state.backend.sceneDirty = false

  unmap(state, client, id)

  assert.equal(state.backend.sceneDirty, true, 'unmapping marks the scene dirty')
  assert.deepEqual(take_screen_damage(state), [{ x: 2, y: 1, width: 2, height: 2 }], 'the vacated rect is dirty')
})

await test('window handlers tolerate a drawables hook without scene_changed', () => {
  const { state, client } = open_scene(16, 8)
  delete state.hooks.drawables.scene_changed
  const id = client.base | 1

  create(state, client, id, 0, 0, 2, 2)
  map(state, client, id)
  configure_x(state, client, id, 4)
  unmap(state, client, id)

  assert.equal(state.backend.sceneDirty, undefined, 'the optional hook is never required')
})

await test('scene_changed ignores a missing backend', () => {
  const state = create_state({ width: 4, height: 4 })
  assert.equal(state.backend, null, 'state starts without a backend')
  assert.equal(scene_changed(state), null, 'the hook is a no-op')
  assert.equal(state.backend, null, 'no backend is fabricated')
})

await test('a scene change wakes the display and presents the old and new boxes', async () => {
  const { state, client, presented } = kms_state()
  const id = client.base | 1
  create(state, client, id, 0, 0, 2, 2)
  map(state, client, id)
  take_screen_damage(state)
  state.backend.sceneDirty = false

  assert.equal(await present_kms(state), null)
  assert.equal(presented.length, 0, 'the baseline pass has no delta to present')
  assert.ok(kms_timeout(state, Date.now()) > 1000, 'an idle display sleeps')

  configure_x(state, client, id, 4)

  assert.equal(state.backend.sceneDirty, true, 'the configure marks the scene dirty')
  assert.equal(kms_timeout(state, Date.now()), 0, 'the display wakes immediately')
  await present_kms(state)

  assert.equal(state.backend.sceneDirty, false, 'the scene change is consumed')
  assert.equal(presented.length, 1, 'the display presents once')
  assert.deepEqual(presented[0], [
    { x: 0, y: 0, width: 2, height: 2 },
    { x: 4, y: 0, width: 2, height: 2 },
  ], 'both the old and new geometry are recomposed')
})

await test('a scene change with no visible difference composes nothing', async () => {
  const { state, client, presented } = kms_state()
  await present_kms(state)
  presented.length = 0

  create(state, client, client.base | 1, 0, 0, 2, 2)

  assert.equal(state.backend.sceneDirty, true, 'creating an unmapped window still signals')
  assert.equal(kms_timeout(state, Date.now()), 0, 'the display wakes to recompute the delta')
  await present_kms(state)
  assert.equal(presented.length, 0, 'empty damage skips composition')
  assert.equal(state.backend.sceneDirty, false, 'the wake is consumed')
})
