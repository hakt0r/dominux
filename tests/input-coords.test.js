// input-coords — pointer events carry coordinates relative to the window they
// are delivered to, which is what a client uses to hit-test inside itself. A
// tiled window sits at the origin, so root coordinates pass by accident; a
// floating or dialog window at an offset is where the bug shows.

import { assert, test } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { EVENT_MASK } from 'rt:x11/server/protocol/opcodes.js'
import { button, motion } from '../src/server/input.js'

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const client = () => ({ id: 2, closed: false, sequence: 7, little: true, out: [] })

const window_record = (state, id, parent, box) => {
  const record = {
    type: 'window',
    id,
    owner: 2,
    parent,
    children: [],
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    borderWidth: box.borderWidth ?? 0,
    depth: 24,
    class: 1,
    mapped: true,
    attributes: {
      eventMasks: new Map([[2, EVENT_MASK.ButtonPress | EVENT_MASK.ButtonRelease | EVENT_MASK.PointerMotion]]),
    },
  }
  state.resources.set(id, record)
  state.resources.get(parent).children.push(id)
  return record
}

const setup = (box) => {
  const state = create_state({ width: 800, height: 600 })
  const holder = client()
  state.clients = [holder]
  window_record(state, 0x300001, state.screen.root, box)
  state.input.pointer.x = box.x + (box.borderWidth ?? 0) + 10
  state.input.pointer.y = box.y + (box.borderWidth ?? 0) + 20
  return { state, holder }
}

const pointer_event = (bytes) => ({
  rootX: view_of(bytes).getInt16(20, true),
  rootY: view_of(bytes).getInt16(22, true),
  eventX: view_of(bytes).getInt16(24, true),
  eventY: view_of(bytes).getInt16(26, true),
})

await test('a click on a floating window reports window-relative coordinates', () => {
  const { state, holder } = setup({ x: 300, y: 200, width: 120, height: 80, borderWidth: 1 })
  button(state, 1, true)
  assert.equal(holder.out.length, 1, 'the press reaches the window')
  assert.deepEqual(pointer_event(holder.out[0]), { rootX: 311, rootY: 221, eventX: 10, eventY: 20 })
  button(state, 1, false)
  assert.deepEqual(pointer_event(holder.out[1]), { rootX: 311, rootY: 221, eventX: 10, eventY: 20 })
})

await test('motion over a floating window reports window-relative coordinates', () => {
  const { state, holder } = setup({ x: 40, y: 30, width: 120, height: 80 })
  motion(state, 45, 35)
  assert.equal(holder.out.length, 1, 'the motion reaches the window')
  assert.deepEqual(pointer_event(holder.out[0]), { rootX: 45, rootY: 35, eventX: 5, eventY: 5 })
})
