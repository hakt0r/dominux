import { FOCUS } from 'rt:x11/server/protocol/opcodes.js'
import { create_grabs, create_passive } from 'rt:x11/server/grabs.js'
import {
  bind_state_aliases,
  core_master,
  device_record,
  is_core_master,
  keyboard_of,
  master_for_source,
  master_of_device,
  masters_of,
  pointer_of,
  resolve_master,
} from 'rt:x11/server/input/masters.js'
export {
  bind_state_aliases,
  core_master,
  device_record,
  is_core_master,
  keyboard_of,
  master_for_source,
  master_of_device,
  masters_of,
  pointer_of,
  resolve_master,
}
export const DEFAULT_REPEAT_DELAY = 660, DEFAULT_REPEAT_INTERVAL = 40
const MODIFIER_FIELDS = Object.freeze(['shift', 'lock', 'control', 'mod1', 'mod2', 'mod3', 'mod4', 'mod5'])
const CURSOR_EXTRAS = Object.freeze(['imageHandle', 'hidden', 'serialMark', 'xi'])
export const create_pointer = (screen) => ({
  x: Math.floor((screen?.width ?? 0) / 2),
  y: Math.floor((screen?.height ?? 0) / 2),
  buttons: 0,
  child: 0,
  window: null,
  path: null,
  syncing: false,
  confineTo: 0,
})
export const create_keyboard = () => {
  const keyboard = {
    focus: FOCUS.PointerRoot,
    revertTo: 0,
    keycode: 0,
    modifiers: Object.fromEntries(MODIFIER_FIELDS.map((name) => [name, false])),
    latchedMods: 0,
    lockedMods: 0,
    group: 0,
    lockedGroup: 0,
    baseGroup: 0,
    latchedGroup: 0,
    repeatDelay: DEFAULT_REPEAT_DELAY,
    repeatInterval: DEFAULT_REPEAT_INTERVAL,
    repeatRate: Math.round(1000 / DEFAULT_REPEAT_INTERVAL),
    repeatEnabled: true,
    leds: 0,
    keysDown: new Set(),
    repeatTimers: new Map(),
    xkb: null,
  }
  for (const name of MODIFIER_FIELDS) {
    Object.defineProperty(keyboard, name, {
      enumerable: true,
      configurable: true,
      get: () => keyboard.modifiers[name],
      set: (value) => {
        keyboard.modifiers[name] = value
      },
    })
  }
  return keyboard
}
export const create_cursor_record = () => {
  const cursor = {
    resourceId: undefined,
    image: undefined,
    pixels: undefined,
    mask: undefined,
    hotspot: undefined,
    visible: undefined,
    serial: undefined,
    lastBox: null,
  }
  for (const name of CURSOR_EXTRAS) {
    Object.defineProperty(cursor, name, { enumerable: false, configurable: true, writable: true, value: undefined })
  }
  return cursor
}
export const create_master_pair = (fields = {}, screen = null, passive = create_passive()) => {
  const pointerId = fields.pointerId ?? 2, keyboardId = fields.keyboardId ?? pointerId + 1
  return {
    pointerId,
    keyboardId,
    name: fields.name ?? (pointerId === 2 && keyboardId === 3 ? 'Virtual core' : ''),
    enabled: fields.enabled !== false,
    pointer: fields.pointer ?? create_pointer(screen),
    keyboard: fields.keyboard ?? create_keyboard(),
    grabs: fields.grabs ?? create_grabs(passive),
    cursor: fields.cursor ?? create_cursor_record(),
    barrierReleases: fields.barrierReleases ?? new Map(),
    mru: fields.mru ?? 0,
  }
}
const core_master_of = (
  input,
) => (input?.masters instanceof Map ? input.masters.get(input.core?.pointer ?? 2) ?? null : null)
const define_alias = (input, property, read, write) => {
  Object.defineProperty(input, property, {
    enumerable: true,
    configurable: true,
    get: () => read(input),
    set: (value) => {
      if (write(input, value)) return
      Object.defineProperty(input, property, { value, writable: true, configurable: true, enumerable: true })
    },
  })
}
const define_input_aliases = (input) => {
  for (const field of ['pointer', 'keyboard', 'grabs']) {
    define_alias(input, field, (target) => core_master_of(target)?.[field], (target, value) => {
      const master = core_master_of(target)
      if (master === null) {
        return false
      }
      master[field] = value
      return true
    })
  }
  for (const field of ['keysDown', 'repeatTimers']) {
    define_alias(input, field, (target) => core_master_of(target)?.keyboard?.[field], (target, value) => {
      const keyboard = core_master_of(target)?.keyboard
      if (keyboard == null) {
        return false
      }
      keyboard[field] = value
      return true
    })
  }
}
const default_devices = () => [
  {
    id: 2,
    name: 'Virtual core pointer',
    use: 'master',
    type: 'pointer',
    attachment: 0,
    paired: 3,
    enabled: true,
    buttons: 5,
    axes: 2,
  },
  { id: 3, name: 'Virtual core keyboard', use: 'master', type: 'keyboard', attachment: 0, paired: 2, enabled: true },
  {
    id: 4,
    name: 'dominux evdev pointer',
    use: 'slave',
    type: 'pointer',
    attachment: 2,
    enabled: true,
    buttons: 5,
    axes: 2,
  },
  { id: 5, name: 'dominux evdev keyboard', use: 'slave', type: 'keyboard', attachment: 3, enabled: true },
]
export const create_input = (screen) => {
  const passive = create_passive()
  const master = create_master_pair(
    { pointerId: 2, keyboardId: 3, name: 'Virtual core', enabled: true },
    screen,
    passive,
  )
  const input = {
    masters: new Map([[master.pointerId, master]]),
    core: { pointer: 2, keyboard: 3 },
    devices: default_devices(),
    passive,
    evdev: [],
    nextDeviceId: 6,
    cursorImages: new Map(),
    scrollValues: new Map(),
  }
  define_input_aliases(input)
  return input
}
export const master_pairs = (state) => {
  const masters = masters_of(state)
  return masters instanceof Map && masters.size > 0 ? [...masters.values()] : [null]
}
export const add_master = (state, fields = {}) => {
  const master = create_master_pair(fields, state.screen, state.input.passive)
  state.input.masters.set(master.pointerId, master)
  return master
}
const clear_grabs = (grabs) => {
  if (grabs == null) return
  Object.assign(grabs, {
    key: null,
    button: null,
    keyboard: null,
    pointer: null,
    frozen: false,
    frozenBy: null,
    pending: [],
    keyboardFrozen: false,
    keyboardFrozenBy: null,
    keyboardPending: [],
  })
}
const reset_keyboard = (keyboard) => {
  keyboard.repeatTimers?.clear()
  keyboard.keysDown?.clear()
  Object.assign(keyboard, {
    focus: FOCUS.None,
    revertTo: 0,
    xkb: null,
    latchedMods: 0,
    lockedMods: 0,
    group: 0,
    lockedGroup: 0,
    baseGroup: 0,
    latchedGroup: 0,
    leds: 0,
    keycode: 0,
  })
  for (const name of MODIFIER_FIELDS) keyboard[name] = false
}
const reset_pointer = (pointer) =>
  Object.assign(pointer, {
    buttons: 0,
    window: null,
    path: null,
    confineTo: 0,
    syncing: false,
  })
