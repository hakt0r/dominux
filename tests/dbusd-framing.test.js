import { test, assert } from 'test:runner'
import { build_message, peek_header } from '../src/dbus/message.js'
import { create_framer } from '../src/dbusd/framing.js'

const concat = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const frame_call = (serial, member = 'Hi') =>
  build_message({ type: 'method_call', serial, path: '/a', member })

const frame_signal = (serial, payload) =>
  build_message({
    type: 'signal',
    serial,
    path: '/org/example',
    interface: 'org.example.Thing',
    member: 'Changed',
    signature: 's',
    body: [payload],
  })

const header_only = (bodyLength, max_length) => {
  const out = new Uint8Array(16)
  const view = new DataView(out.buffer)
  out[0] = 0x6c
  out[1] = 1
  out[3] = 1
  view.setUint32(4, bodyLength, true)
  view.setUint32(8, 1, true)
  view.setUint32(12, 0, true)
  return out
}

await test('a partial frame accumulates until the full message arrives', () => {
  const frame = frame_call(1)
  const framer = create_framer()
  for (const size of [1, 7, 7]) {
    const result = framer.push(frame.subarray(framer.pending, framer.pending + size))
    assert.equal(result.frames.length, 0)
    assert.equal(result.error, null)
  }
  assert.equal(framer.pending, 15)
  assert.equal(framer.peek(), null)
  const result = framer.push(frame.subarray(15))
  assert.equal(result.error, null)
  assert.equal(result.frames.length, 1)
  assert.deepEqual(result.frames[0], frame)
  assert.equal(framer.pending, 0)
  assert.equal(framer.peek(), null)
})

await test('peek reads the header before the body is buffered', () => {
  const frame = frame_signal(2, 'payload')
  const framer = create_framer()
  const result = framer.push(frame.subarray(0, 16))
  assert.equal(result.frames.length, 0)
  assert.equal(result.error, null)
  assert.equal(framer.pending, 16)
  const header = framer.peek()
  assert.ok(!(header instanceof Error), header?.message)
  assert.equal(header.totalLength, frame.length)
  assert.equal(header.type, 'signal')
  assert.equal(header.serial, 2)
  const rest = framer.push(frame.subarray(16, frame.length - 1))
  assert.equal(rest.frames.length, 0)
  const done = framer.push(frame.subarray(frame.length - 1))
  assert.equal(done.frames.length, 1)
  assert.deepEqual(done.frames[0], frame)
})

await test('coalesced frames split in order and keep a partial tail', () => {
  const first = frame_call(1, 'One')
  const second = frame_signal(2, 'two')
  const third = frame_call(3, 'Three')
  const stream = concat([first, second, third])
  const framer = create_framer()
  const split = first.length + second.length + 5
  const first_push = framer.push(stream.subarray(0, split))
  assert.equal(first_push.error, null)
  assert.equal(first_push.frames.length, 2)
  assert.deepEqual(first_push.frames[0], first)
  assert.deepEqual(first_push.frames[1], second)
  assert.equal(framer.pending, 5)
  const second_push = framer.push(stream.subarray(split))
  assert.equal(second_push.error, null)
  assert.equal(second_push.frames.length, 1)
  assert.deepEqual(second_push.frames[0], third)
  assert.equal(framer.pending, 0)
})

await test('an oversized header is rejected before its body arrives', () => {
  const framer = create_framer({ max_length: 100 })
  const result = framer.push(header_only(200))
  assert.equal(result.frames.length, 0)
  assert.ok(result.error instanceof Error)
  assert.match(result.error.message, /maximum/)
  assert.equal(framer.pending, 0)
  const again = framer.push(frame_call(1))
  assert.equal(again.frames.length, 0)
  assert.ok(again.error instanceof Error)
  assert.ok(framer.peek() instanceof Error)
})

await test('the limit accepts a frame at the boundary and rejects one byte less', () => {
  const frame = frame_call(5)
  const exact = create_framer({ max_length: frame.length })
  const accepted = exact.push(frame)
  assert.equal(accepted.error, null)
  assert.equal(accepted.frames.length, 1)
  const tight = create_framer({ max_length: frame.length - 1 })
  const rejected = tight.push(frame.subarray(0, 16))
  assert.ok(rejected.error instanceof Error)
  const clamped = create_framer({ max_length: 1 << 30 })
  const protocol = clamped.push(header_only(1 << 27))
  assert.ok(protocol.error instanceof Error)
})

await test('complete frames before an oversized header are returned with the error', () => {
  const good = frame_call(6)
  const framer = create_framer({ max_length: 100 })
  const result = framer.push(concat([good, header_only(200)]))
  assert.equal(result.frames.length, 1)
  assert.deepEqual(result.frames[0], good)
  assert.ok(result.error instanceof Error)
  assert.equal(framer.pending, 0)
})

await test('peek reports a malformed header once enough bytes arrive', () => {
  const framer = create_framer()
  const bad = header_only(0)
  bad[0] = 0x7a
  assert.equal(framer.peek(), null)
  const result = framer.push(bad)
  assert.equal(result.frames.length, 0)
  assert.ok(result.error instanceof Error)
  assert.equal(framer.pending, 0)
  assert.ok(peek_header(bad) instanceof Error)
})

await test('empty pushes and non-byte input are handled as values', () => {
  const framer = create_framer()
  const empty = framer.push(new Uint8Array(0))
  assert.equal(empty.frames.length, 0)
  assert.equal(empty.error, null)
  assert.equal(framer.pending, 0)
  const bad = framer.push('not bytes')
  assert.ok(bad.error instanceof Error)
  assert.equal(bad.frames.length, 0)
})
