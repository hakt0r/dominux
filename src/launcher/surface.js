// surface — the launcher's own X11 window. It owns one override-redirect
// window, the keyboard grab and the PutImage loop; the toolbar-free path that
// makes a keystroke cost a rectangle fill instead of a page render.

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
    map_window(window),
  ]))
  const grabbed = await roundtrip(channel, grab_keyboard({ window }))
  if (grabbed[1] !== 0) throw new Error(`dominux launcher: keyboard grab refused (status ${grabbed[1]})`)
  const mappingReply = await roundtrip(channel, get_keyboard_mapping(FIRST_KEYCODE, KEYCODE_COUNT))
  const mapping = { first: FIRST_KEYCODE, ...keyboard_mapping(mappingReply) }

  const row_bytes = width * 4
  const budget = Math.max(row_bytes + 4, request_length(setup.max_request))
  const rows = Math.max(1, Math.floor((budget - HEADER_BYTES) / row_bytes))

  const present = async (frame) => {
    for (let row = 0; row < height; row += rows) {
      const count = Math.min(rows, height - row)
      const from = row * row_bytes
      await channel.send(put_image({
        drawable: window,
        gc,
        width,
        height: count,
        dst_y: row,
        depth: setup.depth,
        bytes: frame.subarray(from, from + count * row_bytes),
      }))
    }
  }

  const pump = async () => {
    const events = await channel.pump()
    const messages = []
    for (const event of events) {
      if (event.type === 2) messages.push(key_message(mapping, event))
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
    close: () => channel.close(),
  }
}
