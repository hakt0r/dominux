// inject — A-side input injection. Uses a dedicated XI2 virtual master pair
// (XIChangeHierarchy AddMaster) with XIWarpPointer and XTestFakeInput
// deviceid, falling back to core XTest + focus/warp.

import {
  XINPUT_DEVICE,
  XTEST_FAKE_INPUT,
  get_window_attributes,
  parse_xi_devices,
  query_extension,
  query_extension_reply,
  set_input_focus,
  warp_pointer,
  xi_change_hierarchy,
  xi_add_master,
  xi_query_device,
  xi_query_version,
  xi_set_focus,
  xi_warp_pointer,
  xtest_fake_input,
} from 'rt:x11/wire.js'
import { validate_input } from './protocol.js'
import { parse_window_id, normalize_display } from './window-id.js'
import { empty_keymap, keycode_for_keysym, load_keymap, MODIFIER_MASK } from './keys.js'

const the_error = (error) => error
const fail = (errors, extra = {}) => ({ ok: false, errors: Array.isArray(errors) ? errors : [String(errors)], ...extra })
const MASTER_POINTER = XINPUT_DEVICE.MasterPointer
const MASTER_KEYBOARD = XINPUT_DEVICE.MasterKeyboard
const BUTTON_PRESS = XTEST_FAKE_INPUT.ButtonPress
const BUTTON_RELEASE = XTEST_FAKE_INPUT.ButtonRelease
const KEY_PRESS = XTEST_FAKE_INPUT.KeyPress
const KEY_RELEASE = XTEST_FAKE_INPUT.KeyRelease
const SCROLL_BUTTONS = Object.freeze({ up: 4, down: 5, left: 6, right: 7 })
const DEFAULT_MASTER_NAME = 'dominux mesh'
const MAX_SCROLL_STEPS = 32

const send_request = async (connection, packet) => {
  const result = await Promise.resolve().then(() => connection.send(packet)).catch(the_error)
  return result instanceof Error ? result : null
}

const roundtrip_request = (connection, packet) =>
  Promise.resolve().then(() => connection.roundtrip(packet)).catch(the_error)

const extension_major = async (connection, name) => {
  const reply = await roundtrip_request(connection, query_extension(name))
  if (!(reply instanceof Uint8Array) || reply[0] !== 1) return 0
  const info = query_extension_reply(reply)
  return info.present ? info.major : 0
}

const find_master_pair = (devices, name) => {
  let pointer = 0
  let keyboard = 0
  for (const device of devices) {
    if (device.name !== name) continue
    if (device.use === MASTER_POINTER) pointer = device.id
    if (device.use === MASTER_KEYBOARD) keyboard = device.id
  }
  return pointer !== 0 && keyboard !== 0 ? { pointer, keyboard } : null
}

const scroll_steps = (value) => Math.min(MAX_SCROLL_STEPS, Math.max(0, Math.trunc(Math.abs(value))))
const scroll_sequence = (dx, dy) => {
  const sequence = []
  const vertical = dy > 0 ? SCROLL_BUTTONS.down : SCROLL_BUTTONS.up
  const horizontal = dx > 0 ? SCROLL_BUTTONS.right : SCROLL_BUTTONS.left
  for (let index = 0; index < scroll_steps(dy); index++) sequence.push(vertical)
  for (let index = 0; index < scroll_steps(dx); index++) sequence.push(horizontal)
  return sequence
}

const shared_check = async (options, metadata) => {
  const shared = options.is_shared
  if (shared === undefined || shared === null) return true
  if (shared instanceof Set) return shared.has(metadata.window)
  if (Array.isArray(shared)) return shared.includes(metadata.window)
  if (typeof shared === 'function') {
    const allowed = await Promise.resolve().then(() => shared(metadata.window, metadata)).catch(() => false)
    return allowed === true
  }
  return true
}

