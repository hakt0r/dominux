import { client_message, parse_event } from 'rt:x11/wire.js'

const OPCODE_ATOM = 0x1234
const DOCK_WINDOW = 0x55
const atoms = { _NET_SYSTEM_TRAY_OPCODE: OPCODE_ATOM }

const opcode_event = (opcode, window) =>
  parse_event(client_message({ window: DOCK_WINDOW, type: OPCODE_ATOM, format: 32, data: [0, opcode, window, 0, 0] }))

const notify = (type, window) => {
  const packet = new Uint8Array(32)
  packet[0] = type
  new DataView(packet.buffer).setUint32(8, window, true)
  return parse_event(packet)
}

const XEMBED_ATOM = 0x2222
const DATA_ATOM = 0x3333
const XEMBED_ATOMS = { _XEMBED: XEMBED_ATOM, _NET_SYSTEM_TRAY_OPCODE: OPCODE_ATOM }
const MESSAGE_ATOMS = {
  _NET_SYSTEM_TRAY_OPCODE: OPCODE_ATOM,
  _NET_SYSTEM_TRAY_MESSAGE_DATA: DATA_ATOM,
}

const xembed_event = (data) => parse_event(client_message({ window: DOCK_WINDOW, type: XEMBED_ATOM, format: 32, data }))

const unmap_event = (window, from_configure = 0) => {
  const packet = new Uint8Array(32)
  packet[0] = 18
  new DataView(packet.buffer).setUint32(8, window, true)
  packet[12] = from_configure
  return parse_event(packet)
}

export {
  atoms,
  DATA_ATOM,
  DOCK_WINDOW,
  MESSAGE_ATOMS,
  notify,
  OPCODE_ATOM,
  opcode_event,
  unmap_event,
  XEMBED_ATOM,
  XEMBED_ATOMS,
  xembed_event,
}
