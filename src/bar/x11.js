import { env, appendFile } from 'rt:io'
import { rgb } from './theme.js'
import { open_channel } from './x11/channel.js'
import { concat, create_gc, create_window, get_input_focus, intern_atom, map_window } from './x11/wire.js'
import {
  change_property_string,
  change_property_u32,
  parse_setup,
  put_image,
  request_length,
  setup_request,
} from './x11/wire.js'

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
const noop = () => {}
const env_debug = () => env('DOMINUX_BAR_DEBUG') === '1'
const debug = (message) => (env_debug() ? appendFile('/tmp/bar-debug.log', `${message}\n`).catch(noop) : Promise.resolve())

const pixel_of = (value) => {
  const [red, green, blue] = rgb(value)
  return ((red << 16) | (green << 8) | blue) >>> 0
}

const error_text = (packet) => {
  const code = packet[1]
  const sequence = packet[2] | (packet[3] << 8)
  const value = (packet[4] | (packet[5] << 8) | (packet[6] << 16) | (packet[7] << 24)) >>> 0
  return `X error code=${code} seq=${sequence} value=${value}`
}

const roundtrip = async (channel, packet) => {
  await channel.send(packet)
  for (;;) {
    const reply = await channel.read_packet()
    if (reply[0] === 1) return reply
    if (reply[0] === 0) throw new Error(`dominux bar: ${error_text(reply)}`)
  }
}

const intern_all = async (channel, names) => {
  const atoms = {}
  for (const name of names) {
    const reply = await roundtrip(channel, intern_atom(name))
    atoms[name] = new DataView(reply.buffer, reply.byteOffset, reply.byteLength).getUint32(8, true)
  }
  return atoms
}

const drain = async (channel) => {
  for (;;) {
    const packet = await channel.read_packet()
    if (packet[0] === 0) console.error(`dominux bar: ${error_text(packet)}`)
  }
}

const strut_values = (width, height, position) =>
  position === 'bottom'
    ? [0, 0, 0, height, 0, 0, 0, 0, 0, 0, 0, width - 1]
    : [0, 0, height, 0, 0, 0, 0, 0, 0, width - 1, 0, 0]

const strut_edges = (height, position) =>
  position === 'bottom' ? [0, 0, 0, height] : [0, 0, height, 0]

const read_setup_packet = async (channel) => {
  const prefix = await channel.receive(8)
  const words = prefix[6] | (prefix[7] << 8)
  return words === 0 ? prefix : concat([prefix, await channel.receive(words * 4)])
}

export const connect_surface = async ({ socket, title = 'dominux bar', width = 0, height = 24, position = 'top', background = '#12121d' }) => {
  const channel = await open_channel(socket)
  await debug('channel open')
  await channel.send(setup_request())
  await debug('setup sent')
  const setup = parse_setup(await read_setup_packet(channel))
  await debug(`setup root=${setup.root} ${setup.width}x${setup.height} depth=${setup.depth}`)
  const surface_width = width > 0 ? Math.min(width, setup.width) : setup.width
  const surface_height = Math.max(1, height)
  const atoms = await intern_all(channel, ATOM_NAMES)
  await debug('atoms interned')
  const window = setup.id_base | 1
  const gc = setup.id_base | 2
  const origin_y = position === 'bottom' ? Math.max(0, setup.height - surface_height) : 0

  await channel.send(concat([
    create_window({ window, parent: setup.root, y: origin_y, width: surface_width, height: surface_height, background: pixel_of(background) }),
    create_gc(gc, setup.root),
    change_property_u32(window, atoms['_NET_WM_WINDOW_TYPE'], atoms.ATOM, [atoms['_NET_WM_WINDOW_TYPE_DOCK']]),
    change_property_u32(window, atoms['_NET_WM_STRUT_PARTIAL'], atoms.CARDINAL, strut_values(surface_width, surface_height, position)),
    change_property_u32(window, atoms['_NET_WM_STRUT'], atoms.CARDINAL, strut_edges(surface_height, position)),
    change_property_string(window, atoms['_NET_WM_NAME'], atoms.UTF8_STRING, title),
    change_property_string(window, atoms.WM_NAME, atoms.STRING, title),
    map_window(window),
    get_input_focus(),
  ]))
  await debug('requests sent')
  const sync = await channel.read_packet()
  await debug(`mapped window=${window} sync=${sync[0]}`)
  if (sync[0] === 0) throw new Error(`dominux bar: ${error_text(sync)}`)

  const row_bytes = surface_width * 4
  const budget = Math.max(row_bytes + 4, request_length(setup.max_request))
  const rows = Math.max(1, Math.floor((budget - HEADER_BYTES) / row_bytes))

  const present = async (frame) => {
    for (let y = 0; y < surface_height; y += rows) {
      const count = Math.min(rows, surface_height - y)
      const from = y * row_bytes
      await channel.send(put_image({
        drawable: window,
        gc,
        width: surface_width,
        height: count,
        dst_y: y,
        depth: setup.depth,
        bytes: frame.subarray(from, from + count * row_bytes),
      }))
    }
  }

  drain(channel).catch(noop)

  return {
    width: surface_width,
    height: surface_height,
    depth: setup.depth,
    window,
    present,
    close: () => channel.close(),
  }
}
