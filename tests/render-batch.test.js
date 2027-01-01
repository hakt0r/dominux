// render-batch — terminal-scale RENDER traffic coalesces into a bounded number
// of renderer ops and uploads while keeping glyph, fill and damage results exact.

import { assert, test } from 'test:runner'
import { create_state, ROOT_WINDOW } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { take_screen_damage, coalesce_rects } from '../src/server/damage-frame.js'
import { compose_damage } from '../src/backend/compositor.js'
import { create_vulkan } from '../src/backend/vulkan.js'
import { create_renderer } from '../src/backend/vk/renderer.js'
import { drawable_image } from '../src/server/drawables.js'
import { renderer_of } from '../src/server/render_ops.js'
import { picture_format } from 'rt:x11/server/pictures.js'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { i16, named_body, request, send, setup_request, u16, u32 } from './wire.js'

const W = 2880
const H = 1752
const the_error = (error) => error
const the_null = () => null

const try_vulkan = async () => {
  const ctx = await create_vulkan({}).catch(the_null)
  if (ctx === null) return null
  const renderer = await create_renderer(ctx).catch(the_error)
  return renderer instanceof Error ? null : renderer
}

const vulkan = await try_vulkan()

const open = (options = {}) => {
  const width = options.width ?? 8, height = options.height ?? 4
  const state = create_state({ width, height, config: { noauth: true } })
  state.backend = { headless: true, display: { poll_fds: [] }, wallpaperDirty: false, residualDamage: [] }
  if (options.vulkan === true) {
    const scanout = vulkan.image(width, height)
    const root = state.resources.get(state.screen.root)
    state.backend.renderer = vulkan
    state.backend.scanoutImage = scanout
    root.image = scanout
    root.imageWidth = width
    root.imageHeight = height
  }
  if (options.cursor === false) state.cursorVisible = false
  install_extensions(state)
  const client = create_client(state, 0, 'test')
  receive(state, client, setup_request())
  take_output(client)
  const render = send(state, client, request(CORE.QueryExtension, 0, named_body('RENDER'))).bytes[9]
  return { state, client, render, width, height }
}

const open_window = (options = {}) => {
  const opened = open(options)
  opened.win = opened.client.base | 1
  opened.gc = opened.client.base | 2
  send(opened.state, opened.client, request(CORE.CreateWindow, 0, [
    ...u32(opened.win), ...u32(ROOT_WINDOW),
    ...u16(0), ...u16(0), ...u16(opened.width), ...u16(opened.height),
    ...u16(0), ...u16(1), ...u32(0), ...u32(1), ...u32(0),
  ]))
  send(opened.state, opened.client, request(CORE.MapWindow, 0, [...u32(opened.win)]))
  send(opened.state, opened.client, request(CORE.CreateGC, 0, [...u32(opened.gc), ...u32(opened.win), ...u32(0)]))
  return opened
}

const draw_ops = (ops) => ops.filter((op) => op.kind !== 'upload' && op.kind !== 'transfer')

const send_put_at = (wif, x, y) => {
  const width = 16, height = 32
  const bytes = new Uint8Array(24 + width * height * 4)
  const view = new DataView(bytes.buffer)
  bytes[0] = CORE.PutImage
  bytes[1] = 2
  view.setUint16(2, bytes.length / 4, true)
  view.setUint32(4, wif.win, true)
  view.setUint32(8, wif.gc, true)
  view.setUint16(12, width, true)
  view.setUint16(14, height, true)
  view.setInt16(16, x, true)
  view.setInt16(18, y, true)
  bytes[21] = 24
  bytes.fill(0x55, 24)
  receive(wif.state, wif.client, bytes)
}

