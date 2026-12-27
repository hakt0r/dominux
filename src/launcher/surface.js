// surface — the launcher's own X11 window. It owns one override-redirect
// window, the keyboard grab and the DRI3/Present ring shared with the tray
// popup; the toolbar-free path that makes a keystroke a texture upload instead
// of a page render. Creating it costs nothing the user sees, so a resident
// launcher keeps one ready, paints it hidden and only maps it when asked.

import { expect_block } from 'rt:os'
import { connect } from 'rt:x11'
import {
  change_window_attributes,
  concat,
  create_window,
  CW_OVERRIDE_REDIRECT,
  EVENT_MASK,
  get_keyboard_mapping,
  grab_keyboard,
  keyboard_mapping,
  map_window,
  select_input,
  ungrab_keyboard,
  unmap_window,
} from 'rt:x11/wire.js'
import { pixel_of } from '../bar/x11.js'
import { load_shim } from '../backend/shim.js'
import { create_frames } from '../x11p/frames.js'
import { create_key_translator } from './keymap.js'

const FIRST_KEYCODE = 8
const KEYCODE_COUNT = 248
const FALLBACK_BACKGROUND = '#12121d'
const the_error = (error) => error

export const open_surface = async ({
  socket,
  width,
  height,
  title = 'dominux launcher',
  background = FALLBACK_BACKGROUND,
  visible = true,
  shim = null,
  connect_of = connect,
  frames = null,
}) => {
  const library = shim ?? await load_shim()
  const connection = await connect_of({ socket, shim: library })
  const { screen } = connection
  const window = connection.id_base | 1
  const x = Math.max(0, Math.floor((screen.width - width) / 2))
  const y = Math.max(0, Math.floor((screen.height - height) / 3))
  const canvas = frames ?? create_frames({ connection_of: async () => connection })

  await connection.send(concat([
    create_window({ window, parent: connection.root, x, y, width, height, background: pixel_of(background) }),
    change_window_attributes(window, CW_OVERRIDE_REDIRECT, [1]),
    select_input(window, EVENT_MASK.KEY_PRESS | EVENT_MASK.EXPOSURE),
    ...(visible ? [map_window(window)] : []),
  ]))
  await canvas.warm().catch(the_error)

  let mapping = null
  const translator = create_key_translator()
  const keymap = async () => {
    if (mapping !== null) return mapping
    const reply = await connection.roundtrip(get_keyboard_mapping(FIRST_KEYCODE, KEYCODE_COUNT))
    mapping = { first: FIRST_KEYCODE, ...keyboard_mapping(reply) }
    return mapping
  }

  const present = async (frame, options = {}) => {
    const shown = await canvas
      .present({ window, depth: connection.depth, width, height, stride: width * 4, bytes: frame, top: 0 })
      .catch(the_error)
    if (shown instanceof Error || shown === false) return false
    const tail = options.map === true ? [map_window(window)] : options.unmap === true ? [unmap_window(window)] : []
    if (tail.length > 0) await connection.send(concat(tail))
    return true
  }

  const pump = async () => {
    const events = await connection.pump()
    const messages = []
    for (const event of events) {
      if (event.type === 34) {
        mapping = null
        translator.reset()
        continue
      }
      if (event.type === 2) messages.push(translator.key(await keymap(), event))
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
    close: async () => {
      await canvas.close().catch(the_error)
      return connection.close()
    },
    alive: () => connection.alive(),
    wait: (ms) => {
      expect_block(ms + 5)
      return connection.wait(ms)
    },
  }
}
