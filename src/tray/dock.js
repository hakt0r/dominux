// dock — the freedesktop XEmbed system-tray manager. Pure protocol state lives
// in create_dock_model/apply_event; create_dock is the thin X11 orchestrator.

import { intern_atoms, roundtrip } from '../bar/x11.js'
import {
  change_property_u32,
  client_message,
  concat,
  configure_window,
  create_window,
  destroy_window,
  EVENT_MASK,
  get_selection_owner,
  map_window,
  reparent_window,
  selection_owner,
  select_input,
  send_event,
  set_selection_owner,
} from '../bar/x11/wire.js'

const CLIENT_MESSAGE = 33
const UNMAP_NOTIFY = 18
const DESTROY_NOTIFY = 17
const ORIENTATION_HORIZONTAL = 0
const XEMBED_VERSION = 0
const XEMBED_MAPPED = 1
const CURRENT_TIME = 0

export const OPCODE = Object.freeze({
  REQUEST_DOCK: 0,
  BEGIN_MESSAGE: 1,
  CANCEL_MESSAGE: 2,
})

const ATOM_NAMES = [
  'MANAGER',
  'CARDINAL',
  'VISUALID',
  '_XEMBED_INFO',
  '_NET_SYSTEM_TRAY_OPCODE',
  '_NET_SYSTEM_TRAY_ORIENTATION',
  '_NET_SYSTEM_TRAY_VISUAL',
]

const the_noop = () => {}

export const create_dock_model = ({ width = 96, height = 24 } = {}) => {
  const dock_width = Math.max(0, Math.round(width))
  const icon_size = Math.max(1, Math.min(Math.max(1, Math.round(height)), dock_width || 1))
  let icons = []
  let released = false
  const messages = new Map()

  const slot_at = (index) => {
    const x = index * icon_size
    return { x, width: Math.max(0, Math.min(icon_size, dock_width - x)) }
  }

  return {
    get released() {
      return released
    },
    icons: () => [...icons],
    has: (window) => icons.includes(window),
    dock(window) {
      if (released || dock_width <= 0 || window === 0 || icons.includes(window)) return null
      const slot = slot_at(icons.length)
      icons = [...icons, window]
      return slot
    },
    undock(window) {
      if (!icons.includes(window)) return false
      icons = icons.filter((entry) => entry !== window)
      messages.delete(window)
      return true
    },
    begin_message(window) {
      const count = (messages.get(window) ?? 0) + 1
      messages.set(window, count)
      return count
    },
    cancel_message(window) {
      const count = Math.max(0, (messages.get(window) ?? 0) - 1)
      if (count === 0) messages.delete(window)
      else messages.set(window, count)
      return count
    },
    message_count: (window) => messages.get(window) ?? 0,
    slots: () => icons.map((_, index) => slot_at(index)),
    dock_width: () => dock_width,
    release() {
      if (released) return []
      released = true
      const windows = icons
      icons = []
      messages.clear()
      return windows
    },
  }
}

export const tray_request = (event, atoms = {}) => {
  if (event === null || event === undefined || event.type !== CLIENT_MESSAGE) return null
  if (event.message_type !== atoms._NET_SYSTEM_TRAY_OPCODE) return null
  return { opcode: event.data?.[1] ?? 0, window: event.data?.[2] ?? 0 }
}

const opcode_effect = (model, { opcode, window }) => {
  if (opcode === OPCODE.REQUEST_DOCK) {
    const slot = model.dock(window)
    return slot === null ? null : Object.freeze({ type: 'dock', window, slot })
  }
  if (opcode === OPCODE.BEGIN_MESSAGE) {
    return Object.freeze({ type: 'begin', window, count: model.begin_message(window) })
  }
  if (opcode === OPCODE.CANCEL_MESSAGE) {
    return Object.freeze({ type: 'cancel', window, count: model.cancel_message(window) })
  }
  return null
}

export const apply_event = (model, event, atoms = {}) => {
  const request = tray_request(event, atoms)
  if (request !== null) return opcode_effect(model, request)
  if (event.type !== UNMAP_NOTIFY && event.type !== DESTROY_NOTIFY) return null
  return model.undock(event.window) ? Object.freeze({ type: 'remove', window: event.window }) : null
}

