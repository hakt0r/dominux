// surface — the launcher's own X11 window. It owns one override-redirect
// window, the keyboard grab and the PutImage loop; the toolbar-free path that
// makes a keystroke cost a rectangle fill instead of a page render. Creating it
// costs nothing the user sees, so a resident launcher keeps one ready and only
// maps it when asked.

import { open_channel } from '../bar/x11/channel.js'
import { pixel_of, roundtrip } from '../bar/x11.js'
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
  parse_setup,
  put_image,
  request_length,
  select_input,
  setup_request,
  ungrab_keyboard,
  unmap_window,
} from '../bar/x11/wire.js'
import { key_message } from './keymap.js'

const HEADER_BYTES = 24
const FIRST_KEYCODE = 8
const KEYCODE_COUNT = 248
const FALLBACK_BACKGROUND = '#12121d'

const read_setup_packet = async (channel) => {
  const prefix = await channel.receive(8)
  const words = prefix[6] | (prefix[7] << 8)
  return words === 0 ? prefix : concat([prefix, await channel.receive(words * 4)])
}

export const open_surface = async ({
  socket,
  width,
  height,
  title = 'dominux launcher',
  background = FALLBACK_BACKGROUND,
  visible = true,
}) => {
  const channel = await open_channel(socket)
  await channel.send(setup_request())
  const setup = parse_setup(await read_setup_packet(channel))
  const window = setup.id_base | 1
  const gc = setup.id_base | 2
  const x = Math.max(0, Math.floor((setup.width - width) / 2))
  const y = Math.max(0, Math.floor((setup.height - height) / 3))

  await channel.send(concat([
    create_window({ window, parent: setup.root, x, y, width, height, background: pixel_of(background) }),
    change_window_attributes(window, CW_OVERRIDE_REDIRECT, [1]),
    create_gc(gc, setup.root),
    select_input(window, EVENT_MASK.KEY_PRESS | EVENT_MASK.EXPOSURE),
    ...(visible ? [map_window(window)] : []),
  ]))

  const row_bytes = width * 4
  const budget = Math.max(row_bytes + 4, request_length(setup.max_request))
  const rows = Math.max(1, Math.floor((budget - HEADER_BYTES) / row_bytes))

  let mapping = null
  const keymap = async () => {
    if (mapping !== null) return mapping
    const reply = await roundtrip(channel, get_keyboard_mapping(FIRST_KEYCODE, KEYCODE_COUNT))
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
        depth: setup.depth,
        bytes: frame.subarray(from, from + count * row_bytes),
      }))
    }
    return packets
  }

  const present = async (frame, options = {}) => {
    const tail = options.map === true ? [map_window(window)] : options.unmap === true ? [unmap_window(window)] : []
    await channel.send(concat([...images(frame), ...tail]))
  }

  const pump = async () => {
    const events = await channel.pump()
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
    screen: { width: setup.width, height: setup.height },
    present,
    pump,
    grab: async () => {
      await keymap()
      const reply = await roundtrip(channel, grab_keyboard({ window }))
      return reply[1] === 0
    },
    ungrab: () => channel.send(ungrab_keyboard()),
    map: () => channel.send(map_window(window)),
    unmap: () => channel.send(unmap_window(window)),
    close: () => channel.close(),
    alive: () => channel.alive(),
  }
}
