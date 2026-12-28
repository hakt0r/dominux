// damage-scroll — a scroll tick's whole wheel burst and its redraw become one
// damage set, and a cursor move damages two sprite boxes, never the screen.

import { assert, test } from 'test:runner'
import { create_state, ROOT_WINDOW } from '../src/server/state.js'
import { create_client, take_output } from '../src/server/connection.js'
import { button } from '../src/server/input.js'
import { take_screen_damage } from '../src/server/damage-frame.js'
import { compose_damage } from '../src/backend/compositor.js'
import { mark_damage } from 'rt:x11/server/damage.js'
import { EVENT_MASK } from 'rt:x11/server/protocol/opcodes.js'
import { renderer_of } from '../src/server/render_ops.js'

const WIDTH = 20
const HEIGHT = 20
const BUTTONS = EVENT_MASK.ButtonPress | EVENT_MASK.ButtonRelease

const scene = () => {
  const state = create_state({ width: WIDTH, height: HEIGHT })
  state.backend = { headless: true, display: { poll_fds: [] }, wallpaperDirty: false }
  state.resources.get(state.screen.root).attributes.backgroundPixel = 0x00ffffff
  const client = create_client(state, 0, 'scroll')
  client.setupDone = true
  take_output(client)
  return { state, client }
}

const attach = (state, client, x, y, width, height) => {
  const id = client.base | 0x30
  const window = {
    type: 'window',
    id,
    owner: client.id,
    parent: ROOT_WINDOW,
    children: [],
    x,
    y,
    width,
    height,
    borderWidth: 0,
    depth: 24,
    class: 1,
    mapped: true,
    painted: true,
    attributes: { eventMasks: new Map([[client.id, BUTTONS]]), cursor: 0, dontPropagate: 0, backgroundPixel: 0 },
  }
  state.resources.set(id, window)
  state.resources.get(ROOT_WINDOW).children.push(id)
  state.input.pointer.x = x + Math.floor(width / 2)
  state.input.pointer.y = y + Math.floor(height / 2)
  return window
}

const wheel = (state, notches) => {
  for (let notch = 0; notch < notches; notch++) {
    button(state, 5, true)
    button(state, 5, false)
  }
}

const is_wheel = (packet) => (packet[0] === 4 || packet[0] === 5) && packet[1] === 5

await test('a tick of wheel notches is delivered once and composes at most once', () => {
  const { state, client } = scene()
  const window = attach(state, client, 2, 3, 10, 8)
  const notches = 6
  wheel(state, notches)
  assert.equal(client.out.length, notches * 2, 'one press and one release per notch')
  assert.equal(client.out.every(is_wheel), true, 'every event is wheel button 5')
  assert.deepEqual(take_screen_damage(state), [], 'wheel input alone never damages the screen')

  for (let notch = 0; notch < notches; notch++) mark_damage(state, window.id, 0, 0, window.width, window.height)
  const damage = take_screen_damage(state)
  assert.deepEqual(damage, [{ x: 2, y: 3, width: 10, height: 8 }], 'the whole burst is one damage rect')
  assert.deepEqual(take_screen_damage(state), [], 'the tick consumed every notch at once')
  assert.equal(compose_damage(state, []), false, 'no damage, no second compose')
})

await test('cursor motion damages exactly the old and new sprite boxes', () => {
  const { state } = scene()
  const renderer = renderer_of(state)
  state.cursorImage = renderer.image(2, 2)
  state.cursor = { width: 2, height: 2, hotspotX: 0, hotspotY: 0 }
  state.cursorVisible = true
  state.input.pointer = { x: 1, y: 1 }
  assert.deepEqual(take_screen_damage(state), [{ x: 1, y: 1, width: 2, height: 2 }], 'the first sprite is dirty')
  state.input.pointer = { x: 4, y: 2 }
  const damage = take_screen_damage(state)
  assert.deepEqual(damage, [
    { x: 1, y: 1, width: 2, height: 2 },
    { x: 4, y: 2, width: 2, height: 2 },
  ], 'the vacated and the new box, nothing else')
  assert.ok(damage.every((box) => box.width * box.height < WIDTH * HEIGHT), 'a cursor move never recomposes the screen')
})

await test('a hardware cursor move damages nothing at all', () => {
  const { state } = scene()
  const renderer = renderer_of(state)
  state.cursorImage = renderer.image(2, 2)
  state.cursor = { width: 2, height: 2, hotspotX: 0, hotspotY: 0 }
  state.cursorVisible = true
  state.input.pointer = { x: 1, y: 1 }
  take_screen_damage(state)
  state.backend.cursorInHardware = true
  assert.deepEqual(
    take_screen_damage(state),
    [{ x: 1, y: 1, width: 2, height: 2 }],
    'the vacated software box is erased',
  )
  state.input.pointer = { x: 6, y: 6 }
  assert.deepEqual(take_screen_damage(state), [], 'the plane moves the sprite, so the composed frame does not change')
})

await test('scrolled window damage stays the window box, not the screen', () => {
  const { state, client } = scene()
  const window = attach(state, client, 1, 2, 12, 10)
  take_screen_damage(state)
  mark_damage(state, window.id, 0, 0, window.width, window.height)
  const damage = take_screen_damage(state)
  assert.deepEqual(damage, [{ x: 1, y: 2, width: 12, height: 10 }], 'the scrolling window is the damage')
  assert.ok(damage[0].width < WIDTH || damage[0].height < HEIGHT, 'the screen was never damaged whole')
})

await test('the scene snapshot is rewritten in place, not rebuilt per tick', () => {
  const { state, client } = scene()
  const window = attach(state, client, 1, 2, 12, 10)
  take_screen_damage(state)
  const first = state.backend.sceneBoxes
  const slot = first[0]
  take_screen_damage(state)
  take_screen_damage(state)
  assert.equal(state.backend.sceneBoxes, first, 'the snapshot arrays alternate and are reused')
  assert.equal(state.backend.sceneBoxes[0], slot, 'the window record is a reused slot')
  assert.equal(slot.id, window.id, 'and it still names the window')
  window.x = 3
  const damage = take_screen_damage(state)
  assert.deepEqual(damage, [{ x: 1, y: 2, width: 14, height: 10 }], 'the old and new boxes coalesce to their union')
  take_screen_damage(state)
  assert.equal(state.backend.sceneBoxes[0], slot, 'even a move reuses the slot')
})
