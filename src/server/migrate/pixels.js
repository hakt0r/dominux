// pixels — capture and restore pixmap contents through the renderer. The wire
// only knows bytes; this module is the one place that talks to Vulkan.

import { drawable_image } from '../drawables.js'
import { renderer_of } from '../render_ops.js'

const the_error = (error) => error

const pixmaps = (state) =>
  [...state.resources.values()].filter((record) => record.type === 'pixmap' && record.width > 0 && record.height > 0)

const read_one = async (state, renderer, record) => {
  const image = drawable_image(state, record)
  if (image === null) return null
  const area = { x: 0, y: 0, width: record.width, height: record.height }
  const bytes = await Promise.resolve(renderer.readback(image, area)).catch(the_error)
  return bytes instanceof Uint8Array ? bytes : null
}

export const capture_pixels = async (state) => {
  const renderer = renderer_of(state)
  const pixels = new Map()
  if (renderer === null) return pixels
  for (const record of pixmaps(state)) {
    const bytes = await read_one(state, renderer, record).catch(the_error)
    if (bytes instanceof Uint8Array) pixels.set(record.id, bytes)
  }
  return pixels
}

export const upload_pixels = (state, record, bytes) => {
  const renderer = renderer_of(state)
  if (renderer === null || !(bytes instanceof Uint8Array)) return false
  if (bytes.length < record.width * record.height * 4) return false
  const image = renderer.image(record.width, record.height)
  if (image === null || image === undefined || image instanceof Error) return false
  image.opaque = record.depth === 24
  record.image = image
  record.imageWidth = record.width
  record.imageHeight = record.height
  record.importing = false
  renderer.queue({
    kind: 'upload',
    image,
    x: 0,
    y: 0,
    width: record.width,
    height: record.height,
    stride: record.width * 4,
    bytes,
  })
  return true
}
