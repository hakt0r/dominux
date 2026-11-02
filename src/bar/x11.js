import { rgb } from './theme.js'
import { connect } from 'rt:x11'
import {
  change_property_string,
  change_property_u32,
  concat,
  create_gc,
  create_window,
  EVENT_MASK,
  get_input_focus,
  map_window,
  put_image,
  request_length,
  select_input,
} from 'rt:x11/wire.js'
import { load_shim } from '../backend/shim.js'

const ATOM_NAMES = [
  'ATOM',
  'CARDINAL',
  'STRING',
  'UTF8_STRING',
  'WM_NAME',
  '_NET_WM_NAME',
  '_NET_WM_WINDOW_TYPE',
  '_NET_WM_WINDOW_TYPE_DOCK',
  '_NET_WM_STRUT',
  '_NET_WM_STRUT_PARTIAL',
]

const HEADER_BYTES = 24

export const pixel_of = (value) => {
  const [red, green, blue] = rgb(value)
  return ((red << 16) | (green << 8) | blue) >>> 0
}

const strut_values = (width, height, position) =>
  position === 'bottom'
    ? [0, 0, 0, height, 0, 0, 0, 0, 0, 0, 0, width - 1]
    : [0, 0, height, 0, 0, 0, 0, 0, 0, width - 1, 0, 0]

const strut_edges = (height, position) =>
  position === 'bottom' ? [0, 0, 0, height] : [0, 0, height, 0]

export const connect_surface = async ({ socket, title = 'dominux bar', width = 0, height = 24, position = 'top', background = '#12121d' }) => {
  const shim = await load_shim()
  const connection = await connect({ socket, shim })
  const { screen } = connection
  const surface_width = width > 0 ? Math.min(width, screen.width) : screen.width
  const surface_height = Math.max(1, height)
  const atoms = await connection.intern_atoms(ATOM_NAMES)
  const window = connection.id_base | 1
  const gc = connection.id_base | 2
  const origin_y = position === 'bottom' ? Math.max(0, screen.height - surface_height) : 0

  await connection.send(concat([
    create_window({ window, parent: connection.root, y: origin_y, width: surface_width, height: surface_height, background: pixel_of(background) }),
    create_gc(gc, connection.root),
    change_property_u32(window, atoms['_NET_WM_WINDOW_TYPE'], atoms.ATOM, [atoms['_NET_WM_WINDOW_TYPE_DOCK']]),
    change_property_u32(window, atoms['_NET_WM_STRUT_PARTIAL'], atoms.CARDINAL, strut_values(surface_width, surface_height, position)),
    change_property_u32(window, atoms['_NET_WM_STRUT'], atoms.CARDINAL, strut_edges(surface_height, position)),
    change_property_string(window, atoms['_NET_WM_NAME'], atoms.UTF8_STRING, title),
    change_property_string(window, atoms.WM_NAME, atoms.STRING, title),
    select_input(window, EVENT_MASK.BUTTON_PRESS | EVENT_MASK.BUTTON_RELEASE | EVENT_MASK.EXPOSURE),
    map_window(window),
  ]))
  await connection.roundtrip(get_input_focus())

  const row_bytes = surface_width * 4
  const budget = Math.max(row_bytes + 4, request_length(connection.max_request))
  const rows = Math.max(1, Math.floor((budget - HEADER_BYTES) / row_bytes))

  const present = async (frame) => {
    for (let y = 0; y < surface_height; y += rows) {
      const count = Math.min(rows, surface_height - y)
      const from = y * row_bytes
      await connection.send(put_image({
        drawable: window,
        gc,
        width: surface_width,
        height: count,
        dst_y: y,
        depth: connection.depth,
        bytes: frame.subarray(from, from + count * row_bytes),
      }))
    }
  }

  return {
    width: surface_width,
    height: surface_height,
    screen_width: screen.width,
    screen_height: screen.height,
    depth: connection.depth,
    window,
    root: connection.root,
    screen: screen.index,
    visual: connection.visual,
    id_base: connection.id_base,
    channel: connection.channel,
    present,
    pump: () => connection.pump(),
    close: () => connection.close(),
  }
}