export const create_injector = (options = {}) => {
  const connection = options.connection ?? options.x ?? null
  if (connection === null || connection === undefined || typeof connection.send !== 'function') {
    return new Error('mesh inject: an X connection with send() is required')
  }
  const host = options.host ?? 'desktop'
  const display = options.display ?? ':1'
  const allow_fallback = options.allow_fallback !== false
  const master_name = typeof options.virtual_master === 'object' && options.virtual_master !== null
    ? options.virtual_master.name ?? DEFAULT_MASTER_NAME
    : options.virtual_master_name ?? DEFAULT_MASTER_NAME
  const use_master = options.virtual_master !== false
  const state = {
    connection,
    host,
    display,
    initialized: false,
    init_promise: null,
    keymap: empty_keymap(),
    xtest_major: 0,
    xi_major: 0,
    virtual: null,
    virtual_error: null,
    injected: [],
  }

  const load_keymap_once = async () => {
    if (options.keymap === false) return
    if (options.keymap !== undefined && options.keymap !== null && typeof options.keymap === 'object') {
      state.keymap = options.keymap
      return
    }
    const loaded = await load_keymap(connection).catch(the_error)
    if (loaded instanceof Error) return
    state.keymap = loaded
  }

  const create_virtual_master = async () => {
    if (state.xi_major === 0) return null
    const version = await roundtrip_request(connection, xi_query_version(state.xi_major, 2, 4))
    if (version instanceof Error) {
      state.virtual_error = version
      return null
    }
    if (!(version instanceof Uint8Array) || version[0] !== 1) return null
    const changed = await send_request(connection, xi_change_hierarchy(state.xi_major, [xi_add_master(master_name)]))
    if (changed !== null) {
      state.virtual_error = changed
      return null
    }
    const reply = await roundtrip_request(connection, xi_query_device(state.xi_major, 0))
    if (reply instanceof Error) {
      state.virtual_error = reply
      return null
    }
    if (!(reply instanceof Uint8Array) || reply[0] !== 1) return null
    const found = find_master_pair(parse_xi_devices(reply).devices, master_name)
    if (found === null) return null
    return { ...found, name: master_name, major: state.xi_major }
  }

  const init = () => {
    if (state.initialized) return Promise.resolve(state)
    if (state.init_promise !== null) return state.init_promise
    state.init_promise = (async () => {
      await load_keymap_once()
      state.xi_major = options.xi_major ?? await extension_major(connection, 'XInputExtension')
      state.xtest_major = options.xtest_major ?? await extension_major(connection, 'XTEST')
      if (use_master) state.virtual = await create_virtual_master()
      if (state.virtual === null && options.virtual_master === true && !allow_fallback) {
        state.virtual_error = state.virtual_error ?? new Error('virtual master is unavailable')
      }
      state.initialized = true
      return state
    })().catch((error) => {
      state.init_promise = null
      throw error
    })
    return state.init_promise
  }

  const window_alive = async (xid) => {
    if (options.verify_window === false || typeof connection.roundtrip !== 'function') return true
    const reply = await Promise.resolve().then(() => connection.roundtrip(get_window_attributes(xid))).catch(the_error)
    if (reply instanceof Error) return false
    if (reply instanceof Uint8Array && reply[0] === 0) return false
    return true
  }

  const warp = async (xid, x, y) => {
    if (state.virtual !== null) {
      return send_request(connection, xi_warp_pointer(state.virtual.major, {
        dst: xid, dst_x: x, dst_y: y, deviceid: state.virtual.pointer,
      }))
    }
    return send_request(connection, warp_pointer({ dst: xid, dst_x: x, dst_y: y }))
  }

  const fake_input = async (fields) => {
    if (state.xtest_major === 0) return new Error('XTEST extension is unavailable')
    return send_request(connection, xtest_fake_input(state.xtest_major, fields))
  }

  const key_path = (metadata) => {
    const resolved = keycode_for_keysym(state.keymap, metadata.keysym, metadata.modifiers ?? 0)
    if (resolved !== null) return { keycode: resolved, source: 'keysym' }
    if (Number.isInteger(metadata.keycode) && metadata.keycode > 0) return { keycode: metadata.keycode, source: 'keycode' }
    return null
  }

  const inject_motion = async (xid, metadata) => {
    const error = await warp(xid, metadata.x, metadata.y)
    if (error !== null) return fail([error.message])
    return { ok: true, path: state.virtual !== null ? 'xi2' : 'core', kind: 'motion' }
  }

  const inject_button = async (xid, metadata) => {
    if (metadata.x !== undefined && metadata.y !== undefined) {
      const warped = await warp(xid, metadata.x, metadata.y)
      if (warped !== null) return fail([warped.message])
    }
    const deviceid = state.virtual !== null ? state.virtual.pointer : 0
    const error = await fake_input({
      type: metadata.pressed ? BUTTON_PRESS : BUTTON_RELEASE,
      detail: metadata.button,
      deviceid,
    })
    if (error !== null) return fail([error.message])
    return { ok: true, path: state.virtual !== null ? 'xi2' : 'core', kind: 'button', deviceid }
  }

  const inject_key = async (metadata) => {
    const resolved = key_path(metadata)
    if (resolved === null) return fail([`no keycode for keysym 0x${Number(metadata.keysym).toString(16)}`])
    const deviceid = state.virtual !== null ? state.virtual.keyboard : 0
    const error = await fake_input({
      type: metadata.pressed ? KEY_PRESS : KEY_RELEASE,
      detail: resolved.keycode,
      deviceid,
    })
    if (error !== null) return fail([error.message])
    return { ok: true, path: state.virtual !== null ? 'xi2' : 'core', kind: 'key', keycode: resolved.keycode, deviceid }
  }

  const inject_scroll = async (xid, metadata) => {
    if (metadata.x !== undefined && metadata.y !== undefined) {
      const warped = await warp(xid, metadata.x, metadata.y)
      if (warped !== null) return fail([warped.message])
    }
    const deviceid = state.virtual !== null ? state.virtual.pointer : 0
    for (const button of scroll_sequence(metadata.dx, metadata.dy)) {
      const press = await fake_input({ type: BUTTON_PRESS, detail: button, deviceid })
      if (press !== null) return fail([press.message])
      const release = await fake_input({ type: BUTTON_RELEASE, detail: button, deviceid })
      if (release !== null) return fail([release.message])
    }
    return { ok: true, path: state.virtual !== null ? 'xi2' : 'core', kind: 'scroll', deviceid }
  }

  const inject_focus = async (xid, metadata) => {
    const window = metadata.focused ? xid : 0
    if (state.virtual !== null) {
      const error = await send_request(connection, xi_set_focus(state.virtual.major, {
        window, deviceid: state.virtual.keyboard,
      }))
      if (error !== null) return fail([error.message])
      return { ok: true, path: 'xi2', kind: 'focus', deviceid: state.virtual.keyboard }
    }
    const error = await send_request(connection, set_input_focus({ window, revert_to: 2 }))
    if (error !== null) return fail([error.message])
    return { ok: true, path: 'core', kind: 'focus' }
  }

  const inject = async (raw) => {
    const checked = validate_input(raw)
    if (!checked.ok) return checked
    const metadata = checked.metadata
    const parsed = parse_window_id(metadata.window)
    if (parsed === null || parsed.host !== host || parsed.display !== normalize_display(display)) {
      return fail([`input rejected: window ${metadata.window} is not local`])
    }
    if (!await shared_check(options, metadata)) {
      return fail([`input rejected: window ${metadata.window} is not shared`])
    }
    await init()
    if (!await window_alive(parsed.xid)) {
      return fail([`input rejected: window ${metadata.window} is destroyed or unavailable`])
    }
    if (state.virtual === null && options.virtual_master === true && !allow_fallback) {
      return fail([state.virtual_error?.message ?? 'virtual master is unavailable'])
    }
    let result = null
    if (metadata.kind === 'motion') result = await inject_motion(parsed.xid, metadata)
    else if (metadata.kind === 'button') result = await inject_button(parsed.xid, metadata)
    else if (metadata.kind === 'key') result = await inject_key(metadata)
    else if (metadata.kind === 'scroll') result = await inject_scroll(parsed.xid, metadata)
    else if (metadata.kind === 'focus') result = await inject_focus(parsed.xid, metadata)
    if (result instanceof Error) return fail([result.message])
    if (result?.ok === false) return result
    state.injected.push({ metadata, result })
    return { ...result, metadata }
  }

  return {
    inject,
    init,
    injected: () => [...state.injected],
    clear: () => { state.injected.length = 0 },
    virtual_master: () => (state.virtual === null ? null : { ...state.virtual }),
    keymap: () => state.keymap,
    extensions: () => ({ xi: state.xi_major, xtest: state.xtest_major }),
    window_alive,
    scroll_buttons: scroll_sequence,
  }
}

export { MODIFIER_MASK }
