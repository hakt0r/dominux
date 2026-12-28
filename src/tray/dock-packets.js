import { client_message, send_event } from 'rt:x11/wire.js'
import { configure_window, ungrab_key_request } from './xembed-wire.js'
export const xembed_packet = (type, icon, data) =>
  send_event({ destination: icon, event_mask: 0, event: client_message({ window: icon, type, data }) })
export const tray_packet = (opcode_atom, icon, data) =>
  send_event({ destination: icon, event_mask: 0, event: client_message({ window: icon, type: opcode_atom, data }) })
export const tray_chunk_packet = (message_atom, icon, data) =>
  send_event({
    destination: icon,
    event_mask: 0,
    event: client_message({ window: icon, type: message_atom, format: 8, data }),
  })
export const configure_icon = (icon, slot, height) =>
  configure_window(icon, { x: slot.x, y: 0, width: slot.width, height, border_width: 0 })
export const ungrab_packets = (keys_by_window) =>
  [...keys_by_window].flatMap(([icon, keys]) => keys.map((keycode) => ungrab_key_request(icon, keycode)))
export const ungrab_icon = (icon, keys) => keys.map((keycode) => ungrab_key_request(icon, keycode))
