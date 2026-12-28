import { assert, test } from 'test:runner'
import { cursor_from_pixmaps, set_cursor } from '../src/backend/cursor.js'
import { BUILTIN_SHAPES } from '../src/backend/cursor-art.js'
import { drawable_destroy, drawable_image } from '../src/server/drawables.js'
import { renderer_of } from '../src/server/render_ops.js'
import { create_state } from '../src/server/state.js'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { apply_cursor } from 'rt:x11/server/core/cursor.js'
import {
  active_cursor_name,
  change_cursor,
  change_cursor_by_name,
  get_cursor_name,
  set_cursor_name,
} from '../../../js/rt/x11/server/ext/xfixes-cursor.js'
import { reader } from 'rt:x11/server/protocol/reader.js'
import { open_client, request, send, u16, u32 } from './wire.js'

export const headless = () => {
  const state = create_state({ width: 64, height: 64 })
  state.backend = { headless: true, display: { poll_fds: [] } }
  state.input.pointer = { x: 20, y: 20 }
  return state
}

export let next_pixmap = 0x640000
export let next_picture = 0x650000
export let next_cursor = 0x660000

export const pixel_at = (bytes, width, x, y) => [...bytes.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)]
export const alpha_at = (bytes, width, x, y) => bytes[(y * width + x) * 4 + 3]

export const upload_pixmap = async (state, width, height, depth, bytes) => {
  const record = { type: 'pixmap', id: next_pixmap++, width, height, depth, attributes: {}, children: [] }
  state.resources.set(record.id, record)
  await renderer_of(state).upload(drawable_image(state, record), {
    x: 0,
    y: 0,
    width,
    height,
    stride: width * 4,
    bytes: Uint8Array.from(bytes),
  })
  return record
}

export const picture_of = (state, pixmap) => {
  const record = {
    type: 'picture',
    id: next_picture++,
    drawable: pixmap.id,
    drawableRecord: pixmap,
    depth: pixmap.depth,
    width: pixmap.width,
    height: pixmap.height,
    format: 4,
    values: {},
  }
  state.resources.set(record.id, record)
  return record
}

export const make_cursor = (state, kind, source, x, y, extra = {}) => {
  const record = { type: 'cursor', kind, id: next_cursor++, owner: 1, source, x, y, ...extra }
  state.resources.set(record.id, record)
  return record
}

export const ctx_of = (state) => ({
  state,
  client: { id: 1 },
  res: (id, type) => {
    const record = state.resources.get(id) ?? null
    return record !== null && record.type === type ? record : null
  },
  error: (code, value) => ({ error: code, value }),
  reply: (depth, write) => ({ depth, write }),
  atom: (name) => name.length,
})

export const edge_pixels = (shape) => {
  let edges = 0
  let opaque = 0
  for (let index = 3; index < shape.bytes.length; index += 4) {
    const alpha = shape.bytes[index]
    if (alpha > 0 && alpha < 255) edges++
    if (alpha === 255) opaque++
  }
  return { edges, opaque }
}
