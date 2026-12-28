// restore — rebuild a live state from a snapshot. The destination always starts
// from a fresh state; a failure before this returns leaves the old world intact.

import { create_atoms } from 'rt:x11/server/protocol/atoms.js'
import { add_damage } from 'rt:x11/server/damage.js'
import { create_grabs, create_passive } from 'rt:x11/server/grabs.js'
import { create_state as default_create_state } from '../state.js'
import {
  bind_state_aliases,
  create_cursor_record,
  create_keyboard,
  create_master_pair,
  create_pointer,
} from '../input/state.js'
import { clone_plain, restore_record } from './record.js'
import { upload_pixels } from './pixels.js'
import { build_plan, format_report, LOST } from './plan.js'
import { SNAPSHOT_FORMAT, SNAPSHOT_VERSION } from './snapshot.js'

const EMPTY_BYTES = new Uint8Array(0)

const bytes_of = (value) => (value instanceof Uint8Array ? new Uint8Array(value) : EMPTY_BYTES)

const validate = (snapshot) => {
  if (snapshot === null || typeof snapshot !== 'object') return new Error('restore: snapshot is not an object')
  if (snapshot.format !== SNAPSHOT_FORMAT) return new Error('restore: not a dominux seat snapshot')
  if (snapshot.version !== SNAPSHOT_VERSION && snapshot.version !== 2) {
    return new Error(`restore: unsupported snapshot version ${snapshot.version}`)
  }
  if (!Array.isArray(snapshot.clients) || !Array.isArray(snapshot.resources)) {
    return new Error('restore: clients and resources must be arrays')
  }
  if (snapshot.screen === null || typeof snapshot.screen !== 'object') return new Error('restore: screen is missing')
  return null
}

const clear_state = (state) => {
  state.resources.clear()
  state.clients = []
  state.damage.clear()
  state.selections.clear()
  state.pendingDamage = []
  state.presents = []
  state.lastError = null
}

const restore_atoms = (captured) => {
  const atoms = create_atoms()
  for (const name of captured?.names ?? []) {
    if (typeof name === 'string') atoms.intern(name)
  }
  return atoms
}

const restore_client = (data) => ({
  id: data.id,
  fd: -1,
  peer: data.peer ?? '',
  transport: data.transport ?? 'unix',
  address: data.address ?? '',
  base: data.base,
  mask: data.mask,
  shift: data.shift,
  next: data.next,
  sequence: data.sequence,
  little: data.little === true,
  setupDone: data.setupDone === true,
  maxRequestWords: data.maxRequestWords,
  bigRequests: data.bigRequests === true,
  input: bytes_of(data.input),
  out: data.output?.length > 0 ? [bytes_of(data.output)] : [],
  outFds: [],
  fds: [],
  pending: bytes_of(data.pending),
  closed: false,
  closeDownMode: data.closeDownMode ?? 0,
  authName: data.authName ?? '',
})

const restore_clients = (state, clients) => {
  const byId = new Map()
  for (const data of clients ?? []) {
    const client = restore_client(data)
    state.clients.push(client)
    byId.set(client.id, client)
  }
  return byId
}

const restore_resources = (state, snapshot, plan) => {
  const status = new Map(plan.entries.map((entry) => [entry.id, entry.status]))
  for (const resource of snapshot.resources) {
    if (status.get(resource.id) === LOST) continue
    const record = restore_record(resource)
    state.resources.set(record.id, record)
    if (record.type !== 'damage') continue
    record.add = (box) => add_damage(record, box)
    state.damage.set(record.id, record)
  }
}

const restore_grab = (data, clients) => {
  if (data === null || data === undefined) return null
  const client = clients.get(data.client)
  return client === undefined ? null : { ...clone_plain(data), client }
}

const grab_list = (grabs, clients, key) =>
  (grabs?.[key] ?? []).map((grab) => restore_grab(grab, clients)).filter((grab) => grab !== null)

const restore_passive = (captured, clients) => {
  const passive = create_passive()
  const source = captured?.passive ?? captured?.grabs ?? captured ?? {}
  passive.keys = grab_list(source, clients, 'keys')
  passive.buttons = grab_list(source, clients, 'buttons')
  return passive
}

const restore_active_grabs = (captured, clients, passive) => {
  const active = create_grabs(passive)
  if (captured === null || captured === undefined) return active
  active.key = restore_grab(captured.key, clients)
  active.button = restore_grab(captured.button, clients)
  active.keyboard = restore_grab(captured.keyboard, clients)
  active.pointer = restore_grab(captured.pointer, clients)
  active.frozen = captured.frozen === true
  active.frozenBy = clients.get(captured.frozenBy) ?? null
  active.pending = []
  active.keyboardFrozen = captured.keyboardFrozen === true
  active.keyboardFrozenBy = clients.get(captured.keyboardFrozenBy) ?? null
  active.keyboardPending = []
  active.lastKeyboardTime = captured.lastKeyboardTime ?? 0
  active.lastPointerTime = captured.lastPointerTime ?? 0
  return active
}