const disabled_dock = (width) => ({
  enabled: false,
  width: 0,
  model: create_dock_model({ width: 0 }),
  handle: the_noop,
  place: the_noop,
  release: the_noop,
  slots: () => [],
  dock_width: () => width,
})

export const create_dock = async ({
  channel = null,
  window = 0,
  id_base = 0,
  root = 0,
  parent = root,
  screen = 0,
  x = 0,
  y = 0,
  width = 96,
  height = 24,
  background = 0,
  visual = 0,
} = {}) => {
  if (channel === null || width <= 0) return disabled_dock(width)
  const selection_name = `_NET_SYSTEM_TRAY_S${screen}`
  const atoms = await intern_atoms(channel, [...ATOM_NAMES, selection_name])
  const selection = atoms[selection_name]
  const dock_window = window === 0 ? id_base | 3 : window
  const model = create_dock_model({ width, height })
  let placement = { x: Math.round(x), y: Math.round(y), width: model.dock_width(), height }
  let released = false

  await channel.send(concat([
    create_window({
      window: dock_window, parent, x: placement.x, y: placement.y,
      width: placement.width, height, background,
    }),
    select_input(dock_window, EVENT_MASK.SUBSTRUCTURE_NOTIFY),
    select_input(root, EVENT_MASK.STRUCTURE_NOTIFY),
    change_property_u32(dock_window, atoms._NET_SYSTEM_TRAY_ORIENTATION, atoms.CARDINAL, [ORIENTATION_HORIZONTAL]),
    change_property_u32(dock_window, atoms._NET_SYSTEM_TRAY_VISUAL, atoms.VISUALID, [visual]),
  ]))
  await channel.send(set_selection_owner({ window: dock_window, selection, time: CURRENT_TIME }))
  const owner = selection_owner(await roundtrip(channel, get_selection_owner(selection)))
  if (owner !== dock_window) {
    await channel.send(destroy_window(dock_window)).catch(the_noop)
    throw new Error('dominux dock: the system tray selection is already owned')
  }
  await channel.send(concat([
    send_event({
      destination: root,
      event_mask: EVENT_MASK.STRUCTURE_NOTIFY,
      event: client_message({ window: root, type: atoms.MANAGER, data: [CURRENT_TIME, selection, dock_window, 0, 0] }),
    }),
    map_window(dock_window),
  ]))

  const adopt = (window, slot) => channel.send(concat([
    reparent_window(window, dock_window, slot.x, 0),
    configure_window(window, { width: slot.width, height, border_width: 0 }),
    change_property_u32(window, atoms._XEMBED_INFO, atoms._XEMBED_INFO, [XEMBED_VERSION, XEMBED_MAPPED]),
    map_window(window),
  ]))

  const handle = async (event) => {
    if (released) return null
    if (event.type === CLIENT_MESSAGE && event.window !== dock_window) return null
    const effect = apply_event(model, event, atoms)
    if (effect === null) return null
    if (effect.type === 'dock') await adopt(effect.window, effect.slot)
    return effect
  }

  const place = async (rect) => {
    if (released || rect === null || rect === undefined) return
    const next = { x: Math.round(rect.x), y: Math.round(rect.y ?? placement.y), width: Math.round(rect.width) }
    if (next.x === placement.x && next.y === placement.y && next.width === placement.width) return
    placement = { ...placement, ...next }
    await channel.send(configure_window(dock_window, placement))
  }

  const release = async () => {
    if (released) return
    released = true
    const icons = model.release()
    const packets = icons.flatMap((icon) => [reparent_window(icon, root, 0, 0), map_window(icon)])
    packets.push(set_selection_owner({ window: 0, selection, time: CURRENT_TIME }))
    packets.push(destroy_window(dock_window))
    await channel.send(concat(packets)).catch(the_noop)
  }

  return {
    enabled: true,
    width: model.dock_width(),
    window: dock_window,
    model,
    handle,
    place,
    release,
    slots: () => model.slots(),
    dock_width: () => model.dock_width(),
  }
}
