// text_input — text-input-v3 and input-method-v2 state machine. Native owns
// the wire objects and double-buffered state; this module tracks which text
// input is enabled, routes its state to the input method, and applies IME
// preedit/commit/delete edits back to the focused text input.

import { EVENT_TYPES } from './events.js'

const noop = () => {}

const record_call = (host, name, ...args) => {
  if (typeof host?.call !== 'function') return null
  const result = host.call(name, ...args)
  if (result !== null && typeof result?.catch === 'function') result.catch(noop)
  return result
}

const supports = (host, name) => typeof host?.has !== 'function' || host.has(name)

const empty_input = (id) => ({
  id,
  surface: null,
  enabled: false,
  hint: 0,
  purpose: 0,
  surrounding: '',
  cursor: 0,
  anchor: 0,
  cause: 0,
  causeSet: false,
  cursorRect: null,
  committed: 0,
})

const empty_method = (id, client) => ({
  id,
  client,
  available: true,
  active: false,
  grab: null,
  pending: { preedit: false, preeditText: '', cursorBegin: 0, cursorEnd: 0, delete: false, before: 0, after: 0, commit: false, commitText: '' },
})

const clear_pending = (method) => {
  method.pending.preedit = false
  method.pending.preeditText = ''
  method.pending.cursorBegin = 0
  method.pending.cursorEnd = 0
  method.pending.delete = false
  method.pending.before = 0
  method.pending.after = 0
  method.pending.commit = false
  method.pending.commitText = ''
  return method
}

const pending_empty = (method) =>
  !method.pending.preedit && !method.pending.delete && !method.pending.commit

