// vk-frame — the render area follows the damage, barriers are only emitted when
// the layout actually changes, and the export image may be a render target.

import { assert, test } from 'test:runner'
import { render_area_of, transition, validate_render_target } from '../src/backend/vk/frame.js'
import { reset_pool } from '../src/backend/vk/submit.js'
import {
  IMPORT_USAGE,
  SCANOUT_USAGE,
  USAGE_COLOR_ATTACHMENT,
  USAGE_TRANSFER_DST,
  USAGE_TRANSFER_SRC,
} from '../src/backend/vkimage.js'
import {
  FORMAT_B8G8R8A8_UNORM,
  LAYOUT_COLOR_ATTACHMENT_OPTIMAL,
  LAYOUT_TRANSFER_SRC_OPTIMAL,
  LAYOUT_UNDEFINED,
} from '../src/backend/vk/consts.js'

const TARGET = { width: 100, height: 50 }
const rect = (x, y, width, height) => ({ x, y, width, height })

await test('the render area is the extents of the damage, not the whole target', () => {
  assert.deepEqual(
    render_area_of([{ kind: 'fill', clip: rect(10, 5, 20, 5) }], TARGET),
    rect(10, 5, 20, 5),
    'a bar update loads and stores only the bar',
  )
  assert.deepEqual(
    render_area_of([
      { kind: 'image', clip: rect(4, 4, 2, 2) },
      { kind: 'image', clip: rect(10, 8, 6, 3) },
    ], TARGET),
    rect(4, 4, 12, 7),
    'several rects share one bounding pass',
  )
})

await test('the render area is clamped and falls back to the target', () => {
  assert.deepEqual(
    render_area_of([{ kind: 'fill', clip: rect(-10, -5, 20, 20) }], TARGET),
    rect(0, 0, 10, 15),
    'offscreen damage cannot widen the attachment',
  )
  assert.deepEqual(
    render_area_of([{ kind: 'fill', clip: rect(-20, -20, 5, 5) }], TARGET),
    rect(0, 0, 100, 50),
    'a pass with no visible scissor keeps a valid area',
  )
  assert.deepEqual(
    render_area_of([{ kind: 'fill' }], TARGET),
    rect(0, 0, 100, 50),
    'an unscissored draw covers the target',
  )
})

await test('a self-copy does not force a full-screen render area', () => {
  const image = { handle: 7 }
  const target = { width: 10, height: 10, handle: 7 }
  assert.deepEqual(
    render_area_of([
      { kind: 'copy', image, clip: rect(0, 0, 10, 10) },
      { kind: 'fill', clip: rect(4, 4, 2, 2) },
    ], target),
    rect(4, 4, 2, 2),
    'only the draw that opens the pass matters',
  )
})

await test('a transition to the current layout emits no barrier', async () => {
  const image = { handle: 1, layout: LAYOUT_TRANSFER_SRC_OPTIMAL }
  await transition({}, null, image, LAYOUT_TRANSFER_SRC_OPTIMAL)
  assert.equal(image.layout, LAYOUT_TRANSFER_SRC_OPTIMAL, 'the layout is unchanged')
  const changed = await transition({}, null, { handle: 2, layout: LAYOUT_UNDEFINED }, LAYOUT_COLOR_ATTACHMENT_OPTIMAL)
    .then(() => false, () => true)
  assert.equal(changed, true, 'a real layout change still records the barrier')
})

await test('the export image is a valid color attachment and stays transferable', () => {
  assert.equal(SCANOUT_USAGE & USAGE_COLOR_ATTACHMENT, USAGE_COLOR_ATTACHMENT, 'render pass usage is declared')
  assert.equal(SCANOUT_USAGE & USAGE_TRANSFER_SRC, USAGE_TRANSFER_SRC, 'still the KMS export source')
  assert.equal(SCANOUT_USAGE & USAGE_TRANSFER_DST, USAGE_TRANSFER_DST, 'still a copy destination')
})

await test('a render target must declare COLOR_ATTACHMENT usage', () => {
  assert.equal(
    validate_render_target({ format: FORMAT_B8G8R8A8_UNORM, usage: SCANOUT_USAGE }),
    null,
    'scanout usage is accepted',
  )
  const imported = validate_render_target({ format: FORMAT_B8G8R8A8_UNORM, usage: IMPORT_USAGE })
  assert.equal(imported instanceof Error, true, 'an imported texture without COLOR_ATTACHMENT is refused')
  assert.ok(imported.message.includes('COLOR_ATTACHMENT'), 'the error names the missing usage')
  const undeclared = validate_render_target({ format: FORMAT_B8G8R8A8_UNORM })
  assert.equal(undeclared, null, 'renderer-owned images without an exposed usage stay allowed')
  const wrong_format = validate_render_target({ format: 999, usage: SCANOUT_USAGE })
  assert.equal(wrong_format instanceof Error, true, 'a non-BGRA format is refused')
})

await test('descriptor sets survive a flush until the pool is recycled', async () => {
  const cache = new Map([['view:1:5:1:5:nearest', 11]])
  await reset_pool({ setCache: cache })
  assert.equal(cache.size, 1, 'a small cache keeps its sets across frames')
  const full = new Map(Array.from({ length: 1024 }, (_, index) => [`key-${index}`, index]))
  const recycled = await reset_pool({ setCache: full }).then(() => false, () => true)
  assert.equal(recycled, true, 'the pool is recycled once the cache is full')
})
