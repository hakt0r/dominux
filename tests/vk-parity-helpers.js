// vk-parity — the software renderer and the Vulkan renderer must agree byte for
// byte on the same draw operations. Vulkan is optional: without an ICD the
// whole file reports skipped.

import { assert } from 'test:runner'
import { create_vulkan } from '../src/backend/vulkan.js'
import { create_renderer } from '../src/backend/vk/renderer.js'
import { renderer_of } from '../src/server/render_ops.js'
import { create_state } from '../src/server/state.js'

const WIDTH = 16
const HEIGHT = 8
const the_null = () => null
const the_error = (error) => error

const try_vulkan = async () => {
  const ctx = await create_vulkan({}).catch(the_null)
  if (ctx === null) return null
  const renderer = await create_renderer(ctx).catch(the_error)
  return renderer instanceof Error ? null : renderer
}

const vulkan = await try_vulkan()

const headless = (width, height) => {
  const state = create_state({ width, height })
  state.backend = { headless: true, display: { poll_fds: [] } }
  return state
}

const software_state = (width, height) => headless(width, height)

const vulkan_state = (width, height) => {
  const state = headless(width, height)
  const scanout = vulkan.image(width, height)
  state.backend = {
    headless: true,
    display: { poll_fds: [] },
    renderer: vulkan,
    scanoutImage: scanout,
  }
  const root = state.resources.get(state.screen.root)
  root.image = scanout
  root.imageWidth = width
  root.imageHeight = height
  return state
}

const pair = (width = WIDTH, height = HEIGHT) => ({
  soft: software_state(width, height),
  vk: vulkan_state(width, height),
})

const record_for = (state, id, width, height, depth = 24) => {
  const record = { type: 'window', id, width, height, depth, visual: 0x21, attributes: {}, children: [] }
  state.resources.set(id, record)
  return record
}

const upload_rgba = (state, image, width, height, bytes) => {
  renderer_of(state).queue({ kind: 'upload', image, x: 0, y: 0, width, height, stride: width * 4, bytes })
}

const upload_a8 = (state, image, width, height, bytes) => {
  renderer_of(state).queue({ kind: 'upload', image, x: 0, y: 0, width, height, stride: width, bytes })
}

const read = async (state, image, width, height) => {
  const renderer = renderer_of(state)
  await renderer.flush({ wait: true })
  return renderer.readback(image, { x: 0, y: 0, width, height })
}

const read_rect = async (state, image, x, y, width, height) => {
  const renderer = renderer_of(state)
  await renderer.flush({ wait: true })
  return renderer.readback(image, { x, y, width, height })
}

const compare = (left, right, width) => {
  let max_delta = 0
  let differing_pixels = 0
  const differing = []
  const seen = new Set()
  for (let offset = 0; offset < left.length; offset++) {
    const delta = Math.abs(left[offset] - right[offset])
    if (delta === 0) continue
    max_delta = Math.max(max_delta, delta)
    const pixel = Math.floor(offset / 4)
    if (!seen.has(pixel)) {
      seen.add(pixel)
      differing_pixels += 1
    }
    if (differing.length < 8) {
      differing.push({
        pixel,
        x: pixel % width,
        y: Math.floor(pixel / width),
        channel: offset % 4,
        soft: left[offset],
        vk: right[offset],
      })
    }
  }
  return { max_delta, differing_pixels, differing }
}

const expect_parity = (label, left, right, width, tolerance = 0) => {
  const { max_delta, differing_pixels, differing } = compare(left, right, width)
  if (max_delta > tolerance) {
    console.log(`PARITY ${label}: max_delta=${max_delta} pixels=${differing_pixels} first=${JSON.stringify(differing)}`)
  }
  assert.ok(
    max_delta <= tolerance,
    `${label} matches within ${tolerance} (max delta ${max_delta} over ${differing_pixels} pixels: ${
      JSON.stringify(differing)
    })`,
  )
  return { max_delta, differing_pixels }
}

const parity = async (label, state, targets, width = WIDTH, height = HEIGHT, tolerance = 0) => {
  const soft = await read(state.soft, targets.soft, width, height)
  const vk = await read(state.vk, targets.vk, width, height)
  return expect_parity(label, soft, vk, width, tolerance)
}

const window_of = (state, width, height, id = 0x600001) => record_for(state, id, width, height)

export {
  compare,
  expect_parity,
  headless,
  HEIGHT,
  pair,
  parity,
  read,
  read_rect,
  record_for,
  software_state,
  the_error,
  the_null,
  try_vulkan,
  upload_a8,
  upload_rgba,
  vulkan,
  vulkan_state,
  WIDTH,
  window_of,
}