const restore_keyboard = (captured, fallback_keys_down = null) => {
  const keyboard = create_keyboard()
  if (captured === null || captured === undefined || typeof captured !== 'object') {
    if (fallback_keys_down !== null) keyboard.keysDown = new Set(clone_plain(fallback_keys_down))
    return keyboard
  }
  const { keysDown, repeatTimers, modifiers, xkb, ...rest } = captured
  if (modifiers !== undefined && modifiers !== null && typeof modifiers === 'object') {
    Object.assign(keyboard.modifiers, clone_plain(modifiers))
  }
  for (const [key, value] of Object.entries(rest)) {
    if (key === 'keysDown' || key === 'repeatTimers' || key === 'modifiers' || key === 'xkb') continue
    keyboard[key] = clone_plain(value)
  }
  keyboard.keysDown = new Set(clone_plain(keysDown ?? fallback_keys_down ?? []))
  keyboard.repeatTimers = new Map()
  keyboard.xkb = xkb ?? null
  return keyboard
}

const restore_pointer = (captured, screen) => {
  const base = create_pointer(screen)
  if (captured === null || captured === undefined || typeof captured !== 'object') return base
  return { ...base, ...clone_plain(captured) }
}

const restore_cursor = (captured) => {
  const cursor = create_cursor_record()
  if (captured === null || captured === undefined || typeof captured !== 'object') return cursor
  for (const field of ['resourceId', 'image', 'pixels', 'mask', 'hotspot', 'visible', 'serial', 'hidden', 'lastBox', 'xi']) {
    if (captured[field] !== undefined) cursor[field] = clone_plain(captured[field])
  }
  return cursor
}

const restore_barrier_releases = (captured) => {
  const map = new Map()
  if (captured instanceof Map) {
    for (const [key, value] of captured) map.set(key, clone_plain(value))
    return map
  }
  if (Array.isArray(captured)) {
    for (const entry of captured) {
      if (Array.isArray(entry) && entry.length === 2) map.set(entry[0], clone_plain(entry[1]))
    }
    return map
  }
  if (captured !== null && captured !== undefined && typeof captured === 'object') {
    for (const [key, value] of Object.entries(captured)) map.set(key, clone_plain(value))
  }
  return map
}

const restore_cursor_images = (captured) => {
  const raw = captured?.cursorImages
  if (raw instanceof Map) return new Map([...raw].map(([key, value]) => [key, clone_plain(value)]))
  if (Array.isArray(raw)) {
    return new Map(raw
      .filter((entry) => Array.isArray(entry) && entry.length === 2)
      .map(([key, value]) => [key, clone_plain(value)]))
  }
  if (raw !== null && raw !== undefined && typeof raw === 'object') {
    return new Map(Object.entries(raw).map(([key, value]) => [key, clone_plain(value)]))
  }
  return new Map()
}

const masters_from_snapshot = (captured) => {
  const raw = captured?.masters
  if (raw === undefined || raw === null) return null
  if (raw instanceof Map) return new Map([...raw].map(([id, master]) => [Number(id), master]))
  if (Array.isArray(raw)) {
    if (raw.every((entry) => Array.isArray(entry) && entry.length === 2)) {
      return new Map(raw.map(([id, master]) => [Number(id), master]))
    }
    return new Map(raw.map((master) => [Number(master?.pointerId), master]))
  }
  if (typeof raw === 'object') {
    if (Array.isArray(raw.entries)) return masters_from_snapshot({ masters: raw.entries })
    return new Map(Object.entries(raw).map(([id, master]) => [Number(id), master]))
  }
  return null
}

const build_master = (fields, data, context) => {
  const { clients, screen, passive, fallback_keys_down } = context
  const master = create_master_pair({
    pointerId: fields.pointerId,
    keyboardId: fields.keyboardId,
    name: fields.name ?? data?.name,
    enabled: fields.enabled ?? data?.enabled,
  }, screen, passive)
  if (data !== null && data !== undefined && typeof data === 'object') {
    master.pointer = restore_pointer(data.pointer, screen)
    master.keyboard = restore_keyboard(data.keyboard, fallback_keys_down)
    master.grabs = restore_active_grabs(data.grabs, clients, passive)
    master.cursor = restore_cursor(data.cursor)
    master.barrierReleases = restore_barrier_releases(data.barrierReleases)
    master.mru = data.mru ?? 0
    if (data.name !== undefined) master.name = data.name
    if (data.enabled !== undefined) master.enabled = data.enabled !== false
  } else if (fallback_keys_down !== null) {
    master.keyboard = restore_keyboard(null, fallback_keys_down)
  }
  return master
}

