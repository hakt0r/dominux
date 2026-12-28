// audio pstream — descriptor/frame golden bytes, buffering, fragmentation, fd metadata.

import { assert, test } from 'test:runner'
import {
  FRAME_FLAG_SHMDATA,
  FRAME_FLAG_SHMDATA_MEMFD_BLOCK,
  FRAME_FLAG_SHMRELEASE,
  FRAME_FLAG_SHMREVOKE,
  FRAME_FLAG_SHMWRITABLE,
  FRAME_SIZE_MAX,
  MAX_ANCILLARY_FDS,
  PSTREAM_CHANNEL_PACKET,
  SEEK_ABSOLUTE,
} from '../src/audio/pulse/constants.js'
import {
  create_reader,
  create_writer,
  decode_descriptor,
  decode_frame,
  encode_descriptor,
  encode_frame,
  packet_frame,
} from '../src/audio/pulse/pstream.js'

const TO_HEX = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join(' ')
const BYTES = (values) => Uint8Array.from(values)
const concat = (...parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

test('descriptor encodes five big-endian words', () => {
  const bytes = encode_descriptor({ length: 3, channel: 2, offset: 0x100000002, flags: SEEK_ABSOLUTE })
  assert.equal(TO_HEX(bytes), '00 00 00 03 00 00 00 02 00 00 00 01 00 00 00 02 00 00 00 01')
  const decoded = decode_descriptor(bytes)
  assert.ok(decoded.ok)
  assert.deepEqual(decoded.value, { length: 3, channel: 2, offset: 0x100000002, flags: 1 })
  assert.equal(decoded.next, 20)
})

test('descriptor offsets are signed 64-bit and partial prefixes are reported', () => {
  const negative = encode_descriptor({ length: 1, channel: 0, offset: -1, flags: 0 })
  assert.equal(TO_HEX(negative), '00 00 00 01 00 00 00 00 ff ff ff ff ff ff ff ff 00 00 00 00')
  assert.equal(decode_descriptor(negative).value.offset, -1)
  const big = encode_descriptor({ length: 1, channel: 0, offset: -9007199254740993n, flags: 0 })
  assert.equal(decode_descriptor(big).value.offset, -9007199254740993n)
  for (let length = 0; length < 20; length += 1) {
    const result = decode_descriptor(negative.slice(0, length))
    assert.equal(result.ok, false)
    assert.equal(result.partial, true)
  }
  assert.ok(decode_descriptor(negative, 99).error instanceof Error)
  assert.ok(decode_descriptor('nope').error instanceof Error)
})

test('descriptor limits and flag combinations are validated', () => {
  const bad = [
    { length: 0, channel: PSTREAM_CHANNEL_PACKET, flags: 0 },
    { length: FRAME_SIZE_MAX + 1, channel: 0, flags: 0 },
    { length: 1, channel: 0, flags: 4 },
    { length: 1, channel: 0, flags: FRAME_FLAG_SHMWRITABLE },
    { length: 4, channel: 0, flags: FRAME_FLAG_SHMDATA },
    { length: 16, channel: 0, flags: FRAME_FLAG_SHMDATA_MEMFD_BLOCK },
    { length: 1, channel: PSTREAM_CHANNEL_PACKET, flags: 1 },
    { length: 1, channel: -1, flags: 0 },
  ]
  for (const descriptor of bad) assert.ok(encode_descriptor(descriptor) instanceof Error)
  const shm = { length: 16, channel: 0, flags: (FRAME_FLAG_SHMDATA | FRAME_FLAG_SHMDATA_MEMFD_BLOCK) >>> 0 }
  assert.ok(!(encode_descriptor(shm) instanceof Error))
})

test('packet frames frame a control payload with channel 0xffffffff', () => {
  const payload = BYTES([0xde, 0xad, 0xbe, 0xef])
  const frame = packet_frame(payload)
  assert.ok(!(frame instanceof Error))
  assert.equal(frame.channel, PSTREAM_CHANNEL_PACKET)
  const bytes = encode_frame(frame)
  assert.equal(
    TO_HEX(bytes),
    '00 00 00 04 ff ff ff ff 00 00 00 00 00 00 00 00 00 00 00 00 de ad be ef',
  )
  const decoded = decode_frame(bytes)
  assert.ok(decoded.ok)
  assert.equal(decoded.value.kind, 'packet')
  assert.equal(decoded.value.channel, PSTREAM_CHANNEL_PACKET)
  assert.equal(decoded.value.offset, 0)
  assert.deepEqual(decoded.value.payload, payload)
  assert.equal(decoded.next, 24)
})

test('memblock and shm frames preserve channel, offset and flags', () => {
  const memblock = {
    channel: 2,
    offset: 0x100000002,
    flags: SEEK_ABSOLUTE,
    payload: BYTES([1, 2, 3]),
  }
  const memblock_bytes = encode_frame(memblock)
  assert.equal(
    TO_HEX(memblock_bytes),
    '00 00 00 03 00 00 00 02 00 00 00 01 00 00 00 02 00 00 00 01 01 02 03',
  )
  const decoded_memblock = decode_frame(memblock_bytes)
  assert.equal(decoded_memblock.value.kind, 'memblock')
  assert.deepEqual(decoded_memblock.value.payload, memblock.payload)
  assert.equal(decoded_memblock.value.offset, 0x100000002)

  const shm_info = Uint8Array.from({ length: 16 }, (_, index) => index)
  const shm_flags = (FRAME_FLAG_SHMDATA | FRAME_FLAG_SHMWRITABLE) >>> 0
  const shm_frame = { channel: 0, offset: 0, flags: shm_flags, payload: shm_info }
  const shm_bytes = encode_frame(shm_frame)
  assert.ok(!(shm_bytes instanceof Error), shm_bytes?.message)
  assert.deepEqual(decode_frame(shm_bytes).value.payload, shm_info)
  assert.equal(decode_frame(shm_bytes).value.flags, shm_flags)
})

test('shm release and revoke frames carry a block id in offset_hi', () => {
  const release = encode_frame({
    channel: PSTREAM_CHANNEL_PACKET,
    offset: 0,
    flags: FRAME_FLAG_SHMRELEASE,
    block_id: 0x11223344,
    payload: new Uint8Array(0),
  })
  assert.equal(
    TO_HEX(release),
    '00 00 00 00 ff ff ff ff 11 22 33 44 00 00 00 00 40 00 00 00',
  )
  const decoded = decode_frame(release)
  assert.equal(decoded.value.kind, 'shm_release')
  assert.equal(decoded.value.block_id, 0x11223344)
  assert.equal(decoded.value.payload.length, 0)

  const revoke = encode_frame({
    channel: PSTREAM_CHANNEL_PACKET,
    offset: 0,
    flags: FRAME_FLAG_SHMREVOKE,
    block_id: 7,
    payload: new Uint8Array(0),
  })
  assert.equal(decode_frame(revoke).value.kind, 'shm_revoke')
  assert.equal(decode_frame(revoke).value.block_id, 7)
  assert.ok(
    encode_frame({
      channel: PSTREAM_CHANNEL_PACKET,
      flags: FRAME_FLAG_SHMRELEASE,
      block_id: 1,
      payload: BYTES([1]),
    }) instanceof Error,
  )
})

test('frame decode reports partial payloads and malformed flags', () => {
  const bytes = encode_frame(packet_frame(BYTES([1, 2, 3, 4, 5])))
  for (let length = 0; length < bytes.length; length += 1) {
    const result = decode_frame(bytes.slice(0, length))
    assert.equal(result.ok, false)
    assert.equal(result.partial, true, `cut at ${length}: ${result.error?.message}`)
  }
  const packet_with_flags = bytes.slice()
  packet_with_flags[19] = 1
  assert.ok(decode_frame(packet_with_flags).error instanceof Error)
  const zero_length = bytes.slice()
  zero_length[0] = 0
  zero_length[1] = 0
  zero_length[2] = 0
  zero_length[3] = 0
  assert.ok(decode_frame(zero_length).error instanceof Error)
})

test('buffered reader reassembles one byte at a time', () => {
  const reader = create_reader()
  const payload = BYTES([9, 8, 7, 6])
  const bytes = encode_frame(packet_frame(payload))
  for (let index = 0; index < bytes.length; index += 1) {
    assert.equal(reader.feed(bytes.slice(index, index + 1)), null)
    const result = reader.next()
    if (index < bytes.length - 1) {
      assert.equal(result.ok, false)
      assert.equal(result.partial, true)
    } else {
      assert.ok(result.ok)
      assert.deepEqual(result.value.payload, payload)
      assert.equal(result.next, bytes.length)
    }
  }
  assert.equal(reader.pending_bytes(), 0)
  assert.equal(reader.next().partial, true)
})

test('buffered reader yields multiple frames in order and stops on partial', () => {
  const reader = create_reader()
  const first = encode_frame(packet_frame(BYTES([1])))
  const second = encode_frame(packet_frame(BYTES([2, 3])))
  const partial = encode_frame(packet_frame(BYTES([4, 5])))
  assert.equal(reader.feed(concat(first, second, partial.slice(0, 10))), null)
  assert.deepEqual(reader.next().value.payload, BYTES([1]))
  assert.deepEqual(reader.next().value.payload, BYTES([2, 3]))
  const tail = reader.next()
  assert.equal(tail.ok, false)
  assert.equal(tail.partial, true)
  assert.equal(reader.feed(partial.slice(10)), null)
  assert.deepEqual(reader.next().value.payload, BYTES([4, 5]))
  assert.equal(reader.pending_bytes(), 0)
})

test('fd metadata is attached to the frame starting in that read chunk', () => {
  const reader = create_reader()
  const first = encode_frame(packet_frame(BYTES([1])))
  const second = encode_frame(packet_frame(BYTES([2])))
  const third = encode_frame(packet_frame(BYTES([3])))
  assert.equal(reader.feed(first.slice(0, 5), [3]), null)
  assert.equal(reader.next().partial, true)
  assert.equal(reader.feed(first.slice(5)), null)
  assert.deepEqual(reader.next().value.fds, [3])
  assert.equal(reader.feed(concat(second, third), []), null)
  assert.deepEqual(reader.next().value.fds, [])
  assert.equal(reader.feed(new Uint8Array(0)), null)
  assert.deepEqual(reader.next().value.fds, [])

  const other = create_reader()
  assert.equal(other.feed(second, [7, 8]), null)
  assert.deepEqual(other.next().value.fds, [7, 8])
})

test('reader rejects invalid feeds and too many ancillary fds', () => {
  const reader = create_reader()
  assert.ok(reader.feed('not bytes') instanceof Error)
  assert.ok(reader.feed(BYTES([1]), [1, 2, 3]) instanceof Error)
  assert.ok(reader.feed(BYTES([1]), [-1]) instanceof Error)
  const crowded = create_reader()
  for (let index = 0; index <= MAX_ANCILLARY_FDS; index += 1) {
    assert.equal(crowded.feed(new Uint8Array(0), [index]), null)
  }
  assert.equal(crowded.feed(encode_frame(packet_frame(BYTES([1])))), null)
  assert.ok(crowded.next().error instanceof Error)
})

test('buffered writer drains by limit and keeps fd offsets', () => {
  const writer = create_writer()
  const first = packet_frame(BYTES([1, 2, 3, 4]))
  const second = packet_frame(BYTES([5, 6, 7, 8]))
  assert.equal(writer.write_packet(first.payload, { fds: [5] }), null)
  assert.equal(writer.write_frame({ ...second, fds: [9] }), null)
  const total = 2 * (20 + 4)
  assert.equal(writer.pending_bytes(), total)
  const part = writer.drain(10)
  assert.ok(!(part instanceof Error))
  assert.equal(part.bytes.length, 10)
  assert.deepEqual(part.ancillaries, [{ offset: 0, fds: [5] }])
  const middle = writer.drain(20)
  assert.equal(middle.bytes.length, 20)
  assert.deepEqual(middle.ancillaries, [{ offset: 14, fds: [9] }])
  const rest = writer.drain()
  assert.equal(rest.bytes.length, total - 30)
  assert.deepEqual(rest.ancillaries, [])
  assert.equal(writer.pending_bytes(), 0)
  assert.deepEqual(writer.drain(), { bytes: new Uint8Array(0), ancillaries: [] })
})

test('writer round-trips through reader and rejects bad frames', () => {
  const writer = create_writer()
  assert.ok(writer.write_packet(new Uint8Array(0)) instanceof Error)
  assert.ok(writer.write_packet(BYTES([1]), { fds: [1, 2, 3] }) instanceof Error)
  assert.ok(writer.write_frame({ channel: 0, payload: 'bad' }) instanceof Error)
  assert.ok(writer.drain(-1) instanceof Error)
  assert.equal(writer.write_packet(BYTES([1, 2]), { fds: [4] }), null)
  const output = writer.drain()
  const reader = create_reader()
  assert.equal(reader.feed(output.bytes, output.ancillaries[0].fds), null)
  const frame = reader.next()
  assert.ok(frame.ok)
  assert.deepEqual(frame.value.payload, BYTES([1, 2]))
  assert.deepEqual(frame.value.fds, [4])
})