const send_glyph_rows = (wif, rows, cols, masked = true) => {
  const src = wif.client.base | 0x10
  const dst = wif.client.base | 0x20
  const set = wif.client.base | 0x30
  const sendb = (minor, body) => send(wif.state, wif.client, request(wif.render, minor, body))
  sendb(4, [...u32(dst), ...u32(wif.win), ...u32(picture_format(24).id), ...u32(0)])
  sendb(33, [...u32(src), ...u16(0xffff), ...u16(0xffff), ...u16(0xffff), ...u16(0xffff)])
  sendb(17, [...u32(set), ...u32(picture_format(8).id)])
  const glyphWidth = 12, glyphHeight = 20
  const bitmap = new Array(glyphHeight * ((glyphWidth + 3) & ~3)).fill(0).map((_, index) => (index < glyphWidth ? 0xff : 0))
  sendb(20, [
    ...u32(set), ...u32(1), ...u32(1),
    ...u16(glyphWidth), ...u16(glyphHeight), ...i16(0), ...i16(0), ...i16(glyphWidth), ...i16(0), ...bitmap,
  ])
  const maskFormat = masked ? picture_format(32).id : 0
  for (let row = 0; row < rows; row++) {
    const element = [cols, 0, 0, 0, ...i16(0), ...i16(row * glyphHeight), ...new Array(cols).fill(1)]
    while (element.length % 4 !== 0) element.push(0)
    sendb(23, [
      3, 0, 0, 0,
      ...u32(src), ...u32(dst), ...u32(maskFormat), ...u32(set),
      ...i16(0), ...i16(0),
      ...element,
    ])
  }
}

const send_fill_rects = (wif, count) => {
  const dst = wif.client.base | 0x40
  send(wif.state, wif.client, request(wif.render, 4, [
    ...u32(dst), ...u32(wif.win), ...u32(picture_format(24).id), ...u32(0),
  ]))
  for (let index = 0; index < count; index += 64) {
    const rects = []
    for (let at = index; at < Math.min(count, index + 64); at++) {
      rects.push(...i16((at % 120) * 24), ...i16(Math.floor(at / 120) * 32), ...u16(16), ...u16(20))
    }
    send(wif.state, wif.client, request(wif.render, 26, [
      3, 0, 0, 0, ...u32(dst), ...u16(0xffff), ...u16(0xffff), ...u16(0xffff), ...u16(0xffff), ...rects,
    ]))
  }
}

const warm = async (state) => {
  compose_damage(state, [{ x: 0, y: 0, width: state.screen.width, height: state.screen.height }])
  await renderer_of(state).flush({ wait: true })
  take_screen_damage(state)
}

await test('scattered cell damage collapses to a bounded cover of every dirty pixel', () => {
  const cells = Array.from({ length: 200 }, (_, index) => ({
    x: ((index * 37) % 120) * 24, y: ((index * 17) % 45) * 40, width: 24, height: 40,
  }))
  const merged = coalesce_rects(cells)
  assert.ok(merged.length <= 16, `scattered cells stay within the rect budget (got ${merged.length})`)
  for (const cell of cells) {
    assert.ok(
      merged.some((box) =>
        box.x <= cell.x && box.y <= cell.y && box.x + box.width >= cell.x + cell.width &&
        box.y + box.height >= cell.y + cell.height
      ),
      'every dirty cell is still covered',
    )
  }
  assert.deepEqual(coalesce_rects(cells), merged, 'the result stays deterministic')
  const row = Array.from({ length: 20 }, (_, index) => ({ x: index * 24, y: 0, width: 24, height: 40 }))
  assert.deepEqual(coalesce_rects(row), [{ x: 0, y: 0, width: 480, height: 40 }], 'adjacent cells merge into one run')
})

await test('a full-screen btop glyph tick batches into one draw per row', async () => {
  if (vulkan === null) return
  const wif = open_window({ width: W, height: H, vulkan: true, cursor: false })
  await warm(wif.state)
  send_glyph_rows(wif, 40, 120)
  const damage = take_screen_damage(wif.state)
  const before = renderer_of(wif.state).ops
  assert.equal(damage.length, 1, 'the forty damaged rows coalesce to one screen rect')
  assert.deepEqual(
    { ...damage[0] },
    { x: 0, y: 0, width: 120 * 12, height: 40 * 20 },
    'the coalesced rect keeps the exact glyph row bounds',
  )
  assert.equal(draw_ops(before).length, 40, 'one glyph draw per row, not one per glyph')
  assert.equal(before.filter((op) => op.kind === 'upload').length, 41, 'the atlas plus one mask upload per row')
  compose_damage(wif.state, damage)
  const after = renderer_of(wif.state).ops
  assert.ok(draw_ops(after).length <= 42, 'composition adds only the window blit')
  await vulkan.flush({ wait: true })
})

