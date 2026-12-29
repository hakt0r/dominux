// vk-buffer-memory — a cached staging buffer is non-coherent, so its mapped
// range is invalidated before the CPU readback and flushed after a CPU write.

import { assert, test } from 'test:runner'
import { flush_buffer, invalidate_buffer } from '../src/backend/vk/buffer.js'

const fake = (calls) => {
  let written = null
  const renderer = {
    scratch: { mappedRange: 'range' },
    shim: {
      write_bytes: async (_ptr, bytes) => {
        written = Uint8Array.from(bytes)
        return 0
      },
    },
    ctx: {
      device: 7n,
      loader: {
        resolve: async (_instance, name) => async (...args) => {
          calls.push({ name, args })
          return 0
        },
      },
    },
  }
  return { renderer, written: () => written }
}

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

await test('invalidate_buffer invalidates the whole buffer for non-coherent memory', async () => {
  const calls = []
  const { renderer, written } = fake(calls)
  await invalidate_buffer(renderer, { coherent: false, memory: 0x123n })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'vkInvalidateMappedMemoryRanges')
  assert.deepEqual(calls[0].args, [7n, 1, 'range'])
  const range = written()
  assert.equal(range.length, 40)
  const view = view_of(range)
  assert.equal(view.getUint32(0, true), 6, 'VK_STRUCTURE_TYPE_MAPPED_MEMORY_RANGE')
  assert.equal(view.getBigUint64(16, true), 0x123n, 'device memory')
  assert.equal(view.getBigUint64(24, true), 0n, 'offset')
  assert.equal(view.getBigUint64(32, true), 0xffffffffffffffffn, 'VK_WHOLE_SIZE')
})

await test('flush_buffer flushes a non-coherent staging buffer after a write', async () => {
  const calls = []
  const { renderer } = fake(calls)
  await flush_buffer(renderer, { coherent: false, memory: 0x42n })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'vkFlushMappedMemoryRanges')
})

await test('coherent memory needs no range invalidation or flush', async () => {
  const calls = []
  const { renderer, written } = fake(calls)
  await invalidate_buffer(renderer, { coherent: true, memory: 0x1n })
  await flush_buffer(renderer, { coherent: true, memory: 0x1n })
  assert.equal(calls.length, 0)
  assert.equal(written(), null)
})
