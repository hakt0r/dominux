// input — A-side input injection contract plus B-side proxy event capture.
// The default sink validates the wire shape and records events so the session
// can be tested without an X server.

import { validate_input } from './protocol.js'
import { grab_pointer, ungrab_pointer, EVENT_MASK } from 'rt:x11/wire.js'
import { empty_keymap, keysym_for_keycode, load_keymap } from './keys.js'

const the_error = (error) => error
const noop = () => ({ ok: true })
const SCROLL_UP = 4
const SCROLL_DOWN = 5
const SCROLL_LEFT = 6
const SCROLL_RIGHT = 7
const MAX_SCROLL_STEPS = 32

export const create_input = (options = {}) => {
  const injected = []
  const adapter = options.adapter ?? options
  const sink = typeof adapter.inject === 'function' ? adapter.inject : noop
  const stubbed = typeof adapter.inject !== 'function'

  const inject = async (raw) => {
    const checked = validate_input(raw)
    if (!checked.ok) return checked
    const result = await Promise.resolve()
      .then(() => sink(checked.metadata))
      .catch(the_error)
    if (result instanceof Error) return { ok: false, errors: [result.message], metadata: checked.metadata }
    if (result && result.ok === false) return result
    injected.push(checked.metadata)
    return { ...(result ?? {}), ok: true, metadata: checked.metadata, stubbed }
  }

  return {
    inject,
    injected: () => [...injected],
    clear: () => {
      injected.length = 0
    },
  }
}

const target_of = (options, event, context) => {
  if (typeof context.window === 'string') return context.window
  if (typeof options.window_of !== 'function') return null
  const resolved = options.window_of(event.window, event, context)
  if (typeof resolved === 'string') return resolved
  if (resolved !== null && typeof resolved === 'object') return resolved.window ?? null
  return null
}

const mouse_wheel = (button) => {
  if (button === SCROLL_UP) return { dx: 0, dy: -1 }
  if (button === SCROLL_DOWN) return { dx: 0, dy: 1 }
  if (button === SCROLL_LEFT) return { dx: -1, dy: 0 }
  if (button === SCROLL_RIGHT) return { dx: 1, dy: 0 }
  return null
}

const clamp_steps = (value) => Math.min(MAX_SCROLL_STEPS, Math.max(-MAX_SCROLL_STEPS, Math.trunc(value)))

