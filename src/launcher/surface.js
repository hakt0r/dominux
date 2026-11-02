// surface — the launcher's own X11 window. It owns one override-redirect
// window, the keyboard grab and the PutImage loop; the toolbar-free path that
// makes a keystroke cost a rectangle fill instead of a page render. Creating it
// costs nothing the user sees, so a resident launcher keeps one ready and only
// maps it when asked.

import { connect } from 'rt:x11'
import {
  change_window_attributes,
  concat,
  create_gc,
  create_window,
  CW_OVERRIDE_REDIRECT,
  EVENT_MASK,
  get_keyboard_mapping,
  grab_keyboard,
  keyboard_mapping,
  map_window,
  put_image,
  request_length,
  select_input,
  ungrab_keyboard,
  unmap_window,
} from 'rt:x11/wire.js'
import { pixel_of } from '../bar/x11.js'
import { load_shim } from '../backend/shim.js'
import { key_message } from './keymap.js'

const HEADER_BYTES = 24
const FIRST_KEYCODE = 8
const KEYCODE_COUNT = 248
const FALLBACK_BACKGROUND = '#12121d'

export const open_surface = async ({
  socket,
  width,
  height,
  title = 'dominux launcher',
  background = FALLBACK_BACKGROUND,
  visible = true,
}) => {
  const shim = await load_shim()
  const connection = await connect({ socket, shim })
  const { screen } = connection
  const window = connection.id_base | 1
  const gc = connection.id_base | 2
  const x = Math.max(0, Math.floor((screen.width - width) / 2))
  const y = Math.max(0, Math.floor((screen.height - height) / 3))

  await connection.send(concat([
    create_window({ window, parent: connection.root, x, y, width, height, background: pixel_of(background) }),
    change_window_attributes(window, CW_OVERRIDE_REDIRECT, [1]),
    create_gc(gc, connection.root),
    select_input(window, EVENT_MASK.KEY_PRESS | EVENT_MASK.EXPOSURE),
    ...(visible ? [map_window(window)] : []),
  ]))

  const row_bytes = width * 4
  const budget = Math.max(row_bytes + 4, request_length(connection.max_request))
  const rows = Math.max(1, Math.floor((budget - HEADER_BYTES) / row_bytes))

  let mapping = null
  const keymap = async () => {
    if (mapping !== null) return mapping
    const reply = await connection.roundtrip(get_keyboard_mapping(FIRST_KEYCODE, KEYCODE_COUNT))
    mapping = { first: FIRST_KEYCODE, ...keyboard_mapping(reply) }
    return mapping
  }

  const images = (frame) => {
    const packets = []
    for (let row = 0; row < height; row += rows) {
      const count = Math.min(rows, height - row)
      const from = row * row_bytes
      packets.push(put_image({
        drawable: window,
        gc,
        width,
        height: count,
        dst_y: row,
        depth: connection.depth,
        bytes: frame.subarray(from, from + count * row_bytes),
      }))
    }
    return packets
  }

  const present = async (frame, options = {}) => {
    const tail = options.map === true ? [map_window(window)] : options.unmap === true ? [unmap_window(window)] : []
    await connection.send(concat([...images(frame), ...tail]))
  }

  const pump = async () => {
    const events = await connection.pump()
    const keys = await keymap()
    const messages = []
    for (const event of events) {
      if (event.type === 2) messages.push(key_message(keys, event))
      else if (event.type === 12 || event.type === 0) messages.push(event)
    }
    return messages
  }

  return {
    width,
    height,
    title,
    window,
    screen: { width: screen.width, height: screen.height },
    present,
    pump,
    grab: async () => {
      await keymap()
      const reply = await connection.roundtrip(grab_keyboard({ window }))
      return reply[1] === 0
    },
    ungrab: () => connection.send(ungrab_keyboard()),
    map: () => connection.send(map_window(window)),
    unmap: () => connection.send(unmap_window(window)),
    close: () => connection.close(),
    alive: () => connection.alive(),
  }
}
