import {
  change_window_attributes,
  concat,
  configure_window,
  create_gc,
  create_window,
  destroy_window,
  i16,
  map_window,
  put_image,
  query_extension,
  query_extension_reply,
  request,
  u8,
  u32,
  unmap_window,
} from 'rt:x11/wire.js'
import { the_error, the_null } from '../async.js'
const TOOLTIP_WINDOW_OFFSET = 2, TOOLTIP_GC_OFFSET = 0x0e0000
const FREE_GC = 60, SHAPE_RECTANGLES = 1, SHAPE_OP_SET = 0, SHAPE_KIND_INPUT = 2, CW_BACK_PIXMAP = 1
const REQUEST_MARGIN = 64, DEFAULT_MAX_REQUEST = 65535
const send = (connection, packet) => Promise.resolve().then(() => connection.send(packet)).catch(the_error)
const no_background = (window) => change_window_attributes(window, CW_BACK_PIXMAP, [0])
const shape_major = async (connection) => {
  const reply = await connection.roundtrip(query_extension('SHAPE')).catch(the_null)
  if (reply === null) return 0
  const info = query_extension_reply(reply)
  return info.present ? info.major : 0
}
const input_shape = (major, window) =>
  request(
    major,
    SHAPE_RECTANGLES,
    concat([u8(SHAPE_OP_SET), u8(SHAPE_KIND_INPUT), u8(0), u8(0), u32(window), i16(0), i16(0)]),
  )
const put_bands = async (state, pixels, width, height) => {
  const room = Math.max(REQUEST_MARGIN, (state.max_request ?? DEFAULT_MAX_REQUEST) * 4 - REQUEST_MARGIN),
    row_bytes = width * 4,
    rows = Math.max(1, Math.floor(room / row_bytes))
  for (let top = 0; top < height; top += rows) {
    const count = Math.min(rows, height - top)
    const sent = await send(
      state.connection,
      put_image({
        drawable: state.window,
        gc: state.gc,
        width,
        height: count,
        dst_x: 0,
        dst_y: top,
        depth: state.depth,
        bytes: pixels.subarray(top * row_bytes, (top + count) * row_bytes),
      }),
    )
    if (sent instanceof Error) return sent
  }
  return null
}
export const create_tooltip_window = async (
  { connection, id_base = 0, root = 0, depth = 24, window: explicit = null } = {},
) => {
  const shape = await shape_major(connection),
    window = explicit === null ? (id_base | TOOLTIP_WINDOW_OFFSET) >>> 0 : explicit >>> 0,
    gc = (id_base | TOOLTIP_GC_OFFSET) >>> 0,
    state = {
      connection,
      window,
      gc,
      depth,
      max_request: connection.max_request,
      shown: false,
      key: null,
      x: 0,
      y: 0,
      width: 1,
      height: 1,
    }
  const created = await send(
    connection,
    concat([
      create_window({
        window,
        parent: root,
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        background: 0,
        override_redirect: true,
        event_mask: 0,
      }),
      no_background(window),
      create_gc(gc, root),
      shape === 0 ? new Uint8Array(0) : input_shape(shape, window),
    ]),
  )
  if (created instanceof Error) return created
  const show = async ({ x, y, width, height, pixels, key }) => {
    const resized = width !== state.width || height !== state.height,
      moved = resized || x !== state.x || y !== state.y
    if (moved) {
      const configured = await send(connection, configure_window(window, { x, y, width, height, stack_mode: 0 }))
      if (configured instanceof Error) return configured
      state.x = x
      state.y = y
      state.width = width
      state.height = height
    }
    if (resized || key !== state.key) {
      const painted = await put_bands(state, pixels, width, height)
      if (painted instanceof Error) return painted
      state.key = key
    }
    if (!state.shown) {
      const mapped = await send(connection, map_window(window))
      if (mapped instanceof Error) return mapped
      const raised = await send(connection, configure_window(window, { stack_mode: 0 }))
      if (raised instanceof Error) return raised
      state.shown = true
    }
    return true
  }
  const hide = async () => {
    if (!state.shown) return true
    const unmapped = await send(connection, unmap_window(window))
    if (unmapped instanceof Error) return unmapped
    state.shown = false
    state.key = null
    return true
  }
  const close = async () =>
    send(connection, concat([destroy_window(window), request(FREE_GC, 0, u32(gc))]))
  return { window, gc, show, hide, close }
}
