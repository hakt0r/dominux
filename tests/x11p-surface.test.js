// x11p-surface — the memfd-backed CPU frame surface used by mesh: full and
// partial rect writes, payload validation, resizing and cleanup.

import { assert, test } from 'test:runner'
import { create_surface_bytes, write_frame } from '../src/x11p/surface-bytes.js'

const fake_shim = () => {
  const buffers = new Map()
  const mappings = new Map()
  const closed = []
  let next_fd = 10
  let next_pointer = 1_000_000
  const mapping_of = (at) => {
    for (const [base, entry] of mappings) {
      if (at >= base && at < base + entry.size) return { base, entry }
    }
    return null
  }
  return {
    buffers,
    mappings,
    closed,
    async memfd_create(name, size) {
      const fd = next_fd++
      buffers.set(fd, new Uint8Array(size))
      return fd
    },
    async mmap(size, prot, flags, fd) {
      const pointer = next_pointer
      next_pointer += size + 16
      mappings.set(pointer, { fd, size })
      return pointer
    },
    async munmap(pointer) {
      mappings.delete(pointer)
      return 0
    },
    async close(fd) {
      closed.push(fd)
      buffers.delete(fd)
      return 0
    },
    async ptr_offset(pointer, offset) {
      return pointer + offset
    },
    async write_bytes(at, bytes) {
      const found = mapping_of(at)
      if (found === null) return new Error('write outside a mapping')
      const buffer = buffers.get(found.entry.fd)
      buffer.set(bytes, at - found.base)
      return bytes.length
    },
    async read_bytes(pointer, length) {
      const entry = mappings.get(pointer)
      if (entry === undefined) throw new Error('read from an unmapped pointer')
      return buffers.get(entry.fd).slice(0, length)
    },
  }
}

const frame = (width, height, rects, payload) => ({
  width,
  height,
  rects,
  payload: Uint8Array.from(payload),
})

await test('a full frame writes the whole slot and exports its geometry', async () => {
  const shim = fake_shim()
  const surface = create_surface_bytes({ shim, slots: 2 })
  assert.equal(surface.width, 0)
  const payload = Array.from({ length: 4 * 2 * 4 }, (_, index) => index & 0xff)
  const written = await write_frame(surface, 0, frame(4, 2, [{ x: 0, y: 0, w: 4, h: 2 }], payload))
  assert.equal(written.ok, true)
  assert.equal(written.width, 4)
  assert.equal(written.height, 2)
  assert.equal(written.stride, 16)
  const exported = surface.export(0)
  assert.equal(exported.width, 4)
  assert.equal(exported.height, 2)
  assert.equal(exported.stride, 16)
  assert.equal(exported.top, 0)
  assert.deepEqual([...shim.buffers.get(exported.fd)], payload)
  assert.equal(surface.width, 4)
  assert.equal(surface.height, 2)
  assert.equal(surface.slots().length, 1)
})

await test('partial rects preserve the rest of the slot and accept width/height aliases', async () => {
  const shim = fake_shim()
  const surface = create_surface_bytes({ shim, width: 4, height: 2, slots: 1 })
  const base = Array.from({ length: 32 }, (_, index) => index & 0xff)
  assert.equal((await surface.write(0, frame(4, 2, [{ x: 0, y: 0, w: 4, h: 2 }], base))).ok, true)
  const patch = [9, 8, 7, 0xff, 6, 5, 4, 0xff]
  const partial = await surface.write(0, frame(4, 2, [{ x: 1, y: 1, width: 2, height: 1 }], patch))
  assert.equal(partial.ok, true)
  assert.equal(partial.bytes, 8)
  const exported = surface.export(0)
  const pixels = [...shim.buffers.get(exported.fd)]
  for (let index = 0; index < 16; index++) assert.equal(pixels[index], base[index], 'row 0 untouched')
  assert.deepEqual(pixels.slice(16, 20), [16, 17, 18, 19], 'row 1 left pixel untouched')
  assert.deepEqual(pixels.slice(20, 28), patch, 'the damaged rect is replaced')
  assert.deepEqual(pixels.slice(28, 32), [28, 29, 30, 31], 'row 1 right pixel untouched')
})

await test('surface writes reject invalid dimensions, rects, payloads and shim errors as values', async () => {
  const missing = await create_surface_bytes().write(
    0,
    frame(2, 2, [{ x: 0, y: 0, w: 2, h: 2 }], new Array(16).fill(0)),
  )
  assert.ok(missing instanceof Error)
  const shim = fake_shim()
  const surface = create_surface_bytes({ shim })
  assert.ok((await surface.write(0, frame(0, 2, [], []))) instanceof Error)
  const short = await surface.write(0, frame(2, 2, [{ x: 0, y: 0, w: 2, h: 2 }], [1, 2, 3]))
  assert.ok(short instanceof Error)
  assert.ok(short.message.includes('shorter'))
  const outside = await surface.write(0, frame(2, 2, [{ x: 1, y: 1, w: 2, h: 1 }], new Array(8).fill(0)))
  assert.ok(outside instanceof Error)
  assert.ok(outside.message.includes('outside'))
  assert.ok(surface.export(1) instanceof Error, 'an unwritten slot cannot be exported')

  const no_offset = fake_shim()
  delete no_offset.ptr_offset
  const no_offset_surface = create_surface_bytes({ shim: no_offset })
  assert.equal(
    (await no_offset_surface.write(0, frame(2, 1, [{ x: 0, y: 0, w: 2, h: 1 }], new Array(8).fill(1)))).ok,
    true,
  )
  const partial = await no_offset_surface.write(0, frame(2, 1, [{ x: 1, y: 0, w: 1, h: 1 }], [2, 3, 4, 5]))
  assert.ok(partial instanceof Error)
  assert.ok(partial.message.includes('ptr_offset'))

  const failing = fake_shim()
  failing.write_bytes = async () => new Error('write failed')
  const failing_surface = create_surface_bytes({ shim: failing })
  const failed = await failing_surface.write(0, frame(2, 1, [{ x: 0, y: 0, w: 2, h: 1 }], new Array(8).fill(1)))
  assert.ok(failed instanceof Error)
  assert.ok(failed.message.includes('write failed'))
})

await test('resize allocates a new slot and close releases mappings and fds', async () => {
  const shim = fake_shim()
  const surface = create_surface_bytes({ shim, slots: 2 })
  assert.equal((await surface.write(0, frame(2, 1, [{ x: 0, y: 0, w: 2, h: 1 }], new Array(8).fill(1)))).ok, true)
  const first = surface.export(0)
  assert.equal((await surface.write(0, frame(3, 2, [{ x: 0, y: 0, w: 3, h: 2 }], new Array(24).fill(2)))).ok, true)
  const second = surface.export(0)
  assert.notEqual(second.fd, first.fd)
  assert.equal(shim.closed.includes(first.fd), true, 'the old memfd closes on resize')
  assert.deepEqual(surface.resize(8, 9), { ok: true, width: 8, height: 9 })
  assert.equal(surface.width, 8)
  assert.equal(surface.height, 9)
  await surface.close()
  assert.equal(shim.mappings.size, 0)
  assert.deepEqual(shim.buffers.size, 0)
  assert.equal(surface.slots().length, 0)
})
