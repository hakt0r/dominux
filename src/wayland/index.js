// index — the public waylandX entry point. Opt-in, and never fatal.

import { env } from 'rt:io'
import { create_activation_bridge } from './activation.js'
import { capture_enabled, create_capture_bridge, screencopy_enabled } from './capture.js'
import { create_constraint_bridge } from './constraints.js'
import { create_cursor_bridge } from './cursor.js'
import { create_data_bridge } from './data.js'
import { create_dnd_bridge } from './dnd.js'
import { sync_dmabuf, sync_syncobj_device } from './dmabuf.js'
import { EVENT_TYPES } from './events.js'
import { open_host } from './host.js'
import { create_idle_bridge } from './idle.js'
import { create_layer_bridge, layer_shell_enabled } from './layer.js'
import { create_gesture_bridge } from './gestures.js'
import { build_keymap, modifier_state_of, repeat_info_of } from './keymap.js'
import { sync_outputs } from './outputs.js'
import { create_relative_pointer_bridge } from './relative_pointer.js'
import { create_seat, X_TO_EVDEV } from './seat.js'
import { create_surface_mapper } from './surface.js'
import { create_text_input_bridge } from './text_input.js'
import { create_touch_bridge } from './touch.js'

const noop = () => {}
const the_null = () => null
const the_error = (error) => error
const the_zero_count = () => 0

const off = (state) => !(state.waylandSurfaces instanceof Map) || !state.waylandCommands

const sync_initial_output = (state, commands) =>
  Promise.resolve().then(() => sync_outputs(state, commands)).catch(the_null)

const sync_surfaces = (state) => {
  if (typeof state.waylandSync !== 'function') return Promise.resolve(null)
  return Promise.resolve().then(() => state.waylandSync(state)).catch(the_error)
}

export const wayland_socket_name = (display) => `dominux-${display}-wayland`

export const apply_wayland_scale = async (state) => {
  if (off(state)) return 0
  const count = await Promise.resolve()
    .then(() => sync_outputs(state, state.waylandCommands))
    .catch(the_zero_count)
  await sync_surfaces(state)
  return count instanceof Error ? 0 : count
}

const enabled = (config) => {
  if (config?.wayland === false) return false
  if (config?.wayland === true) return true
  return env('DOMINUX_WAYLAND') === '1'
}

const display_number = (state, config) => {
  const value = Number(config?.display ?? state?.config?.display ?? 0)
  return Number.isInteger(value) ? value : 0
}

const close_display = (display) => Promise.resolve().then(() => display.stop?.()).catch(noop)

