import { env, readFile, stat } from 'rt:io'
import { FD, waitAny } from 'rt:os'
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
  request,
  select_input,
  setup_request,
  u16,
  u32,
  ungrab_keyboard,
  unmap_window,
} from 'rt:x11/wire.js'
import { pixel_of } from '../bar/x11.js'
import { create_frames } from '../x11p/frames.js'
import { create_key_translator } from '../launcher/keymap.js'
import { decode_entries } from '../../tools/dm/xauth.js'
import { sleep } from '../tray/sleep.js'
import { as_false, as_true, the_error, the_null } from '../async.js'
const BACKGROUND = '#08080f', COOKIE_NAME = 'MIT-MAGIC-COOKIE-1', FIRST_KEYCODE = 8, KEYCODE_COUNT = 248
const X11_DIR = '/tmp/.X11-unix', DISPLAY_PATTERN = /^(?:unix\/)?([^:]*):(\d+)(?:\.\d+)?$/, SOCKET_PATTERN = /\/X(\d+)$/
const KEY_PRESS = 2, BUTTON_PRESS = 4, EXPOSE = 12, FAMILY_LOCAL = 256, FAMILY_WILD = 0xffff
const CREATE_PIXMAP = 53, CREATE_CURSOR = 93, CW_CURSOR = 0x4000, AUX_ID = 0x0f0000
const WAIT_EVENTS = FD.READABLE | FD.ERROR | FD.HANGUP
const wait_events = (connection, timeout) => {
  if (!(connection?.fd >= 0)) return Promise.resolve(false)
  const options = timeout === undefined || timeout === null ? {} : { timeout: Math.max(0, Math.trunc(timeout)) }
  return waitAny([{ fd: connection.fd, events: WAIT_EVENTS }], options)
    .then((ready) => Array.isArray(ready) && ready.length > 0, as_false)
}
export const default_sleep = sleep
export const exists = (path, stat_of) => Promise.resolve().then(() => stat_of(path)).then(as_true, as_false)
export const setup_with_auth = (name, data) => setup_request({ name, data })
const hide_cursor = (
  { window, root, pixmap, gc, cursor },
) => [
  request(CREATE_PIXMAP, 1, concat([u32(pixmap), u32(root), u16(1), u16(1)])),
  create_gc(gc, pixmap),
  put_image({ drawable: pixmap, gc, width: 1, height: 1, dst_y: 0, depth: 1, bytes: Uint8Array.of(0) }),
  request(
    CREATE_CURSOR,
    0,
    concat([u32(cursor), u32(pixmap), u32(0), u16(0), u16(0), u16(0), u16(0), u16(0), u16(0), u16(0), u16(0)]),
  ),
  change_window_attributes(window, CW_CURSOR, [cursor]),
]
export const socket_of_display = (display) => {
  const text = String(display ?? '')
  if (text.startsWith('/')) return text
  const match = DISPLAY_PATTERN.exec(text)
  return match === null || match[1] !== '' ? null : `${X11_DIR}/X${match[2]}`
}
const display_number = (display, socket) => {
  const from_display = DISPLAY_PATTERN.exec(String(display ?? ''))
  if (from_display !== null) return from_display[2]
  const from_socket = SOCKET_PATTERN.exec(String(socket ?? ''))
  return from_socket === null ? '0' : from_socket[1]
}
export const read_cookie = async (path, display, socket) => {
  if (path === null || path === undefined || path === '') return null
  const bytes = await readFile(path).catch(the_null)
  if (bytes === null) return null
  const entries = decode_entries(bytes)
  if (entries === null) return null
  const number = display_number(display, socket)
  const matches = entries.filter((entry) => entry.name === COOKIE_NAME && entry.number === number)
  return matches.find((entry) => entry.family === FAMILY_LOCAL) ??
    matches.find((entry) => entry.family === FAMILY_WILD) ?? matches[0] ?? null
}
export const wait_for_socket = async (
  path,
  { attempts = 160, delay = 25, stat_of = stat, sleep = default_sleep } = {},
) => {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (await exists(path, stat_of)) return true
    if (attempt + 1 < attempts) await sleep(delay)
  }
  return false
}
export const open_surface = async (
  { socket, display = null, auth_file = null, frames = null } = {},
) => {
  const authority = auth_file ?? env('XAUTHORITY') ?? null
  const cookie = await read_cookie(authority, display, socket)
  const connection = await connect({
    socket,
    display,
    auth: cookie === null ? false : { name: cookie.name ?? COOKIE_NAME, data: cookie.data },
    env: () => undefined,
  })
  const { screen } = connection, width = Math.max(1, screen.width), height = Math.max(1, screen.height)
  const window = connection.id_base | 1,
    pixmap = connection.id_base | AUX_ID,
    gc = connection.id_base | (AUX_ID + 1),
    cursor = connection.id_base | (AUX_ID + 2)
  const canvas = frames ?? create_frames({ connection_of: async () => connection })
  await connection.send(
    concat([
      create_window({ window, parent: connection.root, x: 0, y: 0, width, height, background: pixel_of(BACKGROUND) }),
      ...hide_cursor({ window, root: connection.root, pixmap, gc, cursor }),
      change_window_attributes(window, CW_OVERRIDE_REDIRECT, [1]),
      select_input(window, EVENT_MASK.KEY_PRESS | EVENT_MASK.EXPOSURE | EVENT_MASK.BUTTON_PRESS),
      map_window(window),
    ]),
  )
  await canvas.warm().catch(the_error)
  let mapping = null
  const translator = create_key_translator()
  const keymap = async () => {
    if (mapping !== null) return mapping
    const reply = await connection.roundtrip(get_keyboard_mapping(FIRST_KEYCODE, KEYCODE_COUNT))
    mapping = { first: FIRST_KEYCODE, ...keyboard_mapping(reply) }
    return mapping
  }
  const present = async (frame) => {
    const shown = await canvas.present({
      window,
      depth: connection.depth,
      width,
      height,
      stride: width * 4,
      bytes: frame,
      top: 0,
    }).catch(the_error)
    return !(shown instanceof Error || shown === false)
  }
  const pump = async () => {
    const messages = []
    for (const event of await connection.pump()) {
      if (event.type === 34) {
        mapping = null
        translator.reset()
        continue
      }
      if (event.type === KEY_PRESS) messages.push(translator.key(await keymap(), event))
      else if (event.type === EXPOSE) messages.push({ type: 'expose' })
      else if (event.type === BUTTON_PRESS) {
        messages.push({ type: 'click', x: event.x, y: event.y, button: event.detail })
      }
    }
    return messages
  }
  return {
    width,
    height,
    window,
    screen: { width, height },
    present,
    pump,
    grab: async () => {
      await keymap()
      return (await connection.roundtrip(grab_keyboard({ window })))[1] === 0
    },
    dismiss: async () => {
      await present(new Uint8Array(width * height * 4))
      await connection.send(ungrab_keyboard()).catch(the_error)
      return connection.send(unmap_window(window))
    },
    close: async () => {
      await canvas.close().catch(the_error)
      return connection.close()
    },
    alive: () => connection.alive(),
    wait: (timeout) => wait_events(connection, timeout),
  }
}