await test('direct glyph runs batch the same way as masked runs', async () => {
  if (vulkan === null) return
  const wif = open_window({ width: W, height: H, vulkan: true, cursor: false })
  await warm(wif.state)
  send_glyph_rows(wif, 40, 120, false)
  const before = renderer_of(wif.state).ops
  assert.equal(draw_ops(before).length, 40, 'direct glyph rows draw once each')
  assert.equal(take_screen_damage(wif.state).length, 1, 'direct rows coalesce to one rect')
  await vulkan.flush({ wait: true })
})

await test('batched glyph coverage matches per-pixel software and Vulkan output', async () => {
  const run = async (useVulkan) => {
    const wif = open({ width: 8, height: 4, vulkan: useVulkan, cursor: false })
    if (useVulkan) await vulkan.flush({ wait: true })
    const target = wif.client.base | 0x50, picture = wif.client.base | 0x51, source = wif.client.base | 0x52
    const set = wif.client.base | 0x53
    const sendb = (minor, body) => send(wif.state, wif.client, request(wif.render, minor, body))
    send(wif.state, wif.client, request(CORE.CreatePixmap, 32, [...u32(target), ...u32(ROOT_WINDOW), ...u16(8), ...u16(4)]))
    sendb(4, [...u32(picture), ...u32(target), ...u32(picture_format(32).id), ...u32(0)])
    sendb(33, [...u32(source), ...u16(0xffff), ...u16(0xffff), ...u16(0xffff), ...u16(0xffff)])
    sendb(17, [...u32(set), ...u32(picture_format(8).id)])
    const bitmap = [0xff, 0x80, 0, 0, 0x40, 0, 0, 0]
    sendb(20, [
      ...u32(set), ...u32(1), ...u32(1),
      ...u16(2), ...u16(2), ...i16(0), ...i16(0), ...i16(2), ...i16(0), ...bitmap,
    ])
    const element = [2, 0, 0, 0, ...i16(0), ...i16(0), 1, 1]
    sendb(23, [
      3, 0, 0, 0, ...u32(source), ...u32(picture), ...u32(picture_format(32).id), ...u32(set),
      ...i16(0), ...i16(0), ...element,
    ])
    const renderer = renderer_of(wif.state)
    await renderer.flush({ wait: true })
    return renderer.readback(drawable_image(wif.state, wif.state.resources.get(target)), { x: 0, y: 0, width: 8, height: 4 })
  }
  const soft = await run(false)
  const at = (bytes, x, y) => [...bytes.subarray((y * 8 + x) * 4, (y * 8 + x) * 4 + 4)]
  assert.deepEqual(at(soft, 0, 0), [0xff, 0xff, 0xff, 0xff], 'first glyph keeps coverage')
  assert.deepEqual(at(soft, 1, 0), [0x80, 0x80, 0x80, 0x80], 'partial coverage stays partial')
  assert.deepEqual(at(soft, 2, 0), [0xff, 0xff, 0xff, 0xff], 'the next glyph follows the advance')
  assert.deepEqual(at(soft, 0, 1), [0x40, 0x40, 0x40, 0x40], 'the second row keeps its own coverage')
  assert.deepEqual(at(soft, 1, 1), [0, 0, 0, 0], 'zero coverage paints nothing')
  if (vulkan === null) return
  const gpu = await run(true)
  for (let offset = 0; offset < gpu.length; offset++) {
    assert.ok(Math.abs(gpu[offset] - soft[offset]) <= 2, `GPU glyph coverage matches software at byte ${offset}`)
  }
})