export const open_wayland = async (state, config = {}, deps = {}) => {
  if (!enabled(config)) return null
  const name = wayland_socket_name(display_number(state, config))
  const library = config.wlLibrary ?? undefined
  const open = deps.open_host ?? open_host
  let data = null
  let mapper = null
  const forward = typeof config.onEvent === 'function' ? config.onEvent : noop
  const reportedErrors = new Set()
  const report_error = (event) => {
    const key = `${event.a}:${event.b}:${event.c}:${event.text}`
    if (reportedErrors.has(key)) return
    reportedErrors.add(key)
    const origin = `client ${event.b}, object ${event.c}, code ${event.a}`
    console.error(`dominux: wayland protocol error (${origin}): ${event.text}`)
  }
  const ACTIVITY_METHODS = Object.freeze([
    'key', 'modifiers', 'focus_window', 'pointer_at', 'pointer_enter', 'motion', 'button', 'axis', 'scroll',
  ])
  let textInput = null
  let activation = null
  let idle = null
  let constraints = null
  let gestures = null
  let touch = null
  let relative = null
  let seat = null
  let cursorBridge = null
  let drag = null
  let layer = null
  let capture = null
  const on_event = async (event) => {
    if (event.type === EVENT_TYPES.ERROR) report_error(event)
    const taken = drag?.handle(event) === true
    if (!taken) data?.handle(event)
    cursorBridge?.handle(event)
    layer?.handle(event)
    const captured = capture?.handle(event)
    if (captured !== null && captured !== undefined && typeof captured.then === 'function') {
      await captured.catch(the_error)
    }
    textInput?.handle(event)
    activation?.handle(event)
    idle?.handle(event)
    const constraint = constraints?.handle(event) ?? null
    if (constraint !== null && event.type === EVENT_TYPES.POINTER_CONSTRAINT &&
        seat !== null && seat.pointer_surface() === constraint.surface) {
      await Promise.resolve(constraints.activate(constraint.id, true)).catch(the_null)
    }
    await Promise.resolve().then(() => forward(event)).catch(noop)
    if (mapper === null) return
    const failed = await Promise.resolve().then(() => mapper.handle(event)).catch(the_error)
    if (failed instanceof Error) console.error('dominux: wayland event failed:', failed.stack ?? failed)
  }
  const display = await open(name, on_event, { library }).catch(the_null)
  if (display === null) return null
  const commands = display.commands ?? null
  if (commands === null) {
    await close_display(display)
    return null
  }
  mapper = create_surface_mapper(state, commands)
  const host = { call: display.call, has: display.has }
  drag = create_dnd_bridge(state, host)
  data = create_data_bridge(state, host, { foreign_send: (event) => drag.handle_send(event) })
  cursorBridge = create_cursor_bridge(state)
  state.waylandCursorBridge = cursorBridge
  layer = create_layer_bridge(state, host, { enabled: layer_shell_enabled(config) })
  state.waylandLayer = layer
  capture = create_capture_bridge(state, host, {
    enabled: capture_enabled(config),
    screencopy: screencopy_enabled(config),
  })
  state.waylandCapture = capture
  constraints = create_constraint_bridge(state, host)
  gestures = create_gesture_bridge(host)
  touch = create_touch_bridge(host)
  relative = create_relative_pointer_bridge(host)
  state.waylandConstraints = constraints
  state.waylandGestures = gestures
  state.waylandTouch = touch
  state.waylandRelative = relative
  await sync_dmabuf(state, commands)
  await sync_syncobj_device(state, commands)
  textInput = create_text_input_bridge(state, host, {
    on_virtual_key: (target, _vk, event) => {
      idle?.note_activity()
      const keycode = event.key + X_TO_EVDEV
      const pressed = event.state === 1
      const inject = target.hooks?.ext?.input?.key
      return typeof inject === 'function' ? inject(target, keycode, pressed) : null
    },
    on_virtual_mods: (target, _vk, mods) => {
      idle?.note_activity()
      const keyboard = target.input?.keyboard
      if (keyboard === undefined) return null
      keyboard.shift = (mods.depressed & 0x01) !== 0
      keyboard.control = (mods.depressed & 0x04) !== 0
      keyboard.mod1 = (mods.depressed & 0x08) !== 0
      keyboard.mod2 = (mods.depressed & 0x10) !== 0
      keyboard.mod3 = (mods.depressed & 0x20) !== 0
      keyboard.mod4 = (mods.depressed & 0x40) !== 0
      keyboard.mod5 = (mods.depressed & 0x80) !== 0
      keyboard.latchedMods = mods.latched
      keyboard.lockedMods = mods.locked
      keyboard.group = mods.group
      target.waylandSeat?.modifiers(mods.depressed, mods.latched, mods.locked, mods.group)
      return null
    },
  })
  state.waylandSurfaces = mapper.surfaces
  state.waylandCommands = commands
  state.waylandData = data
  state.waylandDnd = drag
  state.waylandTextInput = textInput
  state.waylandSync = (target) => mapper.sync(target ?? state)
  activation = create_activation_bridge(state, host)
  state.waylandActivation = activation
  idle = create_idle_bridge(state, host)
  state.waylandIdle = idle
  await sync_initial_output(state, commands)
  seat = create_seat({ call: display.call, has: display.has },
    { constraints, gestures, touch, relative, state })
  for (const name of ACTIVITY_METHODS) {
    const original = seat[name]
    if (typeof original !== 'function') continue
    seat[name] = (...args) => {
      idle?.note_activity()
      return original.apply(seat, args)
    }
  }
  state.waylandSeat = seat
  state.waylandDisplay = display
  const refresh_keymap = async () => {
    await display.set_keymap(build_keymap(state))
    const keyboard = state.input?.keyboard
    if (keyboard === undefined) return
    const mods = modifier_state_of(keyboard)
    await Promise.resolve(seat.modifiers(mods.depressed, mods.latched, mods.locked, mods.group)).catch(noop)
    const repeat = repeat_info_of(keyboard)
    await Promise.resolve(seat.repeat_info(repeat.delay, repeat.interval)).catch(noop)
  }
  state.waylandKeymapRefresh = () => Promise.resolve().then(refresh_keymap).catch(noop)
  state.waylandRepeatInfo = (delay, interval) => seat.repeat_info(delay, interval)
  await state.waylandKeymapRefresh()
  const dispatch = async (target) => {
    await display.dispatch()
    await data.sync()
    await Promise.resolve().then(() => drag?.sync()).catch(the_error)
    await data.pump()
    await Promise.resolve().then(() => sync_outputs(target ?? state, commands)).catch(the_error)
    await mapper.sync(target ?? state)
  }
  const present = async () => {
    await mapper.present()
    await Promise.resolve().then(() => drag?.sync()).catch(the_error)
    await data.pump()
    await display.flush_clients()
  }
  const stop = async () => {
    if (textInput !== null) textInput.stop()
    if (data !== null) await Promise.resolve(data.stop()).catch(noop)
    if (drag !== null) await Promise.resolve(drag.stop()).catch(noop)
    if (layer !== null) layer.stop()
    if (capture !== null) capture.stop()
    await close_display(display)
  }
  return {
    fd: display.fd, dispatch, present, stop, seat, data, textInput, activation, idle,
    constraints, gestures, touch, relative, drag, cursor: cursorBridge, layer, capture,
  }
}
