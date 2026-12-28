// mesh-capture — GetImage payload conversion, damage rect coalescing and the
// direct-scanout guard, kept pure over a fake X connection.

import { assert, test } from 'test:runner'
import { concat, u32 } from 'rt:x11/wire.js'
import {
  bounding_rect,
  capture_full,
  capture_rects,
  coalesce_rects,
  convert_image_bytes,
  create_damage,
  damage_rect,
  destroy_damage,
  DIRECT_SCANOUT_PROPERTY,
  guard_direct_scanout,
  normalize_rect,
  read_image,
  subtract_damage,
} from '../src/mesh/capture.js'

const GET_IMAGE = 73
const CHANGE_PROPERTY = 18
const fake_error = (message) => new Error(message)

const image_reply = (width, height, pixel, depth = 24) => {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4
      data.set(pixel(x, y), at)
    }
  }
  const header = new Uint8Array(32)
  header[0] = 1
  header[1] = depth
  header.set(u32(data.length / 4), 4)
  header.set(u32(0x21), 8)
  return concat([header, data])
}

const fake_connection = ({ reply = null, fail_roundtrip = null, fail_send = null } = {}) => {
  const sent = []
  const roundtrips = []
  return {
    sent,
    roundtrips,
    image_byte_order: 0,
    async send(packet) {
      if (fail_send !== null) throw fail_send
      sent.push(packet)
      return packet.length
    },
    async roundtrip(packet) {
      roundtrips.push(packet)
      if (fail_roundtrip !== null) throw fail_roundtrip
      return reply instanceof Function ? reply(packet) : reply
    },
  }
}

await test('rect helpers clamp, merge and collapse dense damage', () => {
  assert.deepEqual(normalize_rect({ x: -2, y: 3, w: 10, h: 20 }, 5, 10), { x: 0, y: 3, w: 5, h: 7 })
  assert.equal(normalize_rect({ x: 9, y: 9, w: 2, h: 2 }, 5, 5), null)
  assert.equal(normalize_rect({ x: 0, y: 0, width: 1, height: 2 }, 5, 5).h, 2)
  assert.deepEqual(bounding_rect([{ x: 1, y: 1, w: 2, h: 2 }, { x: 5, y: 4, w: 2, h: 2 }]), { x: 1, y: 1, w: 6, h: 5 })
  assert.equal(bounding_rect([]), null)
  assert.deepEqual(
    coalesce_rects(
      [
        { x: 0, y: 0, w: 4, h: 4 },
        { x: 4, y: 0, w: 4, h: 4 },
        { x: 0, y: 4, w: 4, h: 4 },
      ],
      10,
      10,
    ),
    [{ x: 0, y: 0, w: 8, h: 8 }],
  )
  const many = Array.from({ length: 12 }, (_, index) => ({ x: index * 2, y: index * 2, w: 1, h: 1 }))
  assert.equal(coalesce_rects(many, 100, 100).length, 1, 'a dense set collapses to one bounding rect')
  assert.deepEqual(coalesce_rects([{ x: 0, y: 0, w: 0, h: 4 }], 10, 10), [])
})

await test('image bytes convert to BGRA for both server byte orders', () => {
  const little = Uint8Array.from([1, 2, 3, 0, 4, 5, 6, 0])
  assert.deepEqual([...convert_image_bytes(little, 2, 1, { byte_order: 0, depth: 24 })], [1, 2, 3, 0xff, 4, 5, 6, 0xff])
  const alpha = Uint8Array.from([1, 2, 3, 4])
  assert.deepEqual([...convert_image_bytes(alpha, 1, 1, { byte_order: 0, depth: 32 })], [1, 2, 3, 4])
  const big = Uint8Array.from([0, 10, 20, 30, 0, 40, 50, 60])
  assert.deepEqual([...convert_image_bytes(big, 2, 1, { byte_order: 1, depth: 24 })], [
    30,
    20,
    10,
    0xff,
    60,
    50,
    40,
    0xff,
  ])
  const big_alpha = Uint8Array.from([9, 10, 20, 30])
  assert.deepEqual([...convert_image_bytes(big_alpha, 1, 1, { byte_order: 1, depth: 32 })], [30, 20, 10, 9])
  const short = convert_image_bytes(new Uint8Array(4), 2, 1)
  assert.ok(short instanceof Error)
  assert.ok(short.message.includes('truncated'))
})

await test('read_image writes GetImage fields and returns converted pixels', async () => {
  const reply = image_reply(2, 1, (x, y) => [10 + x, 20 + y, 30, 0])
  const connection = fake_connection({ reply })
  const image = await read_image(connection, 0x400001, { x: 2, y: 3, w: 2, h: 1 })
  assert.ok(!(image instanceof Error))
  assert.deepEqual([...image.bytes], [10, 20, 30, 0xff, 11, 20, 30, 0xff])
  const packet = connection.roundtrips[0]
  assert.equal(packet[0], GET_IMAGE)
  assert.equal(packet[1], 2, 'ZPixmap format')
  assert.equal(new DataView(packet.buffer).getUint32(4, true), 0x400001)
  assert.equal(new DataView(packet.buffer).getInt16(8, true), 2, 'x')
  assert.equal(new DataView(packet.buffer).getInt16(10, true), 3, 'y')
  assert.equal(new DataView(packet.buffer).getUint16(12, true), 2, 'width')
  assert.equal(new DataView(packet.buffer).getUint16(14, true), 1, 'height')
  assert.equal(new DataView(packet.buffer).getUint32(16, true), 0xffffffff, 'plane mask')
})

