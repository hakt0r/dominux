import { intern_atoms, roundtrip } from 'rt:x11'
import {
  change_property_u32,
  client_message,
  concat,
  destroy_window,
  EVENT_MASK,
  get_property,
  get_selection_owner,
  map_window,
  parse_property,
  reparent_window,
  selection_owner,
  select_input,
  send_event,
  set_selection_owner,
  unmap_window,
} from 'rt:x11/wire.js'
import {
  EVENT,
  FOCUS,
  MAX_BALLOON_BYTES,
  OPCODE,
  XEMBED,
  apply_event,
  create_dock_model,
  embedded_notify,
  focus_in,
  focus_message,
  focus_out,
  parse_xembed_info,
  resolve_tray_visual,
  tray_balloon_opcode,
  tray_cancel_opcode,
  tray_message_data_chunks,
  tray_request,
  window_activate,
  window_deactivate,
} from './xembed.js'
import {
  configure_window,
  create_window_with_visual,
  grab_key_request,
  set_input_focus,
  ungrab_key_request,
} from './xembed-wire.js'

export { OPCODE, apply_event, create_dock_model, tray_request }

const CURRENT_TIME = 0
const ORIENTATION_HORIZONTAL = 0
const CLIENT_MESSAGE = 33
const PROPERTY_CHANGE = 1 << 22
const ICON_EVENT_MASK = EVENT_MASK.STRUCTURE_NOTIFY | PROPERTY_CHANGE

const ATOM_NAMES = [
  'MANAGER',
  'CARDINAL',
  'VISUALID',
  '_XEMBED',
  '_XEMBED_INFO',
  '_NET_SYSTEM_TRAY_OPCODE',
  '_NET_SYSTEM_TRAY_MESSAGE_DATA',
  '_NET_SYSTEM_TRAY_ORIENTATION',
  '_NET_SYSTEM_TRAY_VISUAL',
]

const the_noop = () => {}
const the_error = (error) => error


const read_info = async (channel, atoms, icon) => {
  const reply = await roundtrip(channel, get_property({
    window: icon,
    property: atoms._XEMBED_INFO,
    length: 2,
  }))
  return parse_xembed_info(parse_property(reply).values) ?? parse_xembed_info(null)
}

