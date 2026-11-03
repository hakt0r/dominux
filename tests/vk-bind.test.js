// vk-bind — push-constant and descriptor-handle staging stay byte-exact while
// the scratch buffers are reused across draws.

import { test, assert } from 'test:runner'
import { bind_set, push_constants } from '../src/backend/vk/bind.js'
import { PUSH_CONSTANT_SIZE } from '../src/backend/vk/consts.js'

const renderer_of = () => {
  const writes = []
  const calls = []
  return {
    writes,
    calls,
    pipelineLayout: 7n,
    scratch: { push: 16, handles: 24 },
    shim: { write_bytes: async (ptr, bytes) => writes.push({ ptr, bytes: bytes.slice() }) },
    fn: { pushConstants: async (...args) => calls.push(args), bindSet: async (...args) => calls.push(args) },
  }
}

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const VALUES = {
  dst: [1, 2, 3, 4],
  src: [5, 6, 7, 8],
  color: [0.25, 0.5, 0.75, 1],
  target: [800, 600, 0, 0],
  srcSize: [10, 20],
  linear: 1,
  maskSrc: [11, 12, 13, 14],
  maskSize: [30, 40],
}

await test('push constants write the expected fields in the reused buffer', async () => {
  const renderer = renderer_of()
  await push_constants(renderer, 99n, VALUES, 3)
  const bytes = renderer.scratch.pushBytes
  assert.equal(bytes.length, PUSH_CONSTANT_SIZE)
  const view = view_of(bytes)
  for (let index = 0; index < 4; index++) {
    assert.equal(view.getFloat32(index * 4, true), VALUES.dst[index])
    assert.equal(view.getFloat32(16 + index * 4, true), VALUES.src[index])
    assert.equal(view.getFloat32(32 + index * 4, true), VALUES.color[index])
    assert.equal(view.getFloat32(48 + index * 4, true), VALUES.target[index])
    assert.equal(view.getFloat32(80 + index * 4, true), VALUES.maskSrc[index])
  }
  assert.equal(view.getFloat32(64, true), 10)
  assert.equal(view.getFloat32(68, true), 20)
  assert.equal(view.getUint32(72, true), 3, 'the mode override wins')
  assert.equal(view.getUint32(76, true), 1)
  assert.equal(view.getFloat32(96, true), 30)
  assert.equal(view.getFloat32(100, true), 40)
  assert.equal(renderer.writes.length, 1)
  assert.equal(renderer.writes[0].ptr, 16)
  assert.equal(renderer.calls.length, 1)
})

await test('omitted mask fields fall back to the shared defaults', async () => {
  const renderer = renderer_of()
  await push_constants(renderer, 99n, { ...VALUES, srcSize: undefined, maskSrc: undefined, maskSize: undefined })
  const view = view_of(renderer.scratch.pushBytes)
  assert.equal(view.getFloat32(64, true), 1)
  assert.equal(view.getFloat32(68, true), 1)
  assert.equal(view.getFloat32(80, true), 0)
  assert.equal(view.getFloat32(92, true), 1)
  assert.equal(view.getFloat32(96, true), 1)
  assert.equal(view.getFloat32(100, true), 1)
})

await test('bind_set writes the handle once and reuses the scratch bytes', async () => {
  const renderer = renderer_of()
  await bind_set(renderer, 42n, 0x1234n)
  assert.equal(view_of(renderer.scratch.bindBytes).getBigUint64(0, true), 0x1234n)
  assert.equal(renderer.writes.length, 1)
  await bind_set(renderer, 42n, 0x1234n)
  assert.equal(renderer.writes.length, 1, 'binding the same set again records nothing')
  await bind_set(renderer, 42n, 0x5678n)
  assert.equal(renderer.writes.length, 2)
  assert.equal(view_of(renderer.scratch.bindBytes).getBigUint64(0, true), 0x5678n)
})