export const create_input_forwarder = (options = {}) => {
  const connection = options.connection ?? null
  const state = {
    keymap: options.keymap ?? empty_keymap(),
    keymap_loaded: options.keymap !== undefined,
    buttons: new Set(),
    grabbed: false,
    forwarding: Promise.resolve(),
    forwarded: [],
  }
  const send = typeof options.send_input === 'function' ? options.send_input : null
  const scroll_enabled = options.scroll_buttons !== false
  const grab_enabled = options.grab_pointer !== false

  const ensure_keymap = async () => {
    if (state.keymap_loaded) return
    state.keymap_loaded = true
    if (connection === null) return
    const loaded = await load_keymap(connection).catch(the_error)
    if (!(loaded instanceof Error)) state.keymap = loaded
  }

  const emit = async (metadata, context) => {
    if (send === null) {
      state.forwarded.push(metadata)
      return { ok: true, metadata }
    }
    const result = await Promise.resolve().then(() => send(metadata, context)).catch(the_error)
    if (result instanceof Error) return { ok: false, errors: [result.message], metadata }
    if (result && result.ok === false) return result
    state.forwarded.push(metadata)
    return { ...(result ?? {}), ok: true, metadata }
  }

  const pointer_grab = async (event, context, pressed) => {
    if (!grab_enabled || connection === null || typeof connection.send !== 'function') return
    const window = context.grab_window ?? event.window
    if (pressed) {
      state.buttons.add(event.detail)
      if (state.grabbed) return
      const request = grab_pointer({
        window,
        owner_events: false,
        event_mask: EVENT_MASK.BUTTON_PRESS | EVENT_MASK.BUTTON_RELEASE | EVENT_MASK.POINTER_MOTION |
          EVENT_MASK.BUTTON_MOTION | EVENT_MASK.ENTER_WINDOW | EVENT_MASK.LEAVE_WINDOW,
        pointer_mode: 1,
        keyboard_mode: 1,
      })
      const reply = typeof connection.roundtrip === 'function'
        ? await Promise.resolve().then(() => connection.roundtrip(request)).catch(the_error)
        : await Promise.resolve().then(() => connection.send(request)).catch(the_error)
      if (reply instanceof Error) {
        state.buttons.delete(event.detail)
        return reply
      }
      if (reply instanceof Uint8Array && reply[1] !== 0) {
        state.buttons.delete(event.detail)
        return { ok: false, errors: ['pointer grab was refused'] }
      }
      state.grabbed = true
      return null
    }
    state.buttons.delete(event.detail)
    if (state.grabbed && state.buttons.size === 0) {
      state.grabbed = false
      const sent = await Promise.resolve().then(() => connection.send(ungrab_pointer())).catch(the_error)
      if (sent instanceof Error) return sent
    }
    return null
  }

  const handle = async (event, context = {}) => {
    const type = event?.type
    const target = target_of(options, event, context)
    if (target === null) return null
    if (type === 2 || type === 3) {
      await ensure_keymap()
      const keysym = keysym_for_keycode(state.keymap, event.keycode, event.state ?? 0)
      const metadata = {
        kind: 'key',
        window: target,
        keysym: keysym > 0 ? keysym : Math.max(1, event.keycode ?? 1),
        pressed: type === 2,
        modifiers: event.state ?? 0,
      }
      if (Number.isInteger(event.keycode) && event.keycode >= 0) metadata.keycode = event.keycode
      return emit(metadata, context)
    }
    if (type === 4 || type === 5) {
      const pressed = type === 4
      const wheel = scroll_enabled ? mouse_wheel(event.detail) : null
      if (wheel !== null) {
        if (!pressed) return null
        return emit({
          kind: 'scroll',
          window: target,
          dx: clamp_steps(wheel.dx),
          dy: clamp_steps(wheel.dy),
          x: event.x,
          y: event.y,
          modifiers: event.state ?? 0,
        }, context)
      }
      const grabbed = await pointer_grab(event, context, pressed)
      if (grabbed instanceof Error || grabbed?.ok === false) {
        return { ok: false, errors: grabbed?.errors ?? [grabbed.message], metadata: { kind: 'button', window: target } }
      }
      return emit({
        kind: 'button',
        window: target,
        button: event.detail,
        pressed,
        x: event.x,
        y: event.y,
        modifiers: event.state ?? 0,
      }, context)
    }
    if (type === 6) {
      return emit({
        kind: 'motion',
        window: target,
        x: event.x,
        y: event.y,
        modifiers: event.state ?? 0,
      }, context)
    }
    if (type === 9 || type === 10) {
      return emit({ kind: 'focus', window: target, focused: type === 9, modifiers: event.state ?? 0 }, context)
    }
    return null
  }

  const pump = async (events, context = {}) => {
    let list = events
    if (!Array.isArray(list)) {
      if (connection === null || typeof connection.pump !== 'function') return { ok: true, results: [] }
      const raw = await Promise.resolve().then(() => connection.pump()).catch(the_error)
      if (raw instanceof Error) return { ok: false, errors: [raw.message] }
      list = Array.isArray(raw) ? raw : []
    }
    const results = []
    for (const event of list) {
      const result = await handle(event, context)
      if (result !== null) results.push(result)
    }
    return { ok: results.every((item) => item?.ok !== false), results }
  }

  const close = async () => {
    state.buttons.clear()
    if (!state.grabbed || connection === null || typeof connection.send !== 'function') {
      state.grabbed = false
      return { ok: true }
    }
    state.grabbed = false
    const sent = await Promise.resolve().then(() => connection.send(ungrab_pointer())).catch(the_error)
    return sent instanceof Error ? { ok: false, errors: [sent.message] } : { ok: true }
  }

  return {
    handle,
    handle_event: handle,
    pump,
    close,
    ensure_keymap,
    forwarded: () => [...state.forwarded],
    grab_active: () => state.grabbed,
    pressed_buttons: () => [...state.buttons],
  }
}