await test('read_image reports empty rects, bad replies and transport failures as values', async () => {
  const empty = await read_image(fake_connection(), 1, { x: 0, y: 0, w: 0, h: 1 })
  assert.ok(empty instanceof Error)
  const bad = await read_image(fake_connection({ reply: new Uint8Array(32) }), 1, { x: 0, y: 0, w: 1, h: 1 })
  assert.ok(bad instanceof Error)
  const failed = await read_image(fake_connection({ fail_roundtrip: fake_error('closed') }), 1, {
    x: 0,
    y: 0,
    w: 1,
    h: 1,
  })
  assert.ok(failed instanceof Error)
  assert.ok(failed.message.includes('closed'))
})

await test('capture_rects concatenates damaged rows in order and capture_full marks full', async () => {
  const connection = fake_connection({
    reply: (packet) => {
      const width = new DataView(packet.buffer).getUint16(12, true)
      const height = new DataView(packet.buffer).getUint16(14, true)
      return image_reply(width, height, (x, y) => [1 + x, 2 + y, 3, 0])
    },
  })
  const captured = await capture_rects(connection, 0x400001, [
    { x: 0, y: 0, w: 2, h: 1 },
    { x: 2, y: 0, w: 1, h: 1 },
  ], { width: 4, height: 2 })
  assert.ok(!(captured instanceof Error))
  assert.deepEqual(captured.rects, [{ x: 0, y: 0, w: 2, h: 1 }, { x: 2, y: 0, w: 1, h: 1 }])
  assert.equal(captured.payload.length, 12)
  assert.deepEqual([...captured.payload], [1, 2, 3, 0xff, 2, 2, 3, 0xff, 1, 2, 3, 0xff])
  assert.equal(connection.roundtrips.length, 2)

  const full = await capture_full(connection, 0x400001, { width: 1, height: 1 })
  assert.ok(!(full instanceof Error))
  assert.equal(full.full, true)
  assert.equal(full.payload.length, 4)
  const none = await capture_rects(connection, 0x400001, [{ x: 10, y: 10, w: 1, h: 1 }], { width: 2, height: 2 })
  assert.ok(none instanceof Error)
  assert.ok(none.message.includes('no damage'))
})

await test('damage requests use the extension opcodes and guard writes the bypass property', async () => {
  const connection = fake_connection()
  const created = await create_damage(connection, 130, { damage: 0x4d0001, drawable: 0x400001, level: 0 })
  assert.ok(created.ok)
  const subtracted = await subtract_damage(connection, 130, 0x4d0001)
  assert.ok(subtracted.ok)
  const destroyed = await destroy_damage(connection, 130, 0x4d0001)
  assert.ok(destroyed.ok)
  const packets = connection.sent
  assert.equal(packets[0][0], 130)
  assert.equal(packets[0][1], 1, 'DamageCreate')
  assert.equal(new DataView(packets[0].buffer).getUint32(4, true), 0x4d0001)
  assert.equal(new DataView(packets[0].buffer).getUint32(8, true), 0x400001)
  assert.equal(packets[1][1], 3, 'DamageSubtract')
  assert.equal(packets[2][1], 2, 'DamageDestroy')

  const atoms = { [DIRECT_SCANOUT_PROPERTY]: 0x99, CARDINAL: 0x98 }
  const guarded = await guard_direct_scanout(connection, atoms, 0x400001)
  assert.equal(guarded.guarded, true)
  const property = connection.sent.at(-1)
  assert.equal(property[0], CHANGE_PROPERTY)
  assert.equal(new DataView(property.buffer).getUint32(4, true), 0x400001)
  assert.equal(new DataView(property.buffer).getUint32(8, true), 0x99)
  assert.equal(new DataView(property.buffer).getUint32(12, true), 0x98)
  assert.equal(property[16], 32, 'CARD32 format')
  assert.equal(new DataView(property.buffer).getUint32(20, true), 1, 'one value')
  assert.equal(new DataView(property.buffer).getUint32(24, true), 1, 'do not bypass the compositor')
  const missing = await guard_direct_scanout(connection, {}, 0x400001)
  assert.equal(missing.guarded, false)
  assert.ok(missing.ok === false)
})

await test('damage requests report send failures and damage_rect reads the notify rect', async () => {
  const failed = fake_connection({ fail_send: fake_error('gone') })
  const created = await create_damage(failed, 130, { damage: 1, drawable: 2 })
  assert.ok(created instanceof Error)
  assert.equal(await create_damage(failed, 0, { damage: 1, drawable: 2 }), null)
  assert.ok((await destroy_damage(failed, 130, 1)) instanceof Error)
  assert.ok((await subtract_damage(failed, 130, 1)) instanceof Error)
  assert.deepEqual(damage_rect({ rect: { x: 1, y: 2, w: 3, h: 4 } }), { x: 1, y: 2, w: 3, h: 4 })
  assert.deepEqual(damage_rect({ area: { x: 5, y: 6, width: 7, height: 8 } }), { x: 5, y: 6, w: 7, h: 8 })
  assert.equal(damage_rect(null), null)
})
