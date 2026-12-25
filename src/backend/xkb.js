import { readFile } from 'rt:io'
import { builtin_model, clone_model } from 'rt:x11/server/ext/xkb-model.js'
import { create_session, sync_keyboard_record } from 'rt:x11/server/ext/xkb-state.js'
import { keysym_utf8 } from 'rt:x11/server/ext/xkb-compose.js'
import {
  build_native_state, close_native, extract_model, open_xkb, read_cstring,
} from './xkb-ffi.js'

const the_error = (error) => error
const the_null = () => null
const noop = () => {}

const snapshot_mods = (calls, state, component) => calls.serialize_mods.call(state, component)
const snapshot_layout = (calls, state, component) => calls.serialize_layout.call(state, component)

const native_snapshot = async (opened, state) => {
  const { calls } = opened
  const mods = (await snapshot_mods(calls, state, 8)) & 0xff
  const baseMods = (await snapshot_mods(calls, state, 1)) & 0xff
  const latchedMods = (await snapshot_mods(calls, state, 2)) & 0xff
  const lockedMods = (await snapshot_mods(calls, state, 4)) & 0xff
  const group = (await snapshot_layout(calls, state, 128)) & 0xff
  const baseGroup = await snapshot_layout(calls, state, 16)
  const latchedGroup = await snapshot_layout(calls, state, 32)
  const lockedGroup = (await snapshot_layout(calls, state, 64)) & 0xff
  return { mods, baseMods, latchedMods, lockedMods, group, lockedGroup, baseGroup, latchedGroup }
}

const native_update_key = async (opened, state, keycode, pressed) => {
  const before = await native_snapshot(opened, state)
  await opened.calls.state_update_key.call(state, keycode, pressed ? 1 : 0)
  return { before, after: await native_snapshot(opened, state) }
}

const native_latch_lock = async (opened, state, fields) => {
  const before = await native_snapshot(opened, state)
  const lockedMask = fields.affectModLocks ?? 0
  const latchedMask = fields.affectModLatches ?? 0
  const lockedMods = ((before.lockedMods & ~lockedMask) | ((fields.modLocks ?? 0) & lockedMask)) & 0xff
  const latchedMods = ((before.latchedMods & ~latchedMask) | ((fields.modLatches ?? 0) & latchedMask)) & 0xff
  const lockedGroup = fields.lockGroup === true ? fields.groupLock : before.lockedGroup
  const latchedGroup = fields.latchGroup === true ? fields.groupLatch : before.latchedGroup
  await opened.calls.state_update_mask.call(
    state, before.baseMods, latchedMods, lockedMods, before.baseGroup, latchedGroup, lockedGroup)
  return { before, after: await native_snapshot(opened, state) }
}

const native_keysym = async (opened, state, keycode) =>
  opened.calls.state_key_sym.call(state, keycode)

const native_text = async (opened, state, buffer, keycode) => {
  const count = await opened.calls.state_key_utf8.call(state, keycode, buffer, 64n)
  if (count <= 0) return keysym_utf8(await native_keysym(opened, state, keycode))
  const bytes = await read_cstring(opened.shim, buffer, 64)
  return bytes ?? ''
}

const attach_native = (session, opened, state, buffer) => {
  session.native_state = true
  session.native_snapshot = () => native_snapshot(opened, state)
  session.native_update_key = (keycode, pressed) => native_update_key(opened, state, keycode, pressed)
  session.native_latch_lock = (fields) => native_latch_lock(opened, state, fields)
  session.native_keysym = (keycode) => native_keysym(opened, state, keycode)
  session.native_text = (keycode) => native_text(opened, state, buffer, keycode)
  const dispose_pure = session.dispose
  session.dispose = async () => {
    dispose_pure?.()
    await close_native(opened, state).catch(noop)
    await opened.shim.free(buffer).catch(noop)
  }
  return session
}

const fallback_session = (rmlvo, reason) => {
  const model = { ...clone_model(builtin_model()), ...rmlvo }
  const session = create_session(model)
  session.native = false
  session.model = model
  session.reason = reason instanceof Error ? reason.message : String(reason ?? '')
  return session
}

export const create_keyboard = async (rmlvo = {}) => {
  const requested = {
    rules: rmlvo.rules ?? 'evdev',
    model: rmlvo.model ?? 'pc105',
    layout: rmlvo.layout ?? 'us',
    variant: rmlvo.variant ?? '',
    options: rmlvo.options ?? '',
  }
  const opened = await open_xkb(requested).catch(the_error)
  if (opened instanceof Error) return fallback_session(requested, opened)
  const model = await extract_model(opened.calls, opened.shim, opened.keymap, requested).catch(the_error)
  if (model instanceof Error) {
    await close_native(opened, null).catch(noop)
    return fallback_session(requested, model)
  }
  const state = await build_native_state(opened).catch(the_error)
  if (state instanceof Error) {
    await close_native(opened, null).catch(noop)
    return fallback_session(requested, state)
  }
  const buffer = await opened.shim.alloc(64)
  const session = create_session(model)
  session.native = true
  return attach_native(session, opened, state, buffer)
}

export const load_default_keyboard_file = async (path = '/etc/default/keyboard') => {
  const bytes = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  return typeof bytes === 'string' ? bytes : ''
}

export const install_keyboard = (state, session) => {
  state.xkb = session
  state.keymapModel = session.model
  const snapshot = session.snapshot()
  sync_keyboard_record(state, snapshot)
  return session
}

export const dispose_keyboard = async (state) => {
  const session = state?.xkb
  if (session?.dispose !== undefined) await session.dispose().catch(noop)
}

export const native_available = async () => {
  const opened = await open_xkb({ rules: 'evdev', model: 'pc105', layout: 'us', variant: '', options: '' }).catch(the_error)
  if (opened instanceof Error) return false
  await close_native(opened, null).catch(noop)
  return true
}
