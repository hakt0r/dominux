import { expect_block } from 'rt:os'
import { rgb } from './theme.js'
import { connect } from 'rt:x11'
import { strut_edges, strut_values } from './outputs.js'
import {
  change_property_string,
  change_property_u32,
  concat,
  create_window,
  EVENT_MASK,
  get_input_focus,
  map_window,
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
export const pixel_of = (value) => {
  const [red, green, blue] = rgb(value)
  return ((red << 16) | (green << 8) | blue) >>> 0
}
export const visual_for_depth = (depths = [], depth = 32) => {
  const entry = (Array.isArray(depths) ? depths : []).find((item) => item?.depth === depth)
  const visuals = Array.isArray(entry?.visuals) ? entry.visuals : []
  const chosen = visuals.find((visual) => visual.class === 4) ?? visuals[0]
  return chosen === undefined ? 0 : Number(chosen.id) >>> 0
}
export const connect_surface = async (
  { socket, title = 'dominux bar', x = 0, y = null, width = 0, height = 24, position = 'top', background = '#12121d' },
) => {
  const shim = await load_shim(), connection = await connect({ socket, shim }), { screen } = connection
  const surface_width = width > 0 ? Math.min(width, Math.max(1, screen.width - x)) : Math.max(1, screen.width - x)
  const surface_height = Math.max(1, height),
    atoms = await connection.intern_atoms(ATOM_NAMES),
    window = connection.id_base | 1
  const fallback_y = position === 'bottom' ? Math.max(0, screen.height - surface_height) : 0
  const origin_y = y === null || y === undefined ? fallback_y : y,
    geometry = { x, y: origin_y, width: surface_width, height: surface_height }
  await connection.send(
    concat([
      create_window({
        window,
        parent: connection.root,
        x,
        y: origin_y,
        width: surface_width,
        height: surface_height,
        background: pixel_of(background),
      }),
      change_property_u32(window, atoms['_NET_WM_WINDOW_TYPE'], atoms.ATOM, [atoms['_NET_WM_WINDOW_TYPE_DOCK']]),
      change_property_u32(window, atoms['_NET_WM_STRUT_PARTIAL'], atoms.CARDINAL, strut_values(geometry, position)),
      change_property_u32(window, atoms['_NET_WM_STRUT'], atoms.CARDINAL, strut_edges(surface_height, position)),
      change_property_string(window, atoms['_NET_WM_NAME'], atoms.UTF8_STRING, title),
      change_property_string(window, atoms.WM_NAME, atoms.STRING, title),
      select_input(
        window,
        EVENT_MASK.BUTTON_PRESS | EVENT_MASK.BUTTON_RELEASE | EVENT_MASK.POINTER_MOTION | EVENT_MASK.LEAVE_WINDOW |
          EVENT_MASK.EXPOSURE,
      ),
      map_window(window),
    ]),
  )
  await connection.roundtrip(get_input_focus())
  return {
    ...geometry,
    screen_width: screen.width,
    screen_height: screen.height,
    depth: connection.depth,
    window,
    root: connection.root,
    screen: screen.index,
    visual: connection.visual,
    id_base: connection.id_base,
    connection,
    channel: connection.channel,
    pump: () => connection.pump(),
    wait: (ms) => {
      expect_block(ms + 5)
      return connection.wait(ms)
    },
    close: () => connection.close(),
  }
}
