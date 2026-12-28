// cursor-anim — RENDER CreateAnimCursor snapshots every frame at creation and
// cycles them on each frame's delay, honouring serial, refresh and hide/show.

import { assert, test } from 'test:runner'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { RENDER } from 'rt:x11/server/protocol/render.js'
import { apply_cursor, refresh_cursor } from 'rt:x11/server/core/cursor.js'
import { named_body, open_client, request, send, u16, u32 } from './wire.js'

const render_major = (state, client) =>
  send(state, client, request(CORE.QueryExtension, 0, named_body('RENDER'))).bytes[9]

const make_pixmap = (state, client, id, gc, bytes) => {
  const root = state.screen.root
  send(state, client, request(CORE.CreatePixmap, 32, [...u32(id), ...u32(root), ...u16(2), ...u16(1)]))
  send(state, client, request(CORE.CreateGC, 0, [...u32(gc), ...u32(id), ...u32(0)]))
  send(
    state,
    client,
    request(CORE.PutImage, 2, [
      ...u32(id),
      ...u32(gc),
      ...u16(2),
      ...u16(1),
      ...u16(0),
      ...u16(0),
      0,
      32,
      ...u16(0),
      ...bytes,
    ]),
  )
}

const make_cursor = (state, client, cursor_id, pixmap_id, hotspot_x = 0) => {
  const fore = { red: 0xffff, green: 0, blue: 0 }
  const back = { red: 0, green: 0, blue: 0xffff }
  send(
    state,
    client,
    request(CORE.CreateCursor, 0, [
      ...u32(cursor_id),
      ...u32(pixmap_id),
      ...u32(0),
      ...u16(fore.red),
      ...u16(fore.green),
      ...u16(fore.blue),
      ...u16(back.red),
      ...u16(back.green),
      ...u16(back.blue),
      ...u16(hotspot_x),
      ...u16(0),
    ]),
  )
}

const fake_clock = () => {
  const queue = []
  const clock = {
    queue,
    setTimeout: (fn, ms) => {
      const entry = { fn, ms, cleared: false, ran: false }
      queue.push(entry)
      return entry
    },
    clearTimeout: (entry) => {
      if (entry !== null && entry !== undefined) entry.cleared = true
    },
    active: () => queue.filter((entry) => !entry.cleared && !entry.ran),
    run: async (ms) => {
      const entry = clock.active()[0]
      assert.ok(entry !== undefined, 'a timer is pending')
      assert.equal(entry.ms, ms, 'the timer uses the current frame delay')
      entry.ran = true
      return await entry.fn()
    },
  }
  return clock
}

const setup = () => {
  const opened = open_client()
  opened.state.backend = { headless: true, display: { poll_fds: [] } }
  opened.state.input.pointer = { x: 20, y: 20 }
  return opened
}

const blue = [0, 0, 255, 255, 0, 0, 255, 255]
const green = [0, 255, 0, 255, 0, 255, 0, 255]

const anim_fixture = async () => {
  const { state, client } = setup()
  const major = render_major(state, client)
  const mode = state.screen.root
  const pixmap_a = client.base | 0x90
  const pixmap_b = client.base | 0x91
  const gc_a = client.base | 0x92
  const gc_b = client.base | 0x93
  const cursor_a = client.base | 0x94
  const cursor_b = client.base | 0x95
  const anim_id = client.base | 0x96
  make_pixmap(state, client, pixmap_a, gc_a, blue)
  make_pixmap(state, client, pixmap_b, gc_b, green)
  make_cursor(state, client, cursor_a, pixmap_a, 1)
  make_cursor(state, client, cursor_b, pixmap_b, 0)
  const reply = send(
    state,
    client,
    request(major, RENDER.CreateAnimCursor, [
      ...u32(anim_id),
      ...u32(cursor_a),
      ...u32(100),
      ...u32(cursor_b),
      ...u32(250),
    ]),
  )
  assert.equal(reply, null, 'CreateAnimCursor replies without an error')
  send(state, client, request(CORE.FreeCursor, 0, u32(cursor_a)))
  send(state, client, request(CORE.FreeCursor, 0, u32(cursor_b)))
  send(state, client, request(CORE.FreePixmap, 0, u32(pixmap_a)))
  send(state, client, request(CORE.FreePixmap, 0, u32(pixmap_b)))
  const anim = state.resources.get(anim_id)
  assert.ok(anim !== undefined, `the animated cursor resource exists on ${mode}`)
  assert.equal(anim.kind, 'anim')
  assert.equal(anim.frames.length, 2)
  await anim.snapshot
  assert.deepEqual([...anim.frames[0].record.pixels], blue, 'frame 0 keeps its snapshot after its source is freed')
  assert.deepEqual([...anim.frames[1].record.pixels], green, 'frame 1 keeps its snapshot after its source is freed')
  assert.equal(anim.frames[0].record.width, 2)
  assert.equal(anim.frames[1].record.hotspotX, 0)
  return { state, client, anim_id, anim }
}