const disabled_dock = (width) => ({
  enabled: false,
  width: 0,
  window: 0,
  model: create_dock_model({ width: 0 }),
  handle: the_noop,
  place: the_noop,
  release: the_noop,
  set_active: async () => null,
  message: async () => false,
  selection_owned: () => false,
  slots: () => [],
  icons: () => [],
  overflow: () => 0,
  dock_width: () => width,
  dock_height: () => 0,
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
  depth = 0,
  argb_visual = 0,
  setup = null,
  depths = null,
  overflow = 'reject',
} = {}) => {
  if (channel === null || width <= 0) return disabled_dock(width)
  const selection_name = `_NET_SYSTEM_TRAY_S${screen}`
  const atoms = await intern_atoms(channel, [...ATOM_NAMES, selection_name])
  const selection = atoms[selection_name]
  const dock_window = window === 0 ? id_base | 3 : window
  const tray_visual = resolve_tray_visual({ visual, depth, argb_visual, setup, depths })
  const model = create_dock_model({ width, height, self: dock_window, overflow })
  let placement = { x: Math.round(x), y: Math.round(y), width: model.dock_width(), height }
  let released = false
  const mapped = new Set()

  const xembed_packet = (icon, data) =>
    send_event({
      destination: icon,
      event_mask: 0,
      event: client_message({ window: icon, type: atoms._XEMBED, data }),
    })

  const tray_packet = (icon, data) =>
    send_event({
      destination: icon,
      event_mask: 0,
      event: client_message({ window: icon, type: atoms._NET_SYSTEM_TRAY_OPCODE, data }),
    })

  await channel.send(concat([
    create_window_with_visual({
      window: dock_window, parent, x: placement.x, y: placement.y,
      width: placement.width, height, background,
      visual: tray_visual.visual, depth: tray_visual.depth,
    }),
    select_input(root, EVENT_MASK.STRUCTURE_NOTIFY),
    change_property_u32(dock_window, atoms._NET_SYSTEM_TRAY_ORIENTATION, atoms.CARDINAL, [ORIENTATION_HORIZONTAL]),
    change_property_u32(dock_window, atoms._NET_SYSTEM_TRAY_VISUAL, atoms.VISUALID, [tray_visual.visual]),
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
      event: client_message({
        window: root,
        type: atoms.MANAGER,
        data: [CURRENT_TIME, selection, dock_window, 0, 0],
      }),
    }),
    map_window(dock_window),
  ]))

  const configure_survivors = async () => {
    if (released) return
    const packets = []
    const shown = new Set(model.visible_icons())
    for (const { window: icon, slot } of model.layout()) {
      packets.push(configure_window(icon, {
        x: slot.x, y: 0, width: slot.width, height: placement.height, border_width: 0,
      }))
    }
    for (const icon of model.icons()) {
      const info = model.icon_info(icon)
      const should_map = info.mapped && shown.has(icon)
      if (should_map) {
        if (!mapped.has(icon)) {
          mapped.add(icon)
          packets.push(map_window(icon))
        }
      } else if (mapped.has(icon)) {
        mapped.delete(icon)
        if (info.mapped) model.expect_unmap(icon)
        packets.push(unmap_window(icon))
      }
    }
    if (packets.length > 0) await channel.send(concat(packets)).catch(the_noop)
  }

  const refresh_info = async () => {
    for (const icon of model.icons()) {
      const info = await read_info(channel, atoms, icon).catch(the_error)
      if (info instanceof Error) continue
      model.set_icon_info(icon, info)
    }
    await configure_survivors()
  }

  const adopt = async (icon, slot) => {
    await channel.send(select_input(icon, ICON_EVENT_MASK)).catch(the_noop)
    const info = await read_info(channel, atoms, icon).catch(the_error)
    if (info instanceof Error) {
      model.undock(icon)
      return
    }
    model.set_icon_info(icon, info)
    const hidden = slot.hidden === true
    const packets = [reparent_window(icon, dock_window, hidden ? placement.width : slot.x, 0)]
    if (!hidden) {
      packets.push(configure_window(icon, {
        x: slot.x, y: 0, width: slot.width, height: placement.height, border_width: 0,
      }))
    }
    if (info.mapped && !hidden) {
      mapped.add(icon)
      packets.push(map_window(icon))
    } else {
      mapped.delete(icon)
      packets.push(unmap_window(icon))
    }
    packets.push(xembed_packet(icon, embedded_notify({
      timestamp: CURRENT_TIME,
      embedder: dock_window,
      version: Math.min(info.version, 0),
    })))
    if (model.is_active()) packets.push(xembed_packet(icon, window_activate({ timestamp: CURRENT_TIME })))
    if (model.focused() === icon) {
      packets.push(xembed_packet(icon, focus_in({ timestamp: CURRENT_TIME, detail: FOCUS.CURRENT })))
    }
    await channel.send(concat(packets)).catch(the_noop)
  }

  const route_focus = async (effect) => {
    const target = effect.window
    if (effect.type === 'focus_out') {
      const packets = [
        xembed_packet(target, focus_out({ timestamp: CURRENT_TIME })),
        set_input_focus({ window: dock_window, time: effect.timestamp ?? CURRENT_TIME }),
      ]
      await channel.send(concat(packets)).catch(the_noop)
      return
    }
    const packets = []
    const activation = model.set_active(true)
    if (activation.changed) {
      for (const icon of activation.windows) packets.push(xembed_packet(icon, window_activate({ timestamp: CURRENT_TIME })))
    }
    if (effect.previous !== null && effect.previous !== undefined && effect.previous !== target) {
      if (model.has(effect.previous)) packets.push(xembed_packet(effect.previous, focus_out({ timestamp: CURRENT_TIME })))
    }
    packets.push(set_input_focus({ window: target, time: effect.timestamp ?? CURRENT_TIME }))
    packets.push(xembed_packet(target, focus_message({
      timestamp: CURRENT_TIME,
      kind: XEMBED.FOCUS_IN,
      detail: effect.detail ?? FOCUS.CURRENT,
    })))
    await channel.send(concat(packets)).catch(the_noop)
  }

  const send_active = async (effect) => {
    if (!effect.changed) return
    const data = effect.type === 'activate'
      ? window_activate({ timestamp: CURRENT_TIME })
      : window_deactivate({ timestamp: CURRENT_TIME })
    const packets = effect.windows.map((icon) => xembed_packet(icon, data))
    if (effect.type === 'deactivate') {
      const focused = model.focused()
      const out = model.blur(focused ?? undefined)
      if (out !== null && model.has(out.window)) packets.push(xembed_packet(out.window, focus_out({ timestamp: CURRENT_TIME })))
    }
    if (packets.length > 0) await channel.send(concat(packets)).catch(the_noop)
  }

  const ungrab_packets = (keys_by_window) =>
    [...keys_by_window].flatMap(([icon, keys]) => keys.map((keycode) => ungrab_key_request(icon, keycode)))

  const on_selection_clear = async (windows, focused_before, keys_by_window) => {
    released = true
    mapped.clear()
    const packets = [...ungrab_packets(keys_by_window)]
    for (const icon of windows) {
      packets.push(xembed_packet(icon, window_deactivate({ timestamp: CURRENT_TIME })))
      if (icon === focused_before) packets.push(xembed_packet(icon, focus_out({ timestamp: CURRENT_TIME })))
      packets.push(reparent_window(icon, root, 0, 0))
      packets.push(map_window(icon))
    }
    packets.push(destroy_window(dock_window))
    if (packets.length > 0) await channel.send(concat(packets)).catch(the_noop)
  }

  const keys_snapshot = () =>
    new Map(model.icons().map((icon) => [icon, model.grabbed_keys(icon)]).filter(([, keys]) => keys.length > 0))

  const handle = async (event) => {
    if (released || event === null || event === undefined) return null
    if (event.type === CLIENT_MESSAGE && event.window !== dock_window) return null
    if (event.type === EVENT.PROPERTY_NOTIFY) {
      if (event.atom === undefined || event.atom === atoms._XEMBED_INFO) await refresh_info()
      return null
    }
    const focused_before = event.type === EVENT.SELECTION_CLEAR ? model.focused() : null
    const keys_before = keys_snapshot()
    const effect = apply_event(model, event, atoms)
    if (effect === null) return null
    if (effect.type === 'dock') {
      await adopt(effect.window, effect.slot)
      await configure_survivors()
    }
    if (effect.type === 'remove') {
      mapped.delete(effect.window)
      const keys = keys_before.get(effect.window) ?? []
      if (keys.length > 0) await channel.send(concat(keys.map((code) => ungrab_key_request(effect.window, code)))).catch(the_noop)
      await configure_survivors()
    }
    if (effect.type === 'request_focus' || effect.type === 'focus_in' || effect.type === 'focus_out') await route_focus(effect)
    if (effect.type === 'selection_clear') await on_selection_clear(effect.windows, focused_before, keys_before)
    if (effect.type === 'activate' || effect.type === 'deactivate') await send_active(effect)
    if (effect.type === 'grab_key' && model.has(effect.window)) {
      await channel.send(grab_key_request(dock_window, effect.keycode)).catch(the_noop)
    }
    if (effect.type === 'ungrab_key') {
      await channel.send(ungrab_key_request(dock_window, effect.keycode)).catch(the_noop)
    }
    return effect
  }

  const place = async (rect) => {
    if (released || rect === null || rect === undefined) return
    const next = {
      x: Math.round(rect.x),
      y: Math.round(rect.y ?? placement.y),
      width: Math.round(rect.width),
      height: rect.height === undefined ? placement.height : Math.max(1, Math.round(rect.height)),
    }
    if (next.x === placement.x && next.y === placement.y && next.width === placement.width && next.height === placement.height) return
    placement = { ...placement, ...next }
    await channel.send(configure_window(dock_window, placement))
    model.reflow({ width: placement.width, height: placement.height })
    await configure_survivors()
  }

  const set_active = async (value) => {
    if (released) return null
    const effect = model.set_active(value === true)
    await send_active(effect)
    return effect
  }

  const message = async (icon, text, { timeout = 0, id = 0 } = {}) => {
    if (released || !model.has(icon)) return false
    const body = String(text ?? '')
    const bytes = new TextEncoder().encode(body)
    if (bytes.length > MAX_BALLOON_BYTES) return false
    if (bytes.length === 0) {
      await channel.send(tray_packet(icon, tray_cancel_opcode({ timestamp: CURRENT_TIME, id }))).catch(the_noop)
      return true
    }
    const packets = [tray_packet(icon, tray_balloon_opcode({
      timestamp: CURRENT_TIME, timeout, length: bytes.length, id,
    }))]
    for (const chunk of tray_message_data_chunks(body)) {
      packets.push(send_event({
        destination: icon,
        event_mask: 0,
        event: client_message({
          window: icon,
          type: atoms._NET_SYSTEM_TRAY_MESSAGE_DATA,
          format: 8,
          data: chunk,
        }),
      }))
    }
    await channel.send(concat(packets)).catch(the_noop)
    return true
  }

  const release = async () => {
    if (released) return
    released = true
    const focused = model.focused()
    const keys_before = keys_snapshot()
    const icons = model.release()
    mapped.clear()
    const packets = [...ungrab_packets(keys_before)]
    for (const icon of icons) {
      packets.push(xembed_packet(icon, window_deactivate({ timestamp: CURRENT_TIME })))
      if (icon === focused) packets.push(xembed_packet(icon, focus_out({ timestamp: CURRENT_TIME })))
      packets.push(reparent_window(icon, root, 0, 0))
      packets.push(map_window(icon))
    }
    packets.push(set_selection_owner({ window: 0, selection, time: CURRENT_TIME }))
    packets.push(destroy_window(dock_window))
    await channel.send(concat(packets)).catch(the_noop)
  }

  return {
    enabled: true,
    get width() {
      return model.dock_width()
    },
    window: dock_window,
    model,
    atoms,
    visual: tray_visual.visual,
    depth: tray_visual.depth,
    handle,
    place,
    release,
    set_active,
    message,
    selection_owned: () => model.selection_owned(),
    slots: () => model.slots(),
    icons: () => model.icons(),
    overflow: () => model.overflow(),
    dock_width: () => model.dock_width(),
    dock_height: () => model.dock_height(),
  }
}