export const create_text_input_bridge = (state, host, options = {}) => {
  const inputs = new Map()
  const methods = new Map()
  const popups = new Map()
  const panels = new Map()
  const virtualKeyboards = new Set()
  let activeInputId = null
  let activeMethodId = null

  const call = (name, ...args) => (supports(host, name) ? record_call(host, name, ...args) : null)

  const input_of = (id) => {
    let input = inputs.get(id)
    if (input === undefined) {
      input = empty_input(id)
      inputs.set(id, input)
    }
    return input
  }

  const method_of = (id) => methods.get(id) ?? null

  const first_method = () => {
    for (const method of methods.values()) if (method.available) return method
    return null
  }

  const sync_method = (method, input, activating) => {
    if (method === null || input === null) return null
    if (activating) call('input_method_activate', method.id)
    call('input_method_surrounding_text', method.id, input.surrounding, input.cursor, input.anchor)
    call('input_method_text_change_cause', method.id, input.causeSet ? input.cause : 0)
    call('input_method_content_type', method.id, input.hint, input.purpose)
    call('input_method_done', method.id)
    input.causeSet = false
    return method
  }

  const activate_input = (input) => {
    activeInputId = input.id
    const method = activeMethodId === null ? null : method_of(activeMethodId)
    const chosen = method !== null && method.available ? method : first_method()
    if (chosen === null) return null
    const activating = activeMethodId !== chosen.id || chosen.active === false
    activeMethodId = chosen.id
    chosen.active = true
    return sync_method(chosen, input, activating)
  }

  const deactivate_input = (input) => {
    if (input === null || activeInputId !== input.id) return null
    const method = activeMethodId === null ? null : method_of(activeMethodId)
    activeInputId = null
    if (method === null || !method.available) {
      activeMethodId = null
      return null
    }
    call('input_method_deactivate', method.id)
    call('input_method_done', method.id)
    method.active = false
    activeMethodId = null
    return method
  }

  const apply_input_commit = (input, serial) => {
    input.committed = serial
    if (!input.enabled) return deactivate_input(input)
    const method = activeMethodId === null ? null : method_of(activeMethodId)
    if (activeInputId !== input.id) return activate_input(input)
    if (method === null || !method.available) {
      activeMethodId = null
      return activate_input(input)
    }
    method.active = true
    return sync_method(method, input, false)
  }

  const forward_edits = (method) => {
    if (method === null || pending_empty(method)) return clear_pending(method)
    const input = activeInputId === null ? null : inputs.get(activeInputId) ?? null
    if (method.id !== activeMethodId || input === null || !input.enabled) return clear_pending(method)
    if (method.pending.delete) call('text_input_delete_surrounding', input.id, method.pending.before, method.pending.after)
    if (method.pending.commit) call('text_input_commit_string', input.id, method.pending.commitText)
    if (method.pending.preedit) {
      call('text_input_preedit', input.id, method.pending.preeditText,
        method.pending.cursorBegin, method.pending.cursorEnd)
    }
    call('text_input_done', input.id)
    return clear_pending(method)
  }

  const on_input_enter = (event) => {
    const input = input_of(event.a)
    if (activeInputId === input.id) deactivate_input(input)
    Object.assign(input, empty_input(input.id))
    input.surface = event.b
    return null
  }

  const on_input_leave = (event) => {
    const input = input_of(event.a)
    deactivate_input(input)
    Object.assign(input, empty_input(input.id))
    return null
  }

  const on_state = (event) => {
    const input = input_of(event.a)
    input.enabled = event.b !== 0
    input.hint = event.c
    input.purpose = event.d
    return null
  }

  const on_surround = (event) => {
    const input = input_of(event.a)
    input.surrounding = event.text
    input.cursor = event.b
    input.anchor = event.c
    input.cause = event.d
    input.causeSet = true
    return null
  }

  const on_cursor = (event) => {
    const input = input_of(event.a)
    input.cursorRect = { x: event.b, y: event.c, width: event.width, height: event.height }
    return null
  }

  const on_method = (event) => {
    if (event.b === 1) {
      const method = empty_method(event.a, event.c)
      methods.set(event.a, method)
      if (activeInputId !== null && activeMethodId === null) {
        const input = inputs.get(activeInputId)
        if (input !== undefined && input.enabled) activate_input(input)
      }
      return null
    }
    const method = methods.get(event.a)
    if (method !== undefined) method.available = false
    methods.delete(event.a)
    if (activeMethodId === event.a) activeMethodId = null
    return null
  }

  const on_ime_preedit = (event) => {
    const method = method_of(event.a)
    if (method === null) return null
    method.pending.preedit = true
    method.pending.preeditText = event.text
    method.pending.cursorBegin = event.b
    method.pending.cursorEnd = event.c
    return null
  }

  const on_ime_delete = (event) => {
    const method = method_of(event.a)
    if (method === null) return null
    method.pending.delete = true
    method.pending.before = event.b
    method.pending.after = event.c
    return null
  }

  const on_ime_commit = (event) => {
    const method = method_of(event.a)
    if (method === null) return null
    method.pending.commit = true
    method.pending.commitText = event.text
    return null
  }

  const on_ime_applied = (event) => {
    const method = method_of(event.a)
    if (method === null) return null
    return forward_edits(method)
  }

  const on_popup = (event) => {
    const popup = { id: event.a, surface: event.b, method: event.c, rect: null }
    popups.set(popup.id, popup)
    if (typeof options.on_popup === 'function') options.on_popup(state, popup)
    return null
  }

  const on_popup_rect = (event) => {
    const popup = popups.get(event.a)
    if (popup === undefined) return null
    popup.rect = { x: event.b, y: event.c, width: event.width, height: event.height }
    if (typeof options.on_popup_rect === 'function') options.on_popup_rect(state, popup, popup.rect)
    return null
  }

  const on_panel = (event) => {
    const panel = { id: event.a, surface: event.b, kind: event.c, output: event.d }
    panels.set(panel.id, panel)
    if (typeof options.on_panel === 'function') options.on_panel(state, panel)
    return null
  }

  const on_virtual_keyboard = (event) => {
    if (event.b === 1) virtualKeyboards.add(event.a)
    else virtualKeyboards.delete(event.a)
    if (typeof options.on_virtual_keyboard === 'function') options.on_virtual_keyboard(state, event.a, event.b === 1)
    return null
  }

  const handle = (event) => {
    switch (event.type) {
      case EVENT_TYPES.TEXT_INPUT_ENTER: return on_input_enter(event)
      case EVENT_TYPES.TEXT_INPUT_LEAVE: return on_input_leave(event)
      case EVENT_TYPES.TEXT_INPUT_STATE: return on_state(event)
      case EVENT_TYPES.TEXT_INPUT_SURROUND: return on_surround(event)
      case EVENT_TYPES.TEXT_INPUT_CURSOR: return on_cursor(event)
      case EVENT_TYPES.TEXT_INPUT_COMMIT:
        return apply_input_commit(input_of(event.a), event.b)
      case EVENT_TYPES.TEXT_INPUT_DESTROY: {
        const input = inputs.get(event.a) ?? null
        deactivate_input(input)
        inputs.delete(event.a)
        return null
      }
      case EVENT_TYPES.INPUT_METHOD: return on_method(event)
      case EVENT_TYPES.IME_PREEDIT: return on_ime_preedit(event)
      case EVENT_TYPES.IME_DELETE: return on_ime_delete(event)
      case EVENT_TYPES.IME_COMMIT: return on_ime_commit(event)
      case EVENT_TYPES.IME_COMMIT_APPLIED: return on_ime_applied(event)
      case EVENT_TYPES.IME_GRAB: {
        const method = method_of(event.b)
        if (method !== null) method.grab = event.a
        return null
      }
      case EVENT_TYPES.INPUT_POPUP: return on_popup(event)
      case EVENT_TYPES.INPUT_POPUP_RECT: return on_popup_rect(event)
      case EVENT_TYPES.INPUT_PANEL: return on_panel(event)
      case EVENT_TYPES.VIRTUAL_KEYBOARD: return on_virtual_keyboard(event)
      case EVENT_TYPES.VK_KEY:
        return typeof options.on_virtual_key === 'function'
          ? options.on_virtual_key(state, event.a, { time: event.b, key: event.c, state: event.d })
          : null
      case EVENT_TYPES.VK_MODS:
        return typeof options.on_virtual_mods === 'function'
          ? options.on_virtual_mods(state, event.a, {
            depressed: event.b, latched: event.c, locked: event.d, group: event.width,
          })
          : null
      case EVENT_TYPES.VK_KEYMAP:
        return typeof options.on_virtual_keymap === 'function'
          ? options.on_virtual_keymap(state, event.a, { format: event.b, size: event.c })
          : null
      default: return null
    }
  }

  const stop = () => {
    const active = activeMethodId === null ? null : method_of(activeMethodId)
    if (active !== null && active.available) {
      call('input_method_deactivate', active.id)
      call('input_method_done', active.id)
    }
    activeInputId = null
    activeMethodId = null
    return null
  }

  return {
    handle,
    stop,
    inputs,
    methods,
    popups,
    panels,
    virtualKeyboards,
    active_input: () => activeInputId,
    active_method: () => activeMethodId,
  }
}
