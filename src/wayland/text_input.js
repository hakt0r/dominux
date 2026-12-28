import { EVENT_TYPES } from './events.js'
import { notify_host } from './host_notify.js'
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
const empty_pending = () => ({
  preedit: false,
  preeditText: '',
  cursorBegin: 0,
  cursorEnd: 0,
  delete: false,
  before: 0,
  after: 0,
  commit: false,
  commitText: '',
})
const empty_method = (id, client) => ({
  id,
  client,
  available: true,
  active: false,
  grab: null,
  pending: empty_pending(),
})
const clear_pending = (method) => {
  method.pending = empty_pending()
  return method
}
const pending_empty = (method) => !method.pending.preedit && !method.pending.delete && !method.pending.commit
export const create_text_input_bridge = (state, host, options = {}) => {
  const inputs = new Map()
  const methods = new Map()
  const popups = new Map()
  const panels = new Map()
  const virtualKeyboards = new Set()
  let activeInputId = null
  let activeMethodId = null
  const call = (name, ...args) => (supports(host, name) ? notify_host(host, name, ...args) : null)
  const input_of = (id) => {
    let input = inputs.get(id)
    if (input === undefined) {
      input = empty_input(id)
      inputs.set(id, input)
    }
    return input
  }
  const method_of = (id) => methods.get(id) ?? null
  const active_method = () => (activeMethodId === null ? null : method_of(activeMethodId))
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
    const current = active_method()
    const chosen = current !== null && current.available ? current : first_method()
    if (chosen === null) return null
    const activating = activeMethodId !== chosen.id || chosen.active === false
    activeMethodId = chosen.id
    chosen.active = true
    return sync_method(chosen, input, activating)
  }
  const deactivate_input = (input) => {
    if (input === null || activeInputId !== input.id) return null
    const method = active_method()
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
    const method = active_method()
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
    const pending = method.pending
    if (pending.delete) call('text_input_delete_surrounding', input.id, pending.before, pending.after)
    if (pending.commit) call('text_input_commit_string', input.id, pending.commitText)
    if (pending.preedit) {
      call('text_input_preedit', input.id, pending.preeditText, pending.cursorBegin, pending.cursorEnd)
    }
    call('text_input_done', input.id)
    return clear_pending(method)
  }
  const method_pending = (event, fields) => {
    const method = method_of(event.a)
    if (method !== null) Object.assign(method.pending, fields(event))
    return null
  }
  const EVENT_HANDLERS = {
    [EVENT_TYPES.TEXT_INPUT_ENTER]: (event) => {
      const input = input_of(event.a)
      if (activeInputId === input.id) deactivate_input(input)
      Object.assign(input, empty_input(input.id))
      input.surface = event.b
      return null
    },
    [EVENT_TYPES.TEXT_INPUT_LEAVE]: (event) => {
      const input = input_of(event.a)
      deactivate_input(input)
      Object.assign(input, empty_input(input.id))
      return null
    },
    [EVENT_TYPES.TEXT_INPUT_STATE]: (event) => {
      Object.assign(input_of(event.a), { enabled: event.b !== 0, hint: event.c, purpose: event.d })
      return null
    },
    [EVENT_TYPES.TEXT_INPUT_SURROUND]: (event) => {
      Object.assign(input_of(event.a), {
        surrounding: event.text,
        cursor: event.b,
        anchor: event.c,
        cause: event.d,
        causeSet: true,
      })
      return null
    },
    [EVENT_TYPES.TEXT_INPUT_CURSOR]: (event) => {
      input_of(event.a).cursorRect = { x: event.b, y: event.c, width: event.width, height: event.height }
      return null
    },
    [EVENT_TYPES.TEXT_INPUT_COMMIT]: (event) => apply_input_commit(input_of(event.a), event.b),
    [EVENT_TYPES.TEXT_INPUT_DESTROY]: (event) => {
      deactivate_input(inputs.get(event.a) ?? null)
      inputs.delete(event.a)
      return null
    },
    [EVENT_TYPES.INPUT_METHOD]: (event) => {
      if (event.b === 1) {
        methods.set(event.a, empty_method(event.a, event.c))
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
    },
    [EVENT_TYPES.IME_PREEDIT]: (event) =>
      method_pending(event, (e) => ({ preedit: true, preeditText: e.text, cursorBegin: e.b, cursorEnd: e.c })),
    [EVENT_TYPES.IME_DELETE]: (event) => method_pending(event, (e) => ({ delete: true, before: e.b, after: e.c })),
    [EVENT_TYPES.IME_COMMIT]: (event) => method_pending(event, (e) => ({ commit: true, commitText: e.text })),
    [EVENT_TYPES.IME_COMMIT_APPLIED]: (event) => {
      const method = method_of(event.a)
      return method === null ? null : forward_edits(method)
    },
    [EVENT_TYPES.IME_GRAB]: (event) => {
      const method = method_of(event.b)
      if (method !== null) method.grab = event.a
      return null
    },
    [EVENT_TYPES.INPUT_POPUP]: (event) => {
      const popup = { id: event.a, surface: event.b, method: event.c, rect: null }
      popups.set(popup.id, popup)
      if (typeof options.on_popup === 'function') options.on_popup(state, popup)
      return null
    },
    [EVENT_TYPES.INPUT_POPUP_RECT]: (event) => {
      const popup = popups.get(event.a)
      if (popup === undefined) return null
      popup.rect = { x: event.b, y: event.c, width: event.width, height: event.height }
      if (typeof options.on_popup_rect === 'function') options.on_popup_rect(state, popup, popup.rect)
      return null
    },
    [EVENT_TYPES.INPUT_PANEL]: (event) => {
      const panel = { id: event.a, surface: event.b, kind: event.c, output: event.d }
      panels.set(panel.id, panel)
      if (typeof options.on_panel === 'function') options.on_panel(state, panel)
      return null
    },
    [EVENT_TYPES.VIRTUAL_KEYBOARD]: (event) => {
      if (event.b === 1) virtualKeyboards.add(event.a)
      else virtualKeyboards.delete(event.a)
      if (typeof options.on_virtual_keyboard === 'function') options.on_virtual_keyboard(state, event.a, event.b === 1)
      return null
    },
    [EVENT_TYPES.VK_KEY]: (event) =>
      typeof options.on_virtual_key === 'function'
        ? options.on_virtual_key(state, event.a, { time: event.b, key: event.c, state: event.d })
        : null,
    [EVENT_TYPES.VK_MODS]: (event) =>
      typeof options.on_virtual_mods === 'function'
        ? options.on_virtual_mods(state, event.a, {
          depressed: event.b,
          latched: event.c,
          locked: event.d,
          group: event.width,
        })
        : null,
    [EVENT_TYPES.VK_KEYMAP]: (event) =>
      typeof options.on_virtual_keymap === 'function'
        ? options.on_virtual_keymap(state, event.a, { format: event.b, size: event.c })
        : null,
  }
  const handle = (event) => {
    const handler = EVENT_HANDLERS[event.type]
    return handler === undefined ? null : handler(event)
  }
  const stop = () => {
    const active = active_method()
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
