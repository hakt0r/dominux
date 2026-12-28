// wayland-dmabuf — format/modifier tables, multi-plane decoding, the per-buffer
// import cache and release ordering.

import { assert, test } from 'test:runner'
import {
  buffer_planes,
  dmabuf_config_text,
  dmabuf_format_planes,
  dmabuf_format_supported,
  DMABUF_FORMATS,
  dmabuf_formats,
  drop_buffer,
  forget_buffer,
  MODIFIER_INVALID,
  MODIFIER_LINEAR,
  modifier_supported,
  parse_format_table,
  plane_image,
  safe_modifier,
  sync_dmabuf,
  sync_syncobj_device,
} from '../src/wayland/dmabuf.js'

const the_null = () => null
const shim_probe = await import('../src/backend/shim.js')
  .then((module) => module.load_shim())
  .catch(the_null)

await test('formats cover ABGR/XBGR, 10-bit and multi-plane NV12/P010', () => {
  for (
    const format of [
      DMABUF_FORMATS.ARGB8888,
      DMABUF_FORMATS.XRGB8888,
      DMABUF_FORMATS.ABGR8888,
      DMABUF_FORMATS.XBGR8888,
      DMABUF_FORMATS.XRGB2101010,
      DMABUF_FORMATS.ABGR2101010,
      DMABUF_FORMATS.XBGR2101010,
    ]
  ) {
    assert.equal(dmabuf_format_supported(format), true)
    assert.equal(dmabuf_format_planes(format), 1)
  }
  assert.equal(dmabuf_format_supported(DMABUF_FORMATS.NV12), true)
  assert.equal(dmabuf_format_planes(DMABUF_FORMATS.NV12), 2)
  assert.equal(dmabuf_format_planes(DMABUF_FORMATS.P010), 2)
  assert.equal(dmabuf_format_supported(0x12345678), false)
  assert.ok(dmabuf_formats().some((entry) => entry.name === 'XBGR8888'))
})

await test('modifier handling accepts linear/implicit and rejects unknown explicit ones', () => {
  assert.equal(modifier_supported(MODIFIER_LINEAR), true)
  assert.equal(modifier_supported(MODIFIER_INVALID), true)
  assert.equal(modifier_supported(0x0100000000000001n), false)
  assert.equal(modifier_supported(0x0100000000000001n, [0x0100000000000001n]), true)
  assert.equal(safe_modifier(null), MODIFIER_INVALID)
  assert.equal(safe_modifier(undefined), MODIFIER_INVALID)
  assert.equal(safe_modifier(0x0100000000000001n), null)
  assert.equal(safe_modifier(0x0100000000000001n, [0x0100000000000001n]), 0x0100000000000001n)
  assert.equal(safe_modifier(MODIFIER_LINEAR), MODIFIER_LINEAR)
})

await test('the feedback format table decodes 16-byte format/modifier pairs', () => {
  const bytes = new Uint8Array(32)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, DMABUF_FORMATS.XBGR8888, true)
  view.setUint32(8, 0xffffffff, true)
  view.setUint32(12, 0x00ffffff, true)
  view.setUint32(16, DMABUF_FORMATS.XRGB2101010, true)
  view.setUint32(24, 0, true)
  view.setUint32(28, 0, true)
  assert.deepEqual(parse_format_table(bytes), [
    { format: DMABUF_FORMATS.XBGR8888, modifier: MODIFIER_INVALID },
    { format: DMABUF_FORMATS.XRGB2101010, modifier: MODIFIER_LINEAR },
  ])
  assert.deepEqual(parse_format_table(new Uint8Array(4)), [])
})

if (shim_probe === null) {
  test.skip('buffer plane decoding needs libdominux.so', () => {})
} else {
  await test('buffer plane info decodes multiple planes with offsets and modifiers', async () => {
    const shim = shim_probe
    const writes = []
    const commands = {
      buffer_plane_count: (buffer) => (buffer === 9 ? 2 : 1),
      buffer_plane_info: async (buffer, plane, block, size) => {
        const bytes = new Uint8Array(size)
        const view = new DataView(bytes.buffer)
        view.setInt32(0, 640, true)
        view.setInt32(4, 360, true)
        view.setInt32(8, plane === 0 ? 640 : 320, true)
        view.setUint32(12, DMABUF_FORMATS.NV12, true)
        view.setInt32(16, 70 + plane, true)
        view.setUint32(20, 0, true)
        view.setUint32(24, plane === 0 ? 0 : 1, true)
        await shim.write_bytes(block, bytes)
        writes.push([buffer, plane, size])
        return 0
      },
    }
    const planes = await buffer_planes(commands, 9)
    assert.equal(planes.length, 2)
    assert.deepEqual(writes, [[9, 0, 28], [9, 1, 28]])
    assert.deepEqual(planes.map((plane) => [plane.width, plane.height, plane.stride, plane.fd, plane.modifier]), [
      [640, 360, 640, 70, 0n],
      [640, 360, 320, 71, 1n],
    ])
    for (const plane of planes) await shim.close(plane.fd).catch(() => null)
  })
}

await test('the import cache is keyed by wl_buffer and reused across surfaces', async () => {
  const state = { waylandDmabuf: new Map() }
  const record = { buffer: 42, image: { imported: true, id: 'img' }, planes: [], failed: false, pixmap: null }
  state.waylandDmabuf.set(42, record)
  const first = { client: null, plane: null }
  const second = { client: null, plane: null }
  const image = await plane_image(state, first, {}, 42)
  assert.equal(image, record.image)
  assert.equal(first.plane, record)
  const again = await plane_image(state, second, {}, 42)
  assert.equal(again, record.image)
  assert.equal(second.plane, record)
  assert.equal(drop_buffer(state, 42), null)
  assert.equal(state.waylandDmabuf.has(42), false)
  assert.equal(forget_buffer(state, 42), null)
  assert.equal(first.plane, record, 'a dangling entry is only cleared by surface cleanup')
})

await test('dmabuf config text carries every supported format/modifier for the host', async () => {
  const state = { waylandDmabufModifiers: [MODIFIER_LINEAR, 0x0100000000000001n] }
  const text = dmabuf_config_text(state)
  assert.ok(text.includes(`${DMABUF_FORMATS.ABGR8888} 0`))
  assert.ok(text.includes(`${DMABUF_FORMATS.XBGR8888} 72057594037927937`))
  const calls = []
  const commands = {
    dmabuf_config: async (...args) => (calls.push(['dmabuf_config', ...args]), 0),
    syncobj_device: async (...args) => (calls.push(['syncobj_device', ...args]), 0),
  }
  assert.equal(await sync_dmabuf(state, commands), 1)
  assert.equal(await sync_syncobj_device({ backend: { drmFd: 12 } }, commands), 1)
  assert.equal(calls[0][0], 'dmabuf_config')
  assert.equal(calls[1][1], 12)
})
