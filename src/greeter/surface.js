// surface — the greeter's own X11 window: override-redirect, full screen, one
// keyboard grab. The frame goes through the same GPU canvas as the launcher and
// the bar; X is only the transport.

import { env, readFile, stat } from 'rt:io'
import { roundtrip } from 'rt:x11'
import { concat, parse_setup, setup_request } from 'rt:x11/wire.js'
import {
  change_window_attributes,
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
  u16,
  u32,
  ungrab_keyboard,
  unmap_window,
} from 'rt:x11/wire.js'
import { pixel_of } from '../bar/x11.js'
import { load_shim } from '../backend/shim.js'
import { create_frames } from '../x11p/frames.js'
import { create_key_translator } from '../launcher/keymap.js'
import { decode_entries } from '../../tools/dm/xauth.js'
import { open_channel } from './channel.js'

const BACKGROUND = '#08080f'
const COOKIE_NAME = 'MIT-MAGIC-COOKIE-1'
const FIRST_KEYCODE = 8
const KEYCODE_COUNT = 248
const X11_DIR = '/tmp/.X11-unix'
const DISPLAY_PATTERN = /^(?:unix\/)?([^:]*):(\d+)(?:\.\d+)?$/
const SOCKET_PATTERN = /\/X(\d+)$/
const KEY_PRESS = 2
const EXPOSE = 12
const FAMILY_LOCAL = 256
const FAMILY_WILD = 0xffff
const CREATE_PIXMAP = 53
const CREATE_CURSOR = 93
const CW_CURSOR = 0x4000
const AUX_ID = 0x0f0000
const the_error = (error) => error
const the_null = () => null
const default_sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const exists = (path, stat_of) => Promise.resolve().then(() => stat_of(path)).then(() => true, () => false)

const pad4 = (length) => (4 - (length & 3)) & 3

export const setup_with_auth = (name, data) => {
  const name_bytes = new TextEncoder().encode(name)
  const name_pad = pad4(name_bytes.length)
  const data_pad = pad4(data.length)
  const bytes = new Uint8Array(12 + name_bytes.length + name_pad + data.length + data_pad)
  const view = new DataView(bytes.buffer)
  view.setUint8(0, 0x6c)
  view.setUint16(2, 11, true)
  view.setUint16(6, name_bytes.length, true)
  view.setUint16(8, data.length, true)
  bytes.set(name_bytes, 12)
  bytes.set(data, 12 + name_bytes.length + name_pad)
  return bytes
}

const setup_packet = (cookie) =>
  cookie === null ? setup_request() : setup_with_auth(cookie.name ?? COOKIE_NAME, cookie.data)

const read_setup_reply = async (channel) => {
  const prefix = await channel.receive(8)
  const words = prefix[6] | (prefix[7] << 8)
  return words === 0 ? prefix : concat([prefix, await channel.receive(words * 4)])
}

const connection_of = (socket, channel, setup) => ({
  socket,
  shim: channel.shim,
  fd: channel.fd,
  channel,
  screen: {
    index: setup.screen,
    width: setup.width,
    height: setup.height,
    root: setup.root,
    visual: setup.visual,
    depth: setup.depth,
  },
  root: setup.root,
  id_base: setup.id_base,
  id_mask: setup.id_mask,
  visual: setup.visual,
  depth: setup.depth,
  max_request: setup.max_request,
  send: (packet) => channel.send(packet),
  roundtrip: (packet) => roundtrip(channel, packet),
  pump: () => channel.pump(),
  close: () => channel.close(),
  alive: () => channel.alive(),
})

const create_pixmap = ({ pixmap, drawable }) =>
  request(CREATE_PIXMAP, 1, concat([u32(pixmap), u32(drawable), u16(1), u16(1)]))

const create_blank_cursor = ({ cursor, source }) =>
  request(CREATE_CURSOR, 0, concat([
    u32(cursor), u32(source), u32(0),
    u16(0), u16(0), u16(0),
    u16(0), u16(0), u16(0),
    u16(0), u16(0),
  ]))

const hide_cursor = ({ window, root, pixmap, gc, cursor }) => [
  create_pixmap({ pixmap, drawable: root }),
  create_gc(gc, pixmap),
  put_image({ drawable: pixmap, gc, width: 1, height: 1, dst_y: 0, depth: 1, bytes: Uint8Array.of(0) }),
  create_blank_cursor({ cursor, source: pixmap }),
  change_window_attributes(window, CW_CURSOR, [cursor]),
]

export const socket_of_display = (display) => {
  const text = String(display ?? '')
  if (text.startsWith('/')) return text
  const match = DISPLAY_PATTERN.exec(text)
  if (match === null || match[1] !== '') return null
  return `${X11_DIR}/X${match[2]}`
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
  return matches.find((entry) => entry.family === FAMILY_LOCAL)
    ?? matches.find((entry) => entry.family === FAMILY_WILD)
    ?? matches[0]
    ?? null
}

export const wait_for_socket = async (path, {
  attempts = 40,
  delay = 100,
  stat_of = stat,
  sleep = default_sleep,
} = {}) => {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (await exists(path, stat_of)) return true
    await sleep(delay)
  }
  return false
}

export const open_surface = async ({
  socket,
  display = null,
  auth_file = null,
  shim = null,
  channel_of = open_channel,
  frames = null,
} = {}) => {
  const library = shim ?? await load_shim()
  const authority = auth_file ?? env('XAUTHORITY') ?? null
  const cookie = await read_cookie(authority, display, socket)
  const channel = await channel_of(socket, library)
  await channel.send(setup_packet(cookie))
  const connection = connection_of(socket, channel, parse_setup(await read_setup_reply(channel)))
  const { screen } = connection
  const width = Math.max(1, screen.width)
  const height = Math.max(1, screen.height)
  const window = connection.id_base | 1
  const pixmap = connection.id_base | AUX_ID
  const gc = connection.id_base | (AUX_ID + 1)
  const cursor = connection.id_base | (AUX_ID + 2)
  const canvas = frames ?? create_frames({ connection_of: async () => connection })

  await connection.send(concat([
    create_window({ window, parent: connection.root, x: 0, y: 0, width, height, background: pixel_of(BACKGROUND) }),
    ...hide_cursor({ window, root: connection.root, pixmap, gc, cursor }),
    change_window_attributes(window, CW_OVERRIDE_REDIRECT, [1]),
    select_input(window, EVENT_MASK.KEY_PRESS | EVENT_MASK.EXPOSURE),
    map_window(window),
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

  const present = async (frame) => {
    const shown = await canvas
      .present({ window, depth: connection.depth, width, height, stride: width * 4, bytes: frame, top: 0 })
      .catch(the_error)
    return shown instanceof Error || shown === false ? false : true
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
      if (event.type === KEY_PRESS) messages.push(translator.key(await keymap(), event))
      else if (event.type === EXPOSE) messages.push({ type: 'expose' })
    }
    return messages
  }

  const ungrab = () => connection.send(ungrab_keyboard())

  return {
    width,
    height,
    window,
    screen: { width, height },
    present,
    pump,
    grab: async () => {
      await keymap()
      const reply = await connection.roundtrip(grab_keyboard({ window }))
      return reply[1] === 0
    },
    dismiss: async () => {
      await present(new Uint8Array(width * height * 4))
      await ungrab().catch(the_error)
      return connection.send(unmap_window(window))
    },
    close: async () => {
      await canvas.close().catch(the_error)
      return connection.close()
    },
    alive: () => connection.alive(),
  }
}
