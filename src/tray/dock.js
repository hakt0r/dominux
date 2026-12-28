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
  select_input,
  selection_owner,
  send_event,
  set_selection_owner,
  unmap_window,
} from 'rt:x11/wire.js'
import {
  apply_event,
  create_dock_model,
  embedded_notify,
  EVENT,
  FOCUS,
  focus_in,
  focus_message,
  focus_out,
  MAX_BALLOON_BYTES,
  OPCODE,
  parse_xembed_info,
  resolve_tray_visual,
  tray_balloon_opcode,
  tray_cancel_opcode,
  tray_message_data_chunks,
  tray_request,
  window_activate,
  window_deactivate,
  XEMBED,
} from './xembed.js'
import {
  configure_window,
  create_window_with_visual,
  grab_key_request,
  set_input_focus,
  ungrab_key_request,
} from './xembed-wire.js'
import { noop, the_error } from '../async.js'
import {
  configure_icon,
  tray_chunk_packet,
  tray_packet as tray_message_packet,
  ungrab_icon,
  ungrab_packets,
  xembed_packet,
} from './dock-packets.js'
export { apply_event, create_dock_model, OPCODE, tray_request }
const CURRENT_TIME = 0
const ORIENTATION_HORIZONTAL = 0
const CLIENT_MESSAGE = 33
const ICON_EVENT_MASK = EVENT_MASK.STRUCTURE_NOTIFY | (1 << 22)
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
const disabled_dock = (width) => ({
  enabled: false,
  width: 0,
  window: 0,
  model: create_dock_model({ width: 0 }),
  handle: noop,
  place: noop,
  release: noop,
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
  const xembed = (icon, data) => xembed_packet(atoms._XEMBED, icon, data)
  const tray = (icon, data) => tray_message_packet(atoms._NET_SYSTEM_TRAY_OPCODE, icon, data)
  const read_info = async (icon) => {
    const reply = await roundtrip(channel, get_property({ window: icon, property: atoms._XEMBED_INFO, length: 2 }))
    return parse_xembed_info(parse_property(reply).values) ?? parse_xembed_info(null)
  }
  await channel.send(concat([
    create_window_with_visual({
      window: dock_window,
      parent,
      x: placement.x,
      y: placement.y,
      width: placement.width,
      height,
      background,
      visual: tray_visual.visual,
      depth: tray_visual.depth,
    }),
    select_input(root, EVENT_MASK.STRUCTURE_NOTIFY),
    change_property_u32(dock_window, atoms._NET_SYSTEM_TRAY_ORIENTATION, atoms.CARDINAL, [ORIENTATION_HORIZONTAL]),
    change_property_u32(dock_window, atoms._NET_SYSTEM_TRAY_VISUAL, atoms.VISUALID, [tray_visual.visual]),
  ]))
  await channel.send(set_selection_owner({ window: dock_window, selection, time: CURRENT_TIME }))
  if (selection_owner(await roundtrip(channel, get_selection_owner(selection))) !== dock_window) {
    await channel.send(destroy_window(dock_window)).catch(noop)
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
  const configure_survivors = async () => {
    if (released) return
    const packets = []
    const shown = new Set(model.visible_icons())
    for (const { window: icon, slot } of model.layout()) {
      packets.push(configure_icon(icon, slot, placement.height))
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
    if (packets.length > 0) await channel.send(concat(packets)).catch(noop)
  }
  const refresh_info = async () => {
    for (const icon of model.icons()) {
      const info = await read_info(icon).catch(the_error)
      if (!(info instanceof Error)) model.set_icon_info(icon, info)
    }
    await configure_survivors()
  }
  const adopt = async (icon, slot) => {
    await channel.send(select_input(icon, ICON_EVENT_MASK)).catch(noop)
    const info = await read_info(icon).catch(the_error)
    if (info instanceof Error) {
      model.undock(icon)
      return
    }
    model.set_icon_info(icon, info)
    const hidden = slot.hidden === true
    const packets = [reparent_window(icon, dock_window, hidden ? placement.width : slot.x, 0)]
    if (!hidden) packets.push(configure_icon(icon, slot, placement.height))
    if (info.mapped && !hidden) {
      mapped.add(icon)
      packets.push(map_window(icon))
    } else {
      mapped.delete(icon)
      packets.push(unmap_window(icon))
    }
    packets.push(
      xembed(
        icon,
        embedded_notify({ timestamp: CURRENT_TIME, embedder: dock_window, version: Math.min(info.version, 0) }),
      ),
    )
    if (model.is_active()) packets.push(xembed(icon, window_activate({ timestamp: CURRENT_TIME })))
    if (model.focused() === icon) {
      packets.push(xembed(icon, focus_in({ timestamp: CURRENT_TIME, detail: FOCUS.CURRENT })))
    }
    await channel.send(concat(packets)).catch(noop)
  }
  const route_focus = async (effect) => {
    const target = effect.window
    if (effect.type === 'focus_out') {
      await channel.send(concat([
        xembed(target, focus_out({ timestamp: CURRENT_TIME })),
        set_input_focus({ window: dock_window, time: effect.timestamp ?? CURRENT_TIME }),
      ])).catch(noop)
      return
    }
    const packets = []
    const activation = model.set_active(true)
    if (activation.changed) {
      for (const icon of activation.windows) {
        packets.push(xembed(icon, window_activate({ timestamp: CURRENT_TIME })))
      }
    }
    if (
      effect.previous !== null && effect.previous !== undefined && effect.previous !== target &&
      model.has(effect.previous)
    ) {
      packets.push(xembed(effect.previous, focus_out({ timestamp: CURRENT_TIME })))
    }
    packets.push(set_input_focus({ window: target, time: effect.timestamp ?? CURRENT_TIME }))
    packets.push(
      xembed(
        target,
        focus_message({ timestamp: CURRENT_TIME, kind: XEMBED.FOCUS_IN, detail: effect.detail ?? FOCUS.CURRENT }),
      ),
    )
    await channel.send(concat(packets)).catch(noop)
  }
  const send_active = async (effect) => {
    if (!effect.changed) return
    const data = effect.type === 'activate'
      ? window_activate({ timestamp: CURRENT_TIME })
      : window_deactivate({ timestamp: CURRENT_TIME })
    const packets = effect.windows.map((icon) => xembed(icon, data))
    if (effect.type === 'deactivate') {
      const out = model.blur(model.focused() ?? undefined)
      if (out !== null && model.has(out.window)) {
        packets.push(xembed(out.window, focus_out({ timestamp: CURRENT_TIME })))
      }
    }
    if (packets.length > 0) await channel.send(concat(packets)).catch(noop)
  }
  const release_packets = (icons, focused, keys_by_window) => {
    const packets = [...ungrab_packets(keys_by_window)]
    for (const icon of icons) {
      packets.push(xembed(icon, window_deactivate({ timestamp: CURRENT_TIME })))
      if (icon === focused) packets.push(xembed(icon, focus_out({ timestamp: CURRENT_TIME })))
      packets.push(reparent_window(icon, root, 0, 0))
      packets.push(map_window(icon))
    }
    return packets
  }
  const keys_snapshot = () =>
    new Map(model.icons().map((icon) => [icon, model.grabbed_keys(icon)]).filter(([, keys]) => keys.length > 0))
  const on_selection_clear = async (windows, focused_before, keys_by_window) => {
    released = true
    mapped.clear()
    const packets = [...release_packets(windows, focused_before, keys_by_window), destroy_window(dock_window)]
    if (packets.length > 0) await channel.send(concat(packets)).catch(noop)
  }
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
      if (keys.length > 0) {
        await channel.send(concat(ungrab_icon(effect.window, keys))).catch(noop)
      }
      await configure_survivors()
    }
    if (effect.type === 'request_focus' || effect.type === 'focus_in' || effect.type === 'focus_out') {
      await route_focus(effect)
    }
    if (effect.type === 'selection_clear') await on_selection_clear(effect.windows, focused_before, keys_before)
    if (effect.type === 'activate' || effect.type === 'deactivate') await send_active(effect)
    if (effect.type === 'grab_key' && model.has(effect.window)) {
      await channel.send(grab_key_request(dock_window, effect.keycode)).catch(noop)
    }
    if (effect.type === 'ungrab_key') {
      await channel.send(ungrab_key_request(dock_window, effect.keycode)).catch(noop)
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
    if (
      next.x === placement.x && next.y === placement.y && next.width === placement.width &&
      next.height === placement.height
    ) return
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
      await channel.send(tray(icon, tray_cancel_opcode({ timestamp: CURRENT_TIME, id }))).catch(noop)
      return true
    }
    const packets = [
      tray(icon, tray_balloon_opcode({ timestamp: CURRENT_TIME, timeout, length: bytes.length, id })),
    ]
    for (const chunk of tray_message_data_chunks(body)) {
      packets.push(tray_chunk_packet(atoms._NET_SYSTEM_TRAY_MESSAGE_DATA, icon, chunk))
    }
    await channel.send(concat(packets)).catch(noop)
    return true
  }
  const release = async () => {
    if (released) return
    released = true
    const focused = model.focused()
    const keys_before = keys_snapshot()
    const icons = model.release()
    mapped.clear()
    const packets = [
      ...release_packets(icons, focused, keys_before),
      set_selection_owner({ window: 0, selection, time: CURRENT_TIME }),
      destroy_window(dock_window),
    ]
    await channel.send(concat(packets)).catch(noop)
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
