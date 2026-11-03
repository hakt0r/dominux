// restore — rebuild a live state from a snapshot. The destination always starts
// from a fresh state; a failure before this returns leaves the old world intact.

import { create_atoms } from 'rt:x11/server/protocol/atoms.js'
import { add_damage } from 'rt:x11/server/damage.js'
import { create_state as default_create_state } from '../state.js'
import { clone_plain, restore_record } from './record.js'
import { upload_pixels } from './pixels.js'
import { build_plan, format_report, LOST } from './plan.js'
import { SNAPSHOT_FORMAT, SNAPSHOT_VERSION } from './snapshot.js'

const EMPTY_BYTES = new Uint8Array(0)

const bytes_of = (value) => (value instanceof Uint8Array ? new Uint8Array(value) : EMPTY_BYTES)

const validate = (snapshot) => {
  if (snapshot === null || typeof snapshot !== 'object') return new Error('restore: snapshot is not an object')
  if (snapshot.format !== SNAPSHOT_FORMAT) return new Error('restore: not a dominux seat snapshot')
  if (snapshot.version !== SNAPSHOT_VERSION) {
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

const restore_grabs = (captured, clients) => ({
  keys: grab_list(captured, clients, 'keys'),
  buttons: grab_list(captured, clients, 'buttons'),
  key: restore_grab(captured?.key, clients),
  button: restore_grab(captured?.button, clients),
  keyboard: restore_grab(captured?.keyboard, clients),
  pointer: restore_grab(captured?.pointer, clients),
  frozen: captured?.frozen === true,
  frozenBy: clients.get(captured?.frozenBy) ?? null,
  pending: [],
  lastKeyboardTime: captured?.lastKeyboardTime ?? 0,
  lastPointerTime: captured?.lastPointerTime ?? 0,
})

const restore_input = (state, captured, clients) => {
  state.input = {
    ...state.input,
    pointer: clone_plain(captured?.pointer ?? {}),
    keyboard: clone_plain(captured?.keyboard ?? {}),
    keysDown: new Set(captured?.keysDown ?? []),
    devices: clone_plain(captured?.devices ?? []),
    grabs: restore_grabs(captured?.grabs, clients),
    evdev: [],
    repeatTimers: new Map(),
  }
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