await test('direct glyph runs with Src keep untouched gaps', async () => {
  const wif = open({ width: 8, height: 4, cursor: false })
  const target = wif.client.base | 0x70, picture = wif.client.base | 0x71
  const white = wif.client.base | 0x72, cyan = wif.client.base | 0x73, set = wif.client.base | 0x74
  const sendb = (minor, body) => send(wif.state, wif.client, request(wif.render, minor, body))
  send(wif.state, wif.client, request(CORE.CreatePixmap, 32, [...u32(target), ...u32(ROOT_WINDOW), ...u16(8), ...u16(4)]))
  sendb(4, [...u32(picture), ...u32(target), ...u32(picture_format(32).id), ...u32(0)])
  sendb(33, [...u32(white), ...u16(0xffff), ...u16(0xffff), ...u16(0xffff), ...u16(0xffff)])
  sendb(33, [...u32(cyan), ...u16(0), ...u16(0xffff), ...u16(0xffff), ...u16(0xffff)])
  sendb(17, [...u32(set), ...u32(picture_format(8).id)])
  const bitmap = new Array(2 * 4).fill(0xff)
  sendb(20, [
    ...u32(set), ...u32(1), ...u32(1),
    ...u16(2), ...u16(2), ...i16(0), ...i16(0), ...i16(4), ...i16(0), ...bitmap,
  ])
  sendb(8, [
    1, 0, 0, 0, ...u32(cyan), ...u32(0), ...u32(picture),
    ...i16(0), ...i16(0), ...i16(0), ...i16(0), ...i16(0), ...i16(0), ...u16(8), ...u16(4),
  ])
  const element = [2, 0, 0, 0, ...i16(0), ...i16(0), 1, 1]
  sendb(23, [
    1, 0, 0, 0, ...u32(white), ...u32(picture), ...u32(0), ...u32(set),
    ...i16(0), ...i16(0), ...element,
  ])
  const renderer = renderer_of(wif.state)
  await renderer.flush({ wait: true })
  const pixels = await renderer.readback(drawable_image(wif.state, wif.state.resources.get(target)), { x: 0, y: 0, width: 8, height: 4 })
  const at = (x, y) => [...pixels.subarray((y * 8 + x) * 4, (y * 8 + x) * 4 + 4)]
  assert.deepEqual(at(0, 0), [0xff, 0xff, 0xff, 0xff], 'the first glyph paints white')
  assert.deepEqual(at(4, 0), [0xff, 0xff, 0xff, 0xff], 'the second glyph follows its advance')
  assert.deepEqual(at(2, 0), [0xff, 0xff, 0, 0xff], 'the gap keeps the cyan background under Src')
})

await test('FillRectangles batches a request into one draw and keeps blend parity', async () => {
  const run = async (useVulkan) => {
    const wif = open({ width: 8, height: 4, vulkan: useVulkan, cursor: false })
    if (useVulkan) await vulkan.flush({ wait: true })
    const target = wif.client.base | 0x60, picture = wif.client.base | 0x61
    send(wif.state, wif.client, request(CORE.CreatePixmap, 32, [...u32(target), ...u32(ROOT_WINDOW), ...u16(8), ...u16(4)]))
    send(wif.state, wif.client, request(wif.render, 4, [
      ...u32(picture), ...u32(target), ...u32(picture_format(32).id), ...u32(0),
    ]))
    const rects = [
      ...i16(0), ...i16(0), ...u16(4), ...u16(4),
      ...i16(2), ...i16(0), ...u16(4), ...u16(4),
      ...i16(6), ...i16(2), ...u16(2), ...u16(2),
    ]
    send(wif.state, wif.client, request(wif.render, 26, [
      3, 0, 0, 0, ...u32(picture),
      ...u16(0x8000), ...u16(0), ...u16(0), ...u16(0x8000),
      ...rects,
    ]))
    const renderer = renderer_of(wif.state)
    const queued = draw_ops(renderer.ops)
    if (useVulkan) {
      assert.equal(queued.length, 1, 'three rectangles become one draw')
      assert.equal(queued[0].kind, 'triangles', 'the batch uses the triangle pipeline')
    } else assert.equal(queued.length, 3, 'the software renderer keeps its rectangular fill path')
    await renderer.flush({ wait: true })
    return renderer.readback(drawable_image(wif.state, wif.state.resources.get(target)), { x: 0, y: 0, width: 8, height: 4 })
  }
  const soft = await run(false)
  assert.ok(soft[3] > 0, 'the first translucent rect paints')
  assert.ok(soft[(0 * 8 + 2) * 4 + 3] > soft[3], 'the overlap blends twice and is more opaque')
  assert.ok(soft[(2 * 8 + 6) * 4 + 3] > 0, 'a later rect still paints')
  assert.deepEqual([...soft.subarray((0 * 8 + 7) * 4, (0 * 8 + 7) * 4 + 4)], [0, 0, 0, 0], 'untouched pixels stay clear')
  if (vulkan === null) return
  const gpu = await run(true)
  for (let offset = 0; offset < gpu.length; offset++) {
    assert.ok(Math.abs(gpu[offset] - soft[offset]) <= 3, `GPU rect fill matches software at byte ${offset}`)
  }
})