const reset_cursor = (cursor) => {
  for (const field of ['resourceId', 'image', 'pixels', 'mask', 'hotspot', 'visible', 'imageHandle', 'xi']) {
    cursor[field] = undefined
  }
  cursor.lastBox = null
}
export const remove_master = (state, masterOrId) => {
  const master = masterOrId !== null && typeof masterOrId === 'object' ? masterOrId : resolve_master(state, masterOrId)
  if (master == null) return null
  if (is_core_master(state, master)) return null
  state.input.masters?.delete(master.pointerId)
  clear_grabs(master.grabs)
  reset_keyboard(master.keyboard)
  reset_pointer(master.pointer)
  reset_cursor(master.cursor)
  master.barrierReleases?.clear()
  if (state.clientPointer instanceof Map) {
    for (const [client_id, device_id] of state.clientPointer) {
      if (device_id === master.pointerId || device_id === master.keyboardId) state.clientPointer.delete(client_id)
    }
  }
  return master
}
export const device_by_id = (state, id) => state.input.devices.find((device) => device.id === id) ?? null
const numeric_source = (value) => {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}
const is_floating_device = (state, id) => {
  if (id === null) return false
  const device = device_record(state, id)
  return device !== null && device.use === 'slave' && (device.attachment ?? 0) === 0
}
export const event_master = (state, source = null, master = null) => {
  bind_state_aliases(state)
  if (master != null) {
    const resolved = resolve_master(state, master)
    if (resolved !== null) return resolved
  }
  if (source == null) return core_master(state)
  const object = typeof source === 'object'
  const source_id = numeric_source(object ? (source.sourceid ?? source.id) : source)
  if (object && is_floating_device(state, source_id)) return null
  const explicit = numeric_source(object ? source.deviceid : source)
  if (explicit !== null && explicit !== 0) {
    const direct = resolve_master(state, explicit)
    if (direct !== null) return direct
    const attached = master_of_device(state, explicit)
    if (attached !== null) return attached
    if (is_floating_device(state, explicit)) return null
  }
  if (source_id !== null && source_id !== 0) {
    if (is_floating_device(state, source_id)) return null
    const attached = master_of_device(state, source_id)
    if (attached !== null) return attached
  }
  return core_master(state)
}