const restore_input = (state, captured, clients) => {
  const input = state.input
  const passive = restore_passive(captured, clients)
  const master_data = masters_from_snapshot(captured)
  const masters = new Map()
  const keys_down = Array.isArray(captured?.keysDown) ? captured.keysDown : null
  if (master_data !== null) {
    for (const [id, data] of master_data) {
      const pointerId = Number(data?.pointerId ?? id ?? 2)
      const keyboardId = Number(data?.keyboardId ?? pointerId + 1)
      const master = build_master(
        { pointerId, keyboardId, name: data?.name, enabled: data?.enabled },
        data,
        { clients, screen: state.screen, passive, fallback_keys_down: pointerId === 2 ? keys_down : null },
      )
      masters.set(pointerId, master)
    }
  }
  if (!masters.has(2)) {
    const legacy = master_data === null ? captured : null
    const data = legacy === null ? null : {
      pointer: legacy.pointer,
      keyboard: legacy.keyboard,
      grabs: legacy.grabs,
      pointerId: 2,
      keyboardId: 3,
      name: 'Virtual core',
      enabled: true,
    }
    const core = build_master(
      { pointerId: 2, keyboardId: 3, name: 'Virtual core', enabled: true },
      data,
      { clients, screen: state.screen, passive, fallback_keys_down: keys_down },
    )
    masters.set(2, core)
  }
  const devices = clone_plain(captured?.devices ?? input.devices ?? [])
  const next_device_id = captured?.nextDeviceId ?? Math.max(
    input.nextDeviceId ?? 6,
    ...devices.map((device) => Number(device?.id ?? 0) + 1),
  )
  input.masters = masters
  input.core = { pointer: 2, keyboard: 3 }
  input.passive = passive
  input.devices = devices
  input.nextDeviceId = next_device_id
  input.evdev = []
  input.scrollValues = new Map()
  input.cursorImages = restore_cursor_images(captured)
  bind_state_aliases(state)
  return state
}

const restore_extension_state = (state, captured) => {
  for (const [key, entry] of Object.entries(captured ?? {})) {
    if (entry?.kind === 'map') state[key] = new Map(entry.entries)
    else if (entry?.kind === 'set') state[key] = new Set(entry.values)
    else if (entry?.kind === 'value') state[key] = clone_plain(entry.value)
  }
}

const apply_pixels = (state, snapshot, upload) => {
  let restored = 0
  for (const resource of snapshot.resources) {
    if (resource.type !== 'pixmap') continue
    if (!(resource.payload?.pixels instanceof Uint8Array)) continue
    const record = state.resources.get(resource.id)
    if (record === undefined) continue
    if (upload(state, record, resource.payload.pixels)) restored += 1
  }
  return restored
}

const failure = (error) => ({ ok: false, state: null, error })

const rebuild = (snapshot, options) => {
  const create = options.create_state ?? default_create_state
  const state = create({
    width: snapshot.screen.width,
    height: snapshot.screen.height,
    mmWidth: snapshot.screen.mmWidth,
    mmHeight: snapshot.screen.mmHeight,
    hooks: options.hooks,
  })
  if (state === null || state === undefined) return failure(new Error('restore: state factory returned nothing'))
  const plan = build_plan(snapshot)
  clear_state(state)
  state.screen = clone_plain(snapshot.screen)
  state.atoms = restore_atoms(snapshot.atoms)
  state.nextClientId = snapshot.nextClientId
  state.nextClientBase = snapshot.nextClientBase
  state.freeClientIds = [...(snapshot.freeClientIds ?? [])]
  state.time = snapshot.time ?? Date.now()
  state.focus = snapshot.focus ?? state.screen.root
  const clients = restore_clients(state, snapshot.clients)
  restore_resources(state, snapshot, plan)
  state.selections = new Map((snapshot.selections ?? []).map(([selection, owner]) => [selection, clone_plain(owner)]))
  restore_input(state, snapshot.input, clients)
  restore_extension_state(state, snapshot.extensionState)
  const pixels = apply_pixels(state, snapshot, options.upload_pixels ?? upload_pixels)
  return { ok: true, state, plan, report: format_report(plan), pixels, error: null }
}

export const restore_state = (snapshot, options = {}) => {
  const invalid = validate(snapshot)
  if (invalid !== null) return failure(invalid)
  try {
    return rebuild(snapshot, options)
  } catch (error) {
    return failure(error instanceof Error ? error : new Error(String(error)))
  }
}
