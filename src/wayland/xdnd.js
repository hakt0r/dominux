// xdnd — XDND v5 message encoding/decoding and the synthetic X side used to
// bridge Wayland drags with X clients.

import { client_message_event } from 'rt:x11/server/protocol/events.js'
import { change_property, get_property } from 'rt:x11/server/properties.js'
import { notify_property } from 'rt:x11/server/events.js'
import { next_id } from 'rt:x11/server/resources.js'
import { set_owner } from 'rt:x11/server/selections.js'
import { create_window, map_one, root_window } from 'rt:x11/server/windows.js'
import { DND_ACTIONS } from './events.js'
import { wayland_mime_for, x_target_for } from './mimes.js'

export const XDND_VERSION = 5
const EVENT_CLIENT_MESSAGE = 33
const SEND_EVENT = 0x80
const TYPE_LIST_BYTES = 4

const ACTION_ATOMS = Object.freeze([
  [DND_ACTIONS.COPY, 'XdndActionCopy'],
  [DND_ACTIONS.MOVE, 'XdndActionMove'],
  [DND_ACTIONS.LINK, 'XdndActionLink'],
  [DND_ACTIONS.ASK, 'XdndActionAsk'],
])

const signed16 = (value) => ((value & 0x8000) !== 0 ? value - 0x10000 : value)

export const pack_position = (x, y) => (((Math.round(x) & 0xffff) << 16) | (Math.round(y) & 0xffff)) >>> 0
export const unpack_position = (value) => ({
  x: signed16((value >>> 16) & 0xffff),
  y: signed16(value & 0xffff),
})

export const action_atom_name = (action) => {
  for (const [bit, name] of ACTION_ATOMS) if ((action & bit) !== 0) return name
  return null
}

export const action_from_atom_name = (name) => {
  for (const [bit, action] of ACTION_ATOMS) if (action === name) return bit
  return DND_ACTIONS.NONE
}

export const action_atom_id = (state, action) => {
  const name = action_atom_name(action)
  return name === null ? 0 : state.atoms.intern(name)
}

export const action_of_atom = (state, atomId) => {
  if (!(atomId > 0)) return DND_ACTIONS.NONE
  return action_from_atom_name(state.atoms.name(atomId) ?? '')
}

const property_on = (state, window, name, type, format, data) => {
  const atom = state.atoms.intern(name)
  change_property(state, window, atom, state.atoms.intern(type), format, data, 0)
  notify_property(state, window, atom, state.time, false)
  return atom
}

const u32_bytes = (values) => {
  const bytes = new Uint8Array(values.length * TYPE_LIST_BYTES)
  const view = new DataView(bytes.buffer)
  values.forEach((value, index) => view.setUint32(index * 4, value >>> 0, true))
  return bytes
}

export const apply_xdnd_aware = (state, window) => {
  if (window === null || window === undefined) return null
  const name = state.atoms.intern('XdndAware')
  if (get_property(window, name) !== null) return window
  property_on(state, window, 'XdndAware', 'ATOM', 32, u32_bytes([XDND_VERSION]))
  return window
}

export const has_xdnd_aware = (state, window) => {
  if (window === null || window === undefined) return false
  const property = get_property(window, state.atoms.intern('XdndAware'))
  if (property === null || property.format !== 32 || property.data.length < 4) return false
  const view = new DataView(property.data.buffer, property.data.byteOffset, property.data.byteLength)
  return view.getUint32(0, true) >= XDND_VERSION
}

const encode_message = (client, state, window, typeName, data) => {
  const bytes = client_message_event(client.sequence & 0xffff, {
    window,
    type: state.atoms.intern(typeName),
    format: 32,
    data,
  }, client.little)
  bytes[0] |= SEND_EVENT
  return bytes
}

export const send_xdnd = (state, destination, typeName, data) => {
  const window = state.resources.get(destination)
  if (window === undefined || window === null) return 0
  const client = (state.clients ?? []).find((entry) => !entry.closed && entry.id === window.owner)
  if (client === undefined || client === null) return 0
  client.out.push(encode_message(client, state, destination, typeName, data))
  return 1
}

export const decode_client_message = (bytes) => {
  if (bytes === null || bytes === undefined || bytes.byteLength < 32) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if ((bytes[0] & 0x7f) !== EVENT_CLIENT_MESSAGE) return null
  return {
    window: view.getUint32(4, true),
    typeId: view.getUint32(8, true),
    data: [0, 1, 2, 3, 4].map((index) => view.getUint32(12 + index * 4, true)),
  }
}


export const enter_data = (state, sourceWindow, mimes) => {
  const atoms = mimes.map((mime) => state.atoms.intern(x_target_for(mime))).filter((id) => id > 0)
  const more = atoms.length > 3 ? 1 : 0
  const data = [sourceWindow, ((XDND_VERSION << 24) | more) >>> 0, 0, 0, 0]
  if (more === 1) {
    data[2] = state.atoms.intern('XdndTypeList')
    const source = state.resources.get(sourceWindow)
    if (source !== undefined && source !== null) {
      property_on(state, source, 'XdndTypeList', 'ATOM', 32, u32_bytes(atoms))
    }
  } else {
    atoms.forEach((id, index) => { data[2 + index] = id })
  }
  return data
}

const type_list_from_property = (state, sourceWindow) => {
  const source = state.resources.get(sourceWindow)
  if (source === undefined || source === null) return []
  const property = get_property(source, state.atoms.intern('XdndTypeList'))
  if (property === null || property.format !== 32) return []
  const view = new DataView(property.data.buffer, property.data.byteOffset, property.data.byteLength)
  const ids = []
  for (let offset = 0; offset + 4 <= property.data.byteLength; offset += 4) ids.push(view.getUint32(offset, true))
  return ids
}

export const types_from_message = (state, message) => {
  const more = (message.data[1] & 1) !== 0
  const ids = more === true
    ? type_list_from_property(state, message.data[0])
    : message.data.slice(2, 5).filter((id) => id > 0)
  return [...new Set(ids.map((id) => state.atoms.name(id)).filter((name) => name !== null).map(wayland_mime_for))]
}

export const ensure_xdnd_source = (state) => {
  if (state.xdndWindow !== undefined && state.resources.get(state.xdndWindow.id) !== undefined) {
    return { client: state.xdndClient, window: state.xdndWindow }
  }
  const id = state.nextClientId === 0 ? 1 : state.nextClientId
  state.nextClientId = id + 1
  const client = {
    id, fd: -1, peer: 'wayland-xdnd', base: state.nextClientBase * id, mask: 0x1fffff,
    shift: 0, next: 0, sequence: 0, little: true, setupDone: true, maxRequestWords: 65535,
    bigRequests: false, input: new Uint8Array(0), out: [], outFds: [], fds: [],
    pending: new Uint8Array(0), closed: false, authName: '',
  }
  state.clients.push(client)
  const root = root_window(state)
  const window = create_window(state, client, root, next_id(client), {
    x: 0, y: 0, width: 1, height: 1, borderWidth: 0, depth: 0, windowClass: 1,
    visual: state.screen.rootVisual,
    attributes: { overrideRedirect: true, backgroundNone: true },
  })
  map_one(state, window)
  set_owner(state, state.atoms.intern('XdndSelection'), window.id, state.time)
  state.xdndClient = client
  state.xdndWindow = window
  return { client, window }
}

export const reset_xdnd_owner = (state) => {
  if (state.xdndWindow === undefined) return null
  set_owner(state, state.atoms.intern('XdndSelection'), 0, state.time)
  return null
}