await test('CreateAnimCursor cycles delayed frame snapshots and advances the serial', async () => {
  const { state, anim_id } = await anim_fixture()
  const clock = fake_clock()
  state.cursorClock = clock
  state.pointerCursor = anim_id
  await apply_cursor(state, state.resources.get(anim_id))
  assert.deepEqual([...state.cursorPixels], blue, 'frame 0 is shown first')
  const serial0 = state.cursorSerial
  assert.equal(clock.active().length, 1)
  assert.equal(clock.active()[0].ms, 100, 'the first timer waits frame 0 delay')
  await clock.run(100)
  assert.deepEqual([...state.cursorPixels], green, 'frame 1 follows after frame 0 delay')
  const serial1 = state.cursorSerial
  assert.ok(serial1 > serial0, 'the cursor serial advances on a frame change')
  assert.equal(state.cursor.width, 2)
  assert.equal(state.cursor.hotspotX, 0)
  assert.equal(clock.active().length, 1)
  assert.equal(clock.active()[0].ms, 250, 'the next timer waits frame 1 delay')
  await clock.run(250)
  assert.deepEqual([...state.cursorPixels], blue, 'the animation wraps back to frame 0')
  assert.ok(state.cursorSerial > serial1, 'the wrapped frame advances the serial again')
  assert.equal(clock.active()[0].ms, 100, 'the cycle restarts on frame 0 delay')
})

await test('hiding pauses frame changes and showing resumes them', async () => {
  const { state, anim_id } = await anim_fixture()
  const clock = fake_clock()
  state.cursorClock = clock
  state.pointerCursor = anim_id
  await apply_cursor(state, state.resources.get(anim_id))
  const serial = state.cursorSerial
  state.cursorHidden = true
  await clock.run(100)
  assert.deepEqual([...state.cursorPixels], blue, 'a hidden cursor stays on its frame')
  assert.equal(state.cursorSerial, serial, 'a hidden cursor does not advance its serial')
  assert.equal(clock.active()[0].ms, 100, 'the paused timer keeps the current delay')
  state.cursorHidden = false
  await clock.run(100)
  assert.deepEqual([...state.cursorPixels], green, 'showing resumes the animation')
})

await test('refresh reapplies the current frame and resets its timer', async () => {
  const { state, anim_id } = await anim_fixture()
  const clock = fake_clock()
  state.cursorClock = clock
  state.pointerCursor = anim_id
  await apply_cursor(state, state.resources.get(anim_id))
  await clock.run(100)
  assert.deepEqual([...state.cursorPixels], green)
  const old_timer = clock.active()[0]
  await refresh_cursor(state, anim_id)
  assert.deepEqual([...state.cursorPixels], green, 'refresh keeps the current frame')
  assert.equal(old_timer.cleared, true, 'the old frame timer is cancelled')
  assert.equal(clock.active().length, 1)
  assert.equal(clock.active()[0].ms, 250, 'the replacement timer uses the current frame delay')
})

await test('freeing an animated cursor cancels its timer', async () => {
  const { state, client, anim_id } = await anim_fixture()
  const clock = fake_clock()
  state.cursorClock = clock
  state.pointerCursor = anim_id
  await apply_cursor(state, state.resources.get(anim_id))
  assert.equal(clock.active().length, 1)
  send(state, client, request(CORE.FreeCursor, 0, u32(anim_id)))
  assert.equal(clock.active().length, 0, 'no timer survives the cursor resource')
})

await test('glyph frames cycle through the builtin shapes', async () => {
  const { state, client } = setup()
  const major = render_major(state, client)
  const first = client.base | 0xa0
  const second = client.base | 0xa1
  const anim_id = client.base | 0xa2
  state.resources.set(first, { type: 'cursor', kind: 'glyph', id: first, owner: client.id, sourceChar: 68 })
  state.resources.set(second, { type: 'cursor', kind: 'glyph', id: second, owner: client.id, sourceChar: 152 })
  const reply = send(
    state,
    client,
    request(major, RENDER.CreateAnimCursor, [
      ...u32(anim_id),
      ...u32(first),
      ...u32(50),
      ...u32(second),
      ...u32(75),
    ]),
  )
  assert.equal(reply, null)
  const clock = fake_clock()
  state.cursorClock = clock
  state.pointerCursor = anim_id
  const anim = state.resources.get(anim_id)
  await anim.snapshot
  await apply_cursor(state, anim)
  assert.equal(state.cursor.name, 'default', 'the first glyph shape is shown')
  const serial = state.cursorSerial
  await clock.run(50)
  assert.equal(state.cursor.name, 'text', 'the second glyph shape follows its delay')
  assert.ok(state.cursorSerial > serial, 'glyph frame changes advance the serial')
  send(state, client, request(CORE.FreeCursor, 0, u32(anim_id)))
  assert.equal(clock.active().length, 0)
})

await test('CreateAnimCursor rejects an unknown frame cursor', () => {
  const { state, client } = setup()
  const major = render_major(state, client)
  const anim_id = client.base | 0x97
  const reply = send(
    state,
    client,
    request(major, RENDER.CreateAnimCursor, [
      ...u32(anim_id),
      ...u32(client.base | 0x98),
      ...u32(100),
    ]),
  )
  assert.ok(reply !== null && reply.bytes.length > 0, 'the server returns a BadCursor error')
  assert.equal(state.resources.has(anim_id), false, 'the animated cursor is not installed')
})
