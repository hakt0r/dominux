import { drawn_from } from './xembed-model.js'
import {
  ACCELERATOR_FLAG,
  EVENT,
  FOCUS,
  OPCODE,
  parse_xembed_message,
  tray_message_data,
  tray_request,
  XEMBED,
} from './xembed-protocol.js'

const target_of = (model, request, event) => {
  for (const candidate of [request.data1, request.detail, event?.window]) {
    if (typeof candidate === 'number' && model.has(candidate)) return candidate
  }
  const shown = model.visible_icons()
  if (shown.length === 0) return null
  return drawn_from(shown.find((window) => model.is_modal(window)), shown, 0, model.focused())
}
const stamp = (effect, request) => effect === null ? null : Object.freeze({ ...effect, timestamp: request.timestamp })
const XEMBED_HANDLERS = {
  [XEMBED.FOCUS_IN]: (model, request, event) => {
    const target = target_of(model, request, event)
    return target === null ? null : stamp(model.focus(target, request.detail ?? FOCUS.CURRENT), request)
  },
  [XEMBED.FOCUS_OUT]: (model, request, event) => {
    const target = target_of(model, request, event)
    return target === null ? null : stamp(model.blur(target), request)
  },
  [XEMBED.REQUEST_FOCUS]: (model, request, event) => {
    const preferred = model.has(request.data1) ? request.data1 : (model.has(event?.window) ? event.window : 0)
    return stamp(model.request_focus(preferred), request)
  },
  [XEMBED.FOCUS_NEXT]: (model, request) =>
    stamp(model.focus_next(model.has(request.data1) ? request.data1 : 0, 1), request),
  [XEMBED.FOCUS_PREV]: (model, request) =>
    stamp(model.focus_next(model.has(request.data1) ? request.data1 : 0, -1), request),
  [XEMBED.WINDOW_ACTIVATE]: (model) => {
    const effect = model.set_active(true)
    return effect.changed ? effect : null
  },
  [XEMBED.WINDOW_DEACTIVATE]: (model) => {
    const effect = model.set_active(false)
    return effect.changed ? effect : null
  },
}
const ACCELERATOR_HANDLERS = {
  [XEMBED.REGISTER_ACCELERATOR]: (model, request, target) => {
    const entry = model.register_accelerator(target, {
      id: request.detail,
      keysym: request.data1,
      modifiers: request.data2,
    })
    return entry === null ? null : Object.freeze({ type: 'register_accelerator', window: target, ...entry })
  },
  [XEMBED.UNREGISTER_ACCELERATOR]: (model, request, target) =>
    Object.freeze({
      type: 'unregister_accelerator',
      window: target,
      id: request.detail,
      removed: model.unregister_accelerator(target, request.detail),
    }),
  [XEMBED.ACTIVATE_ACCELERATOR]: (model, request, target) =>
    Object.freeze({
      type: 'activate_accelerator',
      window: target,
      id: request.detail,
      flags: request.data1,
      overloaded: (request.data1 & ACCELERATOR_FLAG.OVERLOADED) !== 0,
    }),
}
const xembed_effect = (model, request, event) => {
  const direct = XEMBED_HANDLERS[request.opcode]
  if (direct !== undefined) return direct(model, request, event)
  const target = target_of(model, request, event)
  if (target === null) return null
  const accelerator = ACCELERATOR_HANDLERS[request.opcode]
  if (accelerator !== undefined) return accelerator(model, request, target)
  return key_effect(model, request, target)
}
const key_effect = (model, request, target) => {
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
const balloon_effect = (model, event, atoms) => {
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
const message_effect = (model, event, atoms) => {
  const request = tray_request(event, atoms)
  if (request !== null) return opcode_effect(model, request, event)
  if (event.message_type === atoms._XEMBED) {
    const message = parse_xembed_message(event.data)
    return message === null ? null : xembed_effect(model, message, event)
  }
  if (event.message_type === atoms._NET_SYSTEM_TRAY_MESSAGE_DATA) return balloon_effect(model, event, atoms)
  return null
}
const removed = (model, window) => model.undock(window) ? Object.freeze({ type: 'remove', window }) : null
const unmap_effect = (model, event) => {
  if (event.from_configure === 1 || event.from_configure === true) return null
  if (model.consume_unmap(event.window)) return null
  if (model.has(event.window)) {
    if (model.icon_info(event.window).mapped === false) return null
    if (model.overflow_icons().includes(event.window)) return null
  }
  return removed(model, event.window)
}
const reparent_effect = (model, event) => {
  if (!model.has(event.window) || event.parent === undefined || event.parent === null) return null
  if (event.parent === model.dock_window?.()) return null
  return removed(model, event.window)
}
export const apply_event = (model, event, atoms = {}) => {
  if (event === null || event === undefined) return null
  if (event.type === EVENT.SELECTION_CLEAR) {
    return Object.freeze({ type: 'selection_clear', windows: model.selection_clear() })
  }
  if (event.type === EVENT.UNMAP_NOTIFY) return unmap_effect(model, event)
  if (event.type === EVENT.DESTROY_NOTIFY) return removed(model, event.window)
  if (event.type === EVENT.REPARENT_NOTIFY) return reparent_effect(model, event)
  if (event.type === EVENT.CLIENT_MESSAGE) return message_effect(model, event, atoms)
  return null
}
