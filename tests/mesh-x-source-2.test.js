// mesh-x-source — window metadata extraction through x-windows and the
// DAMAGE/GetImage frame path through source-x, over an injectable X server.

import { assert, test } from 'test:runner'
import { i16, parse_event, u16, u32 } from 'rt:x11/wire.js'
import { create_source, create_x_source } from '../src/mesh/source.js'
import {
  CLIENT_LIST,
  DAMAGE_FIRST_EVENT,
  DAMAGE_MAJOR,
  EXTRA,
  GET_IMAGE,
  make_fake_x,
  POPUP,
  ROOT,
  setup_window_meta,
  UNMAPPED,
} from './mesh-x-source-helpers.js'

await test('x source subscribes with a guard, captures damage frames and reports errors as values', async () => {
  const connection = make_fake_x()
  setup_window_meta(connection)
  const source = create_source({ connection, host: 'desktop-a', display: ':1' })
  assert.equal(source.direct_scanout_guard, true)
  assert.ok(!(source.x_source instanceof Error))
  const windows = await source.list_windows()
  assert.equal(windows.length, 3)
  assert.equal(await source.can_subscribe('desktop-a/1/0x400001'), true)
  assert.equal(await source.can_subscribe('desktop-a/1/0x999999'), false)

  const frames = []
  const subscribed = await source.subscribe({
    window: 'desktop-a/1/0x400001',
    peer: 'laptop',
    send_frame: (frame) => {
      frames.push(frame)
      return { ok: true, sent: true }
    },
  })
  assert.ok(subscribed.ok, JSON.stringify(subscribed.errors))
  assert.equal(subscribed.meta.title, 'Terminal')
  assert.equal(subscribed.frame.metadata.full, true)
  assert.deepEqual(subscribed.frame.metadata.rects, [{ x: 0, y: 0, w: 100, h: 80 }])
  assert.equal(subscribed.frame.payload.length, 100 * 80 * 4)
  assert.equal(subscribed.frame.payload[0], 0, 'captured x byte')
  assert.equal(subscribed.frame.payload[1], 0, 'captured y byte')
  assert.equal(subscribed.frame.payload[2], 7, 'captured blue byte')
  assert.equal(subscribed.frame.payload[3], 0xff, 'alpha normalized for depth 24')
  assert.equal(subscribed.direct_scanout_guard, true)
  const bypass = connection.changed.find((entry) => entry.name === '_NET_WM_BYPASS_COMPOSITOR')
  assert.ok(bypass !== undefined, 'the direct-scanout guard property was written')
  assert.deepEqual(bypass.values, [1])
  assert.equal(connection.damages.size, 1)
  const damage_id = [...connection.damages.keys()][0]
  assert.equal(source.is_subscribed('desktop-a/1/0x400001', 'laptop'), true)

  const damage_packet = new Uint8Array(32)
  damage_packet[0] = DAMAGE_FIRST_EVENT
  damage_packet[1] = 2
  damage_packet.set(u32(CLIENT_LIST), 4)
  damage_packet.set(u32(damage_id), 8)
  damage_packet.set(i16(5), 16)
  damage_packet.set(i16(6), 18)
  damage_packet.set(u16(4), 20)
  damage_packet.set(u16(3), 22)
  const parsed = parse_event(damage_packet, { damage_first_event: DAMAGE_FIRST_EVENT })
  assert.equal(parsed.kind, 'damage')
  assert.deepEqual(parsed.rect, { x: 5, y: 6, w: 4, h: 3 })
  connection.pumped.push(damage_packet)
  const pumped = await source.pump({})
  assert.ok(pumped.ok, JSON.stringify(pumped.errors))
  assert.equal(pumped.frames.length, 1)
  assert.equal(pumped.frames[0].metadata.full, false)
  assert.equal(pumped.frames[0].metadata.serial, 2)
  assert.deepEqual(pumped.frames[0].metadata.rects, [{ x: 5, y: 6, w: 4, h: 3 }])
  assert.equal(pumped.frames[0].payload.length, 4 * 3 * 4)
  assert.equal(pumped.frames[0].payload[0], 5)
  assert.equal(pumped.frames[0].payload[1], 6)
  assert.equal(frames.length, 1)
  assert.equal(
    connection.sent.some((packet) => packet[0] === DAMAGE_MAJOR && packet[1] === 3),
    true,
    'subtract after capture',
  )

  const events = []
  source.on('window', (event) => events.push(event))
  const unmap_packet = new Uint8Array(32)
  unmap_packet[0] = 18
  unmap_packet.set(u32(ROOT), 4)
  unmap_packet.set(u32(CLIENT_LIST), 8)
  connection.pumped.push(unmap_packet)
  await source.pump({})
  assert.deepEqual(events.map((event) => event.action), ['remove'])
  assert.equal(connection.damages.size, 0, 'damage is destroyed with the window')

  await source.unsubscribe({ window: 'desktop-a/1/0x400001', peer: 'laptop' })
  assert.equal(source.is_subscribed('desktop-a/1/0x400001'), false)
})

await test('x source subscribe fails cleanly when capture fails and skips the guard when disabled', async () => {
  const connection = make_fake_x()
  setup_window_meta(connection)
  const source = create_x_source({ connection, host: 'desktop-a', display: ':1' })
  const original = connection.roundtrip
  connection.roundtrip = async (packet) => (packet[0] === GET_IMAGE ? null : original(packet))
  const failed = await source.subscribe({ window: 'desktop-a/1/0x400001', peer: 'laptop' })
  assert.equal(failed.ok, false)
  assert.equal(source.records().length, 0)
  assert.equal(connection.damages.size, 0, 'no damage object outlives a failed subscribe')

  const unguarded = make_fake_x()
  setup_window_meta(unguarded)
  const source_plain = create_source({
    connection: unguarded,
    host: 'desktop-a',
    display: ':1',
    guard_direct_scanout: false,
  })
  assert.equal(source_plain.direct_scanout_guard, false)
  const result = await source_plain.subscribe({ window: 'desktop-a/1/0x400001', peer: 'laptop' })
  assert.ok(result.ok)
  assert.equal(unguarded.changed.some((entry) => entry.name === '_NET_WM_BYPASS_COMPOSITOR'), false)
})

await test('x source emits a window add when the root client list changes', async () => {
  const connection = make_fake_x()
  setup_window_meta(connection)
  const source = create_x_source({ connection, host: 'desktop-a', display: ':1' })
  await source.list_windows()
  const events = []
  source.on('window', (event) => events.push(event))
  connection.add_window(0x400010, { x: 0, y: 0, width: 20, height: 10 })
  connection.set_text(0x400010, 'WM_NAME', 'STRING', 'New')
  connection.set_u32(ROOT, '_NET_CLIENT_LIST', 'WINDOW', [CLIENT_LIST, POPUP, UNMAPPED, 0x400010])
  connection.set_children([CLIENT_LIST, POPUP, UNMAPPED, EXTRA, 0x400010])
  const property_event = new Uint8Array(32)
  property_event[0] = 28
  property_event.set(u32(ROOT), 4)
  connection.pumped.push(property_event)
  await source.pump({})
  assert.ok(events.some((event) => event.action === 'add' && event.window === 'desktop-a/1/0x400010'))
  assert.equal(events.some((event) => event.action === 'remove' && event.window.startsWith('desktop-a/1/0x7b')), false)
})
