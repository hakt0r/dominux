import {
  ACCELERATOR_FLAG,
  EVENT,
  FOCUS,
  OPCODE,
  XEMBED,
  parse_xembed_info,
  parse_xembed_message,
  tray_message_data,
  tray_request,
} from './xembed-protocol.js'
import { status_metrics } from './metrics.js'

export const MAX_BALLOON_BYTES = 16384
const MAX_ICONS = 64
const OVERFLOW_MODES = Object.freeze(['reject', 'hide', 'shrink'])
const MISSING_INFO = parse_xembed_info(null)

const integer = (value, fallback = 0) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback
}

const overflow_mode = (value) => (OVERFLOW_MODES.includes(value) ? value : 'reject')

const icon_size_of = (width, height) => {
  const base = status_metrics({ height }).dock_slot
  return Math.max(1, Math.min(base, Math.max(0, Math.round(width)) || 1))
}

const geometry_of = ({ width = 96, height = 24 } = {}) => {
  const dock_width = Math.max(0, Math.round(width))
  const dock_height = Math.max(1, Math.round(height))
  return { width: dock_width, height: dock_height, icon_size: icon_size_of(dock_width, dock_height) }
}


export const create_dock_model = ({
  width = 96,
  height = 24,
  self = 0,
  overflow = 'reject',
  max_icons = MAX_ICONS,
} = {}) => {
  let geometry = geometry_of({ width, height })
  let icons = []
  let released = false
  let owned = true
  let focused = null
  let active = false
  let policy = overflow_mode(overflow)
  const limit = Math.max(1, integer(max_icons, MAX_ICONS))
  const messages = new Map()
  const balloons = new Map()
  const infos = new Map()
  const expected_unmaps = new Map()
  const grabs = new Map()
  const accelerators = new Map()
  const modality = new Map()

  const base_slot = () => icon_size_of(geometry.width, geometry.height)
  const slot_size = () => {
    const base = base_slot()
    if (policy !== 'shrink' || icons.length === 0 || base <= 0) return base
    return Math.max(1, Math.min(base, Math.floor(geometry.width / icons.length)))
  }
  const capacity = () => {
    const slot = slot_size()
    return geometry.width <= 0 || slot <= 0 ? 0 : Math.floor(geometry.width / slot)
  }
  const visible = () => icons.slice(0, capacity())
  const hidden = () => icons.slice(capacity())
  const slot_at = (index, slot = slot_size()) => {
    const x = index * slot
    return { x, width: Math.max(0, Math.min(slot, geometry.width - x)) }
  }
  const slots = () => visible().map((_, index) => slot_at(index))
  const layout = () => visible().map((window, index) => Object.freeze({ window, slot: slot_at(index) }))

  const visible_contains = (window) => visible().includes(window)
  const forget_window = (window) => {
    messages.delete(window)
    balloons.delete(window)
    infos.delete(window)
    expected_unmaps.delete(window)
    grabs.delete(window)
    accelerators.delete(window)
    modality.delete(window)
    if (focused === window) focused = null
  }

  const clear_all = () => {
    messages.clear()
    balloons.clear()
    infos.clear()
    expected_unmaps.clear()
    grabs.clear()
    accelerators.clear()
    modality.clear()
    focused = null
    active = false
  }

  const release = () => {
    if (released) return []
    released = true
    owned = false
    const windows = icons
    icons = []
    clear_all()
    return windows
  }

  const model = {
    get released() {
      return released
    },
    selection_owned: () => owned && !released,
    dock_window: () => self,
    icons: () => [...icons],
    visible_icons: visible,
    overflow_icons: hidden,
    has: (window) => icons.includes(window),
    capacity,
    dock_width: () => geometry.width,
    dock_height: () => geometry.height,
    icon_size: slot_size,
    overflow_policy: () => policy,
    set_overflow_policy(next) {
      policy = overflow_mode(next)
      if (focused !== null && !visible_contains(focused)) focused = null
      return policy
    },
    dock(window, info) {
      if (released || !owned || geometry.width <= 0) return null
      if (!Number.isFinite(window) || window <= 0 || window === self) return null
      if (icons.includes(window) || icons.length >= limit) return null
      const full = icons.length >= capacity()
      if (full && policy === 'reject') return null
      if (policy === 'shrink') {
        const next_slot = Math.max(1, Math.min(base_slot(), Math.floor(geometry.width / (icons.length + 1))))
        const slot = slot_at(icons.length, next_slot)
        if (slot.width <= 0) return null
        icons = [...icons, window]
        infos.set(window, parse_xembed_info(info ?? null) ?? MISSING_INFO)
        return slot_at(icons.length - 1)
      }
      const hidden_slot = full ? Object.freeze({ x: geometry.width, width: 0, hidden: true }) : slot_at(icons.length)
      if (!full && hidden_slot.width <= 0) return null
      icons = [...icons, window]
      infos.set(window, parse_xembed_info(info ?? null) ?? MISSING_INFO)
      return hidden_slot
    },
    undock(window) {
      if (!icons.includes(window)) return false
      icons = icons.filter((entry) => entry !== window)
      forget_window(window)
      return true
    },
    set_icon_info(window, info) {
      if (!icons.includes(window)) return null
      const parsed = parse_xembed_info(info)
      if (parsed === null) return null
      infos.set(window, parsed)
      return parsed
    },
    icon_info: (window) => infos.get(window) ?? MISSING_INFO,
    expect_unmap(window) {
      if (!icons.includes(window)) return false
      expected_unmaps.set(window, (expected_unmaps.get(window) ?? 0) + 1)
      return true
    },
    consume_unmap(window) {
      const count = expected_unmaps.get(window) ?? 0
      if (count <= 0) return false
      if (count === 1) expected_unmaps.delete(window)
      else expected_unmaps.set(window, count - 1)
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
    begin_balloon(sender, { timeout = 0, length = 0, id = 0 } = {}) {
      const key = integer(sender)
      const balloon = {
        timeout: integer(timeout),
        length: Math.min(MAX_BALLOON_BYTES, Math.max(0, integer(length))),
        id: integer(id),
        bytes: [],
      }
      balloons.set(key, balloon)
      return balloon
    },
    message_data(sender, data) {
      const key = integer(sender)
      const balloon = balloons.get(key)
      if (balloon === undefined) return null
      for (const value of Array.from(data ?? [])) {
        if (balloon.bytes.length >= balloon.length) break
        balloon.bytes.push(integer(value) & 0xff)
      }
      if (balloon.bytes.length < balloon.length) return null
      balloons.delete(key)
      const text = new TextDecoder().decode(Uint8Array.from(balloon.bytes))
      return Object.freeze({ sender: key, id: balloon.id, timeout: balloon.timeout, text })
    },
    cancel_balloon(sender, id) {
      const key = integer(sender)
      const balloon = balloons.get(key)
      if (balloon === undefined) return false
      if (id !== undefined && integer(id) !== balloon.id) return false
      balloons.delete(key)
      return true
    },
    cancel_balloon_by_id(id) {
      const wanted = integer(id)
      let removed = false
      for (const [key, balloon] of balloons) {
        if (balloon.id !== wanted) continue
        balloons.delete(key)
        removed = true
      }
      return removed
    },
    balloon_count: () => balloons.size,
    focused: () => focused,
    focus(window, detail = FOCUS.CURRENT) {
      if (!visible_contains(window)) return null
      const previous = focused
      focused = window
      return Object.freeze({ type: 'focus_in', window, detail: integer(detail), previous })
    },
    blur(window) {
      if (focused === null) return null
      if (window !== undefined && window !== focused) return null
      const previous = focused
      focused = null
      return Object.freeze({ type: 'focus_out', window: previous })
    },
    request_focus(preferred = 0) {
      const shown = visible()
      if (shown.length === 0) return null
      const modal = shown.find((window) => (modality.get(window) ?? 0) > 0)
      const pick = drawn_from(modal, shown, preferred, focused)
      const previous = focused
      focused = pick
      return Object.freeze({ type: 'request_focus', window: pick, detail: FOCUS.CURRENT, previous })
    },
    focus_next(from = 0, direction = 1) {
      const shown = visible()
      if (shown.length === 0) return null
      const base = shown.includes(from) ? from : focused
      const at = shown.indexOf(base)
      const step = direction < 0 ? -1 : 1
      const index = at < 0 ? (step > 0 ? 0 : shown.length - 1) : (at + step + shown.length) % shown.length
      const window = shown[index]
      const previous = focused
      focused = window
      return Object.freeze({
        type: 'focus_in',
        window,
        detail: step < 0 ? FOCUS.LAST : FOCUS.FIRST,
        previous,
      })
    },
    is_active: () => active,
    set_active(next) {
      const value = next === true
      if (active === value) return Object.freeze({ type: value ? 'activate' : 'deactivate', windows: [], changed: false })
      active = value
      return Object.freeze({ type: value ? 'activate' : 'deactivate', windows: visible(), changed: true })
    },
    set_modality(window, on) {
      if (!icons.includes(window)) return 0
      const count = Math.max(0, (modality.get(window) ?? 0) + (on ? 1 : -1))
      if (count === 0) modality.delete(window)
      else modality.set(window, count)
      return count
    },
    is_modal: (window) => (modality.get(window) ?? 0) > 0,
    modal_windows: () => [...modality.keys()],
    grab_key(window, keycode) {
      if (!icons.includes(window)) return false
      const code = integer(keycode)
      const set = grabs.get(window) ?? new Set()
      set.add(code)
      grabs.set(window, set)
      return true
    },
    ungrab_key(window, keycode) {
      const set = grabs.get(window)
      if (set === undefined) return false
      const removed = set.delete(integer(keycode))
      if (set.size === 0) grabs.delete(window)
      return removed
    },
    grabbed_keys: (window) => [...(grabs.get(window) ?? [])],
    register_accelerator(window, { id = 0, keysym = 0, modifiers = 0 } = {}) {
      if (!icons.includes(window)) return null
      const entry = Object.freeze({ id: integer(id), keysym: integer(keysym), modifiers: integer(modifiers) })
      const map = accelerators.get(window) ?? new Map()
      map.set(entry.id, entry)
      accelerators.set(window, map)
      return entry
    },
    unregister_accelerator(window, id) {
      const map = accelerators.get(window)
      if (map === undefined) return false
      const removed = map.delete(integer(id))
      if (map.size === 0) accelerators.delete(window)
      return removed
    },
    accelerator_list: (window) => [...(accelerators.get(window)?.values() ?? [])],
    slots,
    layout,
    overflow: () => hidden().length,
    reflow({ width: next_width, height: next_height } = {}) {
      geometry = geometry_of({
        width: next_width === undefined ? geometry.width : next_width,
        height: next_height === undefined ? geometry.height : next_height,
      })
      if (focused !== null && !visible_contains(focused)) focused = null
      return layout()
    },
    resize({ width: next_width, height: next_height } = {}) {
      return model.reflow({ width: next_width, height: next_height })
    },
    selection_clear() {
      owned = false
      return release()
    },
    lose_selection() {
      owned = false
      return release()
    },
    release,
  }
  return model
}

const drawn_from = (modal, shown, preferred, focused) => {
  if (modal !== undefined) return modal
  if (shown.includes(preferred)) return preferred
  return focused !== null && shown.includes(focused) ? focused : shown[0]
}

const target_of = (model, request, event) => {
  for (const candidate of [request.data1, request.detail, event?.window]) {
    if (typeof candidate === 'number' && model.has(candidate)) return candidate
  }
  const shown = model.visible_icons()
  if (shown.length === 0) return null
  const modal = shown.find((window) => model.is_modal(window))
  const current = model.focused()
  return drawn_from(modal, shown, 0, current)
}

const xembed_effect = (model, request, event) => {
  if (request.opcode === XEMBED.FOCUS_IN) {
    const target = target_of(model, request, event)
    if (target === null) return null
    const effect = model.focus(target, request.detail ?? FOCUS.CURRENT)
    return effect === null ? null : Object.freeze({ ...effect, timestamp: request.timestamp })
  }
  if (request.opcode === XEMBED.FOCUS_OUT) {
    const target = target_of(model, request, event)
    if (target === null) return null
    const effect = model.blur(target)
    return effect === null ? null : Object.freeze({ ...effect, timestamp: request.timestamp })
  }
  if (request.opcode === XEMBED.REQUEST_FOCUS) {
    const preferred = model.has(request.data1) ? request.data1 : (model.has(event?.window) ? event.window : 0)
    const effect = model.request_focus(preferred)
    return effect === null ? null : Object.freeze({ ...effect, timestamp: request.timestamp })
  }
  if (request.opcode === XEMBED.FOCUS_NEXT || request.opcode === XEMBED.FOCUS_PREV) {
    const from = model.has(request.data1) ? request.data1 : 0
    const effect = model.focus_next(from, request.opcode === XEMBED.FOCUS_NEXT ? 1 : -1)
    return effect === null ? null : Object.freeze({ ...effect, timestamp: request.timestamp })
  }
  if (request.opcode === XEMBED.WINDOW_ACTIVATE || request.opcode === XEMBED.WINDOW_DEACTIVATE) {
    const effect = model.set_active(request.opcode === XEMBED.WINDOW_ACTIVATE)
    return effect.changed ? effect : null
  }
  const target = target_of(model, request, event)
  if (target === null) return null
  if (request.opcode === XEMBED.MODALITY_ON || request.opcode === XEMBED.MODALITY_OFF) {
    const on = request.opcode === XEMBED.MODALITY_ON
    model.set_modality(target, on)
    return Object.freeze({ type: 'modality', window: target, on })
  }
  if (request.opcode === XEMBED.GRAB_KEY) {
    model.grab_key(target, request.data1)
    return Object.freeze({ type: 'grab_key', window: target, keycode: request.data1 })
  }
  if (request.opcode === XEMBED.UNGRAB_KEY) {
    model.ungrab_key(target, request.data1)
    return Object.freeze({ type: 'ungrab_key', window: target, keycode: request.data1 })
  }
  if (request.opcode === XEMBED.REGISTER_ACCELERATOR) {
    const entry = model.register_accelerator(target, {
      id: request.detail,
      keysym: request.data1,
      modifiers: request.data2,
    })
    return entry === null ? null : Object.freeze({ type: 'register_accelerator', window: target, ...entry })
  }
  if (request.opcode === XEMBED.UNREGISTER_ACCELERATOR) {
    const removed = model.unregister_accelerator(target, request.detail)
    return Object.freeze({ type: 'unregister_accelerator', window: target, id: request.detail, removed })
  }
  if (request.opcode === XEMBED.ACTIVATE_ACCELERATOR) {
    return Object.freeze({
      type: 'activate_accelerator',
      window: target,
      id: request.detail,
      flags: request.data1,
      overloaded: (request.data1 & ACCELERATOR_FLAG.OVERLOADED) !== 0,
    })
  }
  return null
}

const opcode_effect = (model, request, event) => {
  const data = event?.data ?? []
  if (request.opcode === OPCODE.REQUEST_DOCK) {
    const slot = model.dock(request.window)
    return slot === null ? null : Object.freeze({ type: 'dock', window: request.window, slot })
  }
  if (request.opcode === OPCODE.BEGIN_MESSAGE) {
    model.begin_balloon(event?.window ?? 0, {
      timeout: data[2] ?? request.window,
      length: data[3] ?? 0,
      id: data[4] ?? 0,
    })
    return Object.freeze({ type: 'begin', window: request.window, count: model.begin_message(request.window) })
  }
  if (request.opcode === OPCODE.CANCEL_MESSAGE) {
    model.cancel_balloon_by_id(request.window)
    model.cancel_balloon(event?.window ?? 0)
    return Object.freeze({ type: 'cancel', window: request.window, count: model.cancel_message(request.window) })
  }
  return null
}

export const apply_event = (model, event, atoms = {}) => {
  if (event === null || event === undefined) return null
  if (event.type === EVENT.SELECTION_CLEAR) {
    return Object.freeze({ type: 'selection_clear', windows: model.selection_clear() })
  }
  if (event.type === EVENT.UNMAP_NOTIFY) {
    if (event.from_configure === 1 || event.from_configure === true) return null
    if (model.consume_unmap(event.window)) return null
    if (model.has(event.window)) {
      if (model.icon_info(event.window).mapped === false) return null
      if (model.overflow_icons().includes(event.window)) return null
    }
    return model.undock(event.window) ? Object.freeze({ type: 'remove', window: event.window }) : null
  }
  if (event.type === EVENT.DESTROY_NOTIFY) {
    return model.undock(event.window) ? Object.freeze({ type: 'remove', window: event.window }) : null
  }
  if (event.type === EVENT.REPARENT_NOTIFY) {
    if (!model.has(event.window)) return null
    if (event.parent === undefined || event.parent === null) return null
    if (event.parent === model.dock_window?.()) return null
    return model.undock(event.window) ? Object.freeze({ type: 'remove', window: event.window }) : null
  }
  if (event.type === EVENT.CLIENT_MESSAGE) {
    const request = tray_request(event, atoms)
    if (request !== null) return opcode_effect(model, request, event)
    if (event.message_type === atoms._XEMBED) {
      const message = parse_xembed_message(event.data)
      return message === null ? null : xembed_effect(model, message, event)
    }
    if (event.message_type === atoms._NET_SYSTEM_TRAY_MESSAGE_DATA) {
      const data = tray_message_data(event, atoms)
      if (data === null) return null
      const balloon = model.message_data(data.window, data.bytes)
      if (balloon === null) return null
      return Object.freeze({
        type: 'balloon',
        window: balloon.sender,
        id: balloon.id,
        timeout: balloon.timeout,
        text: balloon.text,
      })
    }
  }
  return null
}
