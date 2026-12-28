import { default_settings, empty_keys } from './store.js'
import {
  IO_CAPABILITY, add_uuid, set_bondable as mgmt_set_bondable, set_bredr,
  set_connectable as mgmt_set_connectable, set_dev_class, set_discoverable as mgmt_set_discoverable,
  set_io_capability, set_le, set_local_name as mgmt_set_local_name, set_powered as mgmt_set_powered,
  set_secure_conn, set_ssp,
} from './mgmt/ops.js'
import { SETTINGS } from './mgmt/events.js'
import { DEFAULT_MODALIAS, DEFAULT_UUIDS, key_frames, uuid_to_le } from './keys.js'
import { bluez_error } from './dbus/names.js'

const the_error = (error) => error
const noop = () => {}
const ROLES = Object.freeze(['central', 'peripheral'])

const same_value = (left, right) => {
  if (left === right) return true
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => value === right[index])
  }
  return false
}

const changed_names = (before, after) =>
  Object.keys(after).filter((name) => !same_value(before[name], after[name]))

export const create_adapter = ({
  index,
  info,
  settings = default_settings(),
  client = null,
  store = null,
  now = Date.now,
  rfkill = null,
  notify = noop,
  supported_uuids = DEFAULT_UUIDS,
  modalias = DEFAULT_MODALIAS,
} = {}) => {
  const initial_bits = info.current_settings ?? 0
  const has_bit = (bit) => (initial_bits & bit) !== 0
  const record = { ...default_settings(), ...settings }
  const state = {
    address: info.address,
    address_type: 'public',
    name: info.name || 'dominux',
    alias_override: typeof record.alias === 'string' ? record.alias : '',
    class: info.device_class ?? 0,
    powered: has_bit(SETTINGS.POWERED),
    connectable: has_bit(SETTINGS.CONNECTABLE),
    discoverable: has_bit(SETTINGS.DISCOVERABLE),
    pairable: has_bit(SETTINGS.BONDABLE),
    discovering: false,
    ssp: has_bit(SETTINGS.SSP),
    secure_conn: has_bit(SETTINGS.SECURE_CONN),
    le: has_bit(SETTINGS.LE),
    bredr: has_bit(SETTINGS.BREDR),
    discoverable_timeout: Number.isInteger(record.discoverable_timeout) ? record.discoverable_timeout : 180,
    pairable_timeout: Number.isInteger(record.pairable_timeout) ? record.pairable_timeout : 0,
    discoverable_until: 0,
    manufacturer: info.manufacturer ?? 0,
    version: info.version ?? 0,
    modalias,
    roles: ROLES,
    uuids: supported_uuids,
  }
  const pending = new Set()

  const request = (frame) =>
    client !== null && typeof client.request === 'function'
      ? client.request(frame)
      : Promise.resolve(new Error('bt: no mgmt client'))

  const track = (promise) => {
    const settled = Promise.resolve(promise).then(noop, noop)
    pending.add(settled)
    settled.then(() => pending.delete(settled))
    return promise
  }

  const blocked = () => rfkill?.blocked?.() === true
  const power_of = () => {
    if (blocked()) return state.powered ? 'on-blocked' : 'off-blocked'
    return state.powered ? 'on' : 'off'
  }
  let last_power_state = power_of()

  const snapshot = () => ({
    Address: state.address,
    AddressType: state.address_type,
    Name: state.name,
    Alias: state.alias_override || state.name,
    Class: state.class,
    Connectable: state.connectable,
    Powered: state.powered,
    PowerState: power_of(),
    Discoverable: state.discoverable,
    DiscoverableTimeout: state.discoverable_timeout,
    Pairable: state.pairable,
    PairableTimeout: state.pairable_timeout,
    Discovering: state.discovering,
    UUIDs: state.uuids,
    Modalias: state.modalias,
    Roles: state.roles,
    Manufacturer: state.manufacturer,
    Version: state.version,
  })

  const emit_changes = (before) => {
    const after = snapshot()
    last_power_state = after.PowerState
    const names = changed_names(before, after)
    if (names.length > 0) notify(names)
    return names
  }

  const settings_view = () => ({
    ...record,
    powered: state.powered,
    connectable: state.connectable,
    discoverable: state.discoverable,
    bondable: state.pairable,
    pairable: state.pairable,
    ssp: state.ssp,
    secure_conn: state.secure_conn,
    le: state.le,
    bredr: state.bredr,
    alias: state.alias_override,
    discoverable_timeout: state.discoverable_timeout,
    pairable_timeout: state.pairable_timeout,
  })

  const persist = () => {
    if (store === null || typeof store.save_settings !== 'function') return Promise.resolve(true)
    return Promise.resolve().then(() => store.save_settings(settings_view())).catch(the_error)
  }

  const save = () => {
    track(persist())
  }

  const run_frame = async (frame) => {
    const reply = await request(frame)
    return reply instanceof Error ? reply : null
  }

  const frames_for_startup = (keys) => {
    const dev_class = Number.isInteger(record.device_class) ? record.device_class : 0
    const frames = [
      mgmt_set_bondable(index, record.bondable !== false),
      set_ssp(index, record.ssp !== false),
      set_secure_conn(index, record.secure_conn !== false),
      set_le(index, record.le !== false),
      set_bredr(index, record.bredr !== false),
      mgmt_set_connectable(index, record.connectable !== false),
      set_io_capability(index, IO_CAPABILITY.KEYBOARD_DISPLAY),
      mgmt_set_local_name(index, record.local_name || state.name, ''),
      set_dev_class(index, (dev_class >> 8) & 0xff, dev_class & 0xff),
      ...supported_uuids.map((uuid) => uuid_to_le(uuid)).filter(Boolean).map((uuid) => add_uuid(index, uuid)),
      ...key_frames(index, keys),
    ]
    if (record.powered === true && !blocked()) frames.push(mgmt_set_powered(index, true))
    if (record.discoverable === true && record.powered === true && !blocked()) {
      frames.push(mgmt_set_discoverable(index, true, state.discoverable_timeout))
    }
    return frames
  }

  const startup = async (keys = empty_keys()) => {
    let first_error = null
    if (record.powered === true && blocked()) {
      first_error = bluez_error('NotReady', 'Bluetooth is blocked by rfkill')
    }
    for (const frame of frames_for_startup(keys)) {
      const failure = await run_frame(frame)
      if (failure instanceof Error && first_error === null) first_error = failure
    }
    return first_error
  }

  const set_powered = async (value) => {
    if (value === true && blocked()) return bluez_error('NotReady', 'Bluetooth is blocked by rfkill')
    const before = snapshot()
    const failure = await run_frame(mgmt_set_powered(index, value))
    if (failure instanceof Error) return failure
    state.powered = Boolean(value)
    if (!value) {
      state.discoverable = false
      state.discoverable_until = 0
    }
    record.powered = state.powered
    emit_changes(before)
    save()
    return null
  }

  const set_connectable = async (value) => {
    const before = snapshot()
    const failure = await run_frame(mgmt_set_connectable(index, value))
    if (failure instanceof Error) return failure
    state.connectable = Boolean(value)
    if (!value && state.discoverable) {
      const turned_off = await run_frame(mgmt_set_discoverable(index, false, 0))
      if (turned_off instanceof Error) return turned_off
      state.discoverable = false
      state.discoverable_until = 0
    }
    record.connectable = state.connectable
    emit_changes(before)
    save()
    return null
  }

  const set_pairable = async (value) => {
    const before = snapshot()
    const failure = await run_frame(mgmt_set_bondable(index, value))
    if (failure instanceof Error) return failure
    state.pairable = Boolean(value)
    record.pairable = state.pairable
    record.bondable = state.pairable
    emit_changes(before)
    save()
    return null
  }

  const set_discoverable = async (value) => {
    if (value === true && !state.powered) return bluez_error('NotReady', 'Adapter is not powered')
    const before = snapshot()
    const timeout = value ? state.discoverable_timeout : 0
    const failure = await run_frame(mgmt_set_discoverable(index, value, timeout))
    if (failure instanceof Error) return failure
    state.discoverable = Boolean(value)
    state.discoverable_until = value && timeout > 0 ? now() + timeout * 1000 : 0
    record.discoverable = state.discoverable
    emit_changes(before)
    save()
    return null
  }

  const set_discoverable_timeout = (value) => {
    if (!Number.isInteger(value) || value < 0) return bluez_error('InvalidArguments', 'discoverable timeout is invalid')
    const before = snapshot()
    state.discoverable_timeout = value
    record.discoverable_timeout = value
    emit_changes(before)
    save()
    return null
  }

  const set_pairable_timeout = (value) => {
    if (!Number.isInteger(value) || value < 0) return bluez_error('InvalidArguments', 'pairable timeout is invalid')
    const before = snapshot()
    state.pairable_timeout = value
    record.pairable_timeout = value
    emit_changes(before)
    save()
    return null
  }

  const set_alias = async (value) => {
    if (typeof value !== 'string') return bluez_error('InvalidArguments', 'alias must be a string')
    const before = snapshot()
    const next_alias = value === '' ? '' : value
    const local_name = next_alias === '' ? state.name : next_alias
    const failure = await run_frame(mgmt_set_local_name(index, local_name, ''))
    if (failure instanceof Error) return failure
    state.alias_override = next_alias
    record.alias = next_alias
    record.local_name = local_name
    emit_changes(before)
    save()
    return null
  }

  const apply_settings = (bits) => {
    const before = snapshot()
    const bit = (flag) => (bits & flag) !== 0
    state.powered = bit(SETTINGS.POWERED)
    state.connectable = bit(SETTINGS.CONNECTABLE)
    state.discoverable = bit(SETTINGS.DISCOVERABLE)
    state.pairable = bit(SETTINGS.BONDABLE)
    state.ssp = bit(SETTINGS.SSP)
    state.secure_conn = bit(SETTINGS.SECURE_CONN)
    state.le = bit(SETTINGS.LE)
    state.bredr = bit(SETTINGS.BREDR)
    if (!state.powered || !state.discoverable) state.discoverable_until = 0
    else if (state.discoverable && state.discoverable_timeout > 0 && state.discoverable_until === 0) {
      state.discoverable_until = now() + state.discoverable_timeout * 1000
    }
    record.powered = state.powered
    record.connectable = state.connectable
    record.discoverable = state.discoverable
    record.bondable = state.pairable
    record.pairable = state.pairable
    record.ssp = state.ssp
    record.secure_conn = state.secure_conn
    record.le = state.le
    record.bredr = state.bredr
    const names = emit_changes(before)
    if (names.length > 0) save()
    return names
  }

  const set_discovering = (value) => {
    const before = snapshot()
    state.discovering = Boolean(value)
    return emit_changes(before)
  }

  const sync_power_state = () => {
    const next = power_of()
    if (next === last_power_state) return []
    last_power_state = next
    notify(['PowerState'])
    return ['PowerState']
  }

  const tick = async (at = now()) => {
    if (state.discoverable && state.discoverable_until > 0 && at >= state.discoverable_until) {
      return set_discoverable(false)
    }
    return null
  }

  const settle = async () => {
    await Promise.all([...pending])
  }

  return {
    index,
    path: `/org/bluez/hci${index}`,
    snapshot,
    get address() {
      return state.address
    },
    get name() {
      return state.name
    },
    get alias() {
      return state.alias_override || state.name
    },
    get powered() {
      return state.powered
    },
    get pairable() {
      return state.pairable
    },
    get discovering() {
      return state.discovering
    },
    power_state: () => snapshot().PowerState,
    set_powered,
    set_pairable,
    set_pairable_timeout,
    set_discoverable,
    set_discoverable_timeout,
    set_connectable,
    set_alias,
    apply_settings,
    set_discovering,
    sync_power_state,
    startup,
    tick,
    settle,
    settings: settings_view,
  }
}

