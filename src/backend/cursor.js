// cursor — built-in shapes plus BGRA cursor images sourced from pixmaps.

import { renderer_of } from '../server/render_ops.js'
import { drawable_image, image_for_pixmap } from '../server/drawables.js'

export const CURSOR_WIDTH = 24
export const CURSOR_HEIGHT = 24
const FULL = 0xff
const the_error = (error) => error

const spans = (rows) => {
  const bitmap = new Uint32Array(CURSOR_HEIGHT)
  rows.forEach((row, y) => {
    for (const [start, end] of row) {
      for (let x = start; x <= end && x < CURSOR_WIDTH; x++) bitmap[y] |= 1 << x
    }
  })
  return bitmap
}

const arrow_rows = () => {
  const rows = []
  for (let y = 0; y < 16; y++) rows.push([[0, Math.min(y, 8)]])
  for (let y = 16; y < CURSOR_HEIGHT; y++) rows.push([[4, 7]])
  return rows
}

const text_rows = () => {
  const rows = []
  for (let y = 0; y < 3; y++) rows.push([[9, 14]])
  for (let y = 3; y < 21; y++) rows.push([[11, 12]])
  for (let y = 21; y < CURSOR_HEIGHT; y++) rows.push([[9, 14]])
  return rows
}

const wait_rows = () => {
  const rows = []
  for (let y = 0; y < CURSOR_HEIGHT; y++) {
    const depth = y < 12 ? y : 23 - y
    const grow = Math.floor((depth * 5) / 11)
    rows.push([[4 + grow, 19 - grow]])
  }
  return rows
}

const arrow = spans(arrow_rows())

const BITMAPS = Object.freeze({
  default: { bitmap: arrow, hotspotX: 0, hotspotY: 0 },
  left_ptr: { bitmap: arrow, hotspotX: 0, hotspotY: 0 },
  text: { bitmap: spans(text_rows()), hotspotX: 11, hotspotY: 12 },
  wait: { bitmap: spans(wait_rows()), hotspotX: 11, hotspotY: 11 },
})

export const cursor_names = () => Object.keys(BITMAPS)

const upload_cursor = (state, bytes, width, height) => {
  const renderer = renderer_of(state)
  if (renderer === null) return null
  const image = renderer.image(width, height)
  if (image === null || image === undefined || image instanceof Error) return null
  Promise.resolve(renderer.upload(image, {
    x: 0, y: 0, width, height, stride: width * 4, bytes,
  })).catch(the_error)
  return image
}

const bitmap_bytes = (bitmap) => {
  const bytes = new Uint8Array(CURSOR_WIDTH * CURSOR_HEIGHT * 4)
  for (let y = 0; y < CURSOR_HEIGHT; y++) {
    for (let x = 0; x < CURSOR_WIDTH; x++) {
      if ((bitmap[y] & (1 << x)) === 0) continue
      bytes[(y * CURSOR_WIDTH + x) * 4 + 3] = FULL
    }
  }
  return bytes
}

const upload = (state) => {
  if (state.backend !== null && typeof state.backend?.set_cursor === 'function') state.backend.set_cursor(state.cursor)
}

const remember_builtin = (state, shape) => {
  state.cursorImage = upload_cursor(state, bitmap_bytes(shape.bitmap), CURSOR_WIDTH, CURSOR_HEIGHT)
  state.cursorMask = null
  state.cursorHot = { x: shape.hotspotX, y: shape.hotspotY }
}

export const set_cursor = (state, name = 'default') => {
  const known = BITMAPS[name] ?? BITMAPS.default
  state.cursor = {
    name: BITMAPS[name] === undefined ? 'default' : name,
    width: CURSOR_WIDTH,
    height: CURSOR_HEIGHT,
    hotspotX: known.hotspotX,
    hotspotY: known.hotspotY,
    bitmap: known.bitmap,
  }
  state.cursorVisible = true
  remember_builtin(state, known)
  upload(state)
  return state.cursor
}

export const hide_cursor = (state) => {
  state.cursorVisible = false
  if (typeof state.backend?.hide_cursor === 'function') state.backend.hide_cursor()
}

export const show_cursor = (state) => {
  state.cursorVisible = true
  if (state.cursor === undefined || state.cursor === null) set_cursor(state, 'default')
  else upload(state)
  return state.cursor
}

const record_of = (state, value) => {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return state.resources.get(value) ?? null
  if (value.type === 'picture') return state.resources.get(value.drawable) ?? null
  return value
}

const image_of = (state, record) => {
  if (record === null) return Promise.resolve(null)
  if (record.type === 'pixmap') return Promise.resolve(image_for_pixmap(state, record)).catch(the_error)
  return Promise.resolve(drawable_image(state, record))
}

const read_pixels = async (state, image, width, height) => {
  const renderer = renderer_of(state)
  if (renderer === null || image === null) return null
  const pixels = await Promise.resolve(renderer.readback(image, { x: 0, y: 0, width, height })).catch(the_error)
  return pixels instanceof Error ? null : pixels
}

const byte = (value) => Math.max(0, Math.min(FULL, Math.round((value ?? 0) / 0x101)))

const rgb = (color) => ({ r: byte(color?.red), g: byte(color?.green), b: byte(color?.blue) })

const lit = (pixels, offset) => pixels !== null && (pixels[offset] | pixels[offset + 1] | pixels[offset + 2]) !== 0

const cursor_bytes = (source, mask, width, height, fore, back, full_color) => {
  const bytes = new Uint8Array(width * height * 4)
  const foreground = rgb(fore)
  const background = rgb(back)
  for (let index = 0; index < width * height; index++) {
    const offset = index * 4
    const covered = mask === null ? (source === null || lit(source, offset) || source[offset + 3] > 0) : lit(mask, offset)
    if (!covered) continue
    const shape = lit(source, offset) ? foreground : background
    const color = full_color && source !== null ? { r: source[offset + 2], g: source[offset + 1], b: source[offset] } : shape
    bytes[offset] = color.b
    bytes[offset + 1] = color.g
    bytes[offset + 2] = color.r
    bytes[offset + 3] = FULL
  }
  return bytes
}

export const cursor_from_pixmaps = async (state, source, mask, fore, back, xhot = 0, yhot = 0) => {
  const renderer = renderer_of(state)
  if (renderer === null) return null
  const source_record = record_of(state, source)
  const mask_record = mask === 0 || mask === null || mask === undefined ? null : record_of(state, mask)
  const width = source_record?.width > 0 ? source_record.width : (mask_record?.width > 0 ? mask_record.width : CURSOR_WIDTH)
  const height = source_record?.height > 0 ? source_record.height : (mask_record?.height > 0 ? mask_record.height : CURSOR_HEIGHT)
  const source_pixels = await read_pixels(state, await image_of(state, source_record), width, height)
  const mask_pixels = mask_record === null ? null : await read_pixels(state, await image_of(state, mask_record), width, height)
  const bytes = cursor_bytes(source_pixels, mask_pixels, width, height, fore, back, (source_record?.depth ?? 0) >= 24)
  const image = upload_cursor(state, bytes, width, height)
  state.cursorImage = image
  state.cursorMask = null
  state.cursorHot = { x: xhot, y: yhot }
  state.cursor = { ...(state.cursor ?? {}), width, height, hotspotX: xhot, hotspotY: yhot }
  return image
}