await test('a fill of many rectangles becomes one draw per request', async () => {
  if (vulkan === null) return
  const wif = open_window({ width: W, height: H, vulkan: true, cursor: false })
  await warm(wif.state)
  send_fill_rects(wif, 500)
  const before = renderer_of(wif.state).ops
  assert.equal(draw_ops(before).length, 8, 'eight FillRectangles requests draw eight times')
  assert.ok(draw_ops(before).every((op) => op.kind === 'triangles'), 'the whole request uses one triangle draw')
  await vulkan.flush({ wait: true })
})

await test('PutImage uploads reuse one staging buffer within a frame', async () => {
  const wif = open_window({ width: W, height: H, vulkan: true, cursor: false })
  await warm(wif.state)
  for (let index = 0; index < 300; index++) {
    send_put_at(wif, (index % 30) * 32, Math.floor(index / 30) * 40)
  }
  const first = renderer_of(wif.state).ops
  assert.equal(first.filter((op) => op.kind === 'upload').length, 300, 'every PutImage queues an upload')
  await vulkan.flush({ wait: true })
  assert.ok(renderer_of(wif.state).uploadStaging !== null, 'the staging buffer is retained for the next frame')
  const handle = renderer_of(wif.state).uploadStaging.handle
  send_put_at(wif, 0, 0)
  await vulkan.flush({ wait: true })
  assert.equal(renderer_of(wif.state).uploadStaging.handle, handle, 'the staging buffer is reused, not recreated')
})

await test('multiple uploads in one frame land at their staged offsets', async () => {
  if (vulkan === null) return
  const image = vulkan.image(8, 4)
  const first = new Uint8Array([
    10, 11, 12, 255, 20, 21, 22, 255, 0, 0, 0, 0,
    30, 31, 32, 255, 40, 41, 42, 255, 0, 0, 0, 0,
  ])
  const second = new Uint8Array([50, 51, 52, 255, 60, 61, 62, 255])
  vulkan.queue({ kind: 'upload', image, x: 0, y: 0, width: 2, height: 2, stride: 12, bytes: first })
  vulkan.queue({ kind: 'upload', image, x: 4, y: 2, width: 2, height: 1, stride: 8, bytes: second })
  await vulkan.flush({ wait: true })
  const pixels = await vulkan.readback(image, { x: 0, y: 0, width: 8, height: 4 })
  const pixel = (x, y) => [...pixels.subarray((y * 8 + x) * 4, (y * 8 + x) * 4 + 4)]
  assert.deepEqual(pixel(0, 0), [10, 11, 12, 255], 'the first cropped row lands at the origin')
  assert.deepEqual(pixel(1, 1), [40, 41, 42, 255], 'the second row is placed below the first')
  assert.deepEqual(pixel(4, 2), [50, 51, 52, 255], 'the second upload uses its staged offset')
  assert.deepEqual(pixel(5, 2), [60, 61, 62, 255], 'the second upload keeps its stride')
  assert.deepEqual(pixel(2, 0), [0, 0, 0, 0], 'untouched pixels stay clear')
})
