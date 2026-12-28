// snapshot — serializable capture of the generic server state. Nothing here
// mutates the live state; sockets, renderer images and fds stay behind.

import { PIXMAP_FORMATS } from 'rt:x11/server/state.js'
import { clone_plain, snapshot_record } from './record.js'
import { capture_pixels } from './pixels.js'

export const SNAPSHOT_VERSION = 1
export const SNAPSHOT_FORMAT = 'dominux-seat'

const the_error = (error) => error
const EMPTY_BYTES = new Uint8Array(0)

const bytes_of = (value) => (value instanceof Uint8Array ? new Uint8Array(value) : EMPTY_BYTES)

const join = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const capture_client = (client) => ({
  id: client.id,
  base: client.base,
  mask: client.mask,
  shift: client.shift,
  next: client.next,
  sequence: client.sequence,
  little: client.little === true,
  setupDone: client.setupDone === true,
  maxRequestWords: client.maxRequestWords,
  bigRequests: client.bigRequests === true,
  closeDownMode: client.closeDownMode ?? 0,
  authName: client.authName ?? '',
  transport: client.transport ?? 'unix',
  address: client.address ?? '',
  peer: client.peer ?? '',
  input: bytes_of(client.input),
  pending: bytes_of(client.pending),
  output: join(client.out ?? []),
  outFds: (client.outFds ?? []).length,
  inFds: (client.fds ?? []).length,
  local: client.peer === 'server-selection',
})

const client_id = (client) => (client === null || client === undefined ? 0 : client.id)

const grab_of = (grab) => (grab === null || grab === undefined ? null : {
  ...clone_plain(grab),
  client: client_id(grab.client),
})

const capture_active_grabs = (grabs) => ({
  key: grab_of(grabs?.key),
  button: grab_of(grabs?.button),
  keyboard: grab_of(grabs?.keyboard),
  pointer: grab_of(grabs?.pointer),
  frozen: grabs?.frozen === true,
  frozenBy: client_id(grabs?.frozenBy),
  lastKeyboardTime: grabs?.lastKeyboardTime ?? 0,
  lastPointerTime: grabs?.lastPointerTime ?? 0,
  pendingCount: (grabs?.pending ?? []).length,
  keyboardFrozen: grabs?.keyboardFrozen === true,
  keyboardFrozenBy: client_id(grabs?.keyboardFrozenBy),
  keyboardPendingCount: (grabs?.keyboardPending ?? []).length,
})

const capture_grabs = (grabs, passive) => ({
  keys: (passive?.keys ?? grabs?.keys ?? []).map(grab_of),
  buttons: (passive?.buttons ?? grabs?.buttons ?? []).map(grab_of),
  ...capture_active_grabs(grabs),
})

const capture_keyboard = (keyboard) => {
  const out = {}
  for (const [key, value] of Object.entries(keyboard ?? {})) {
    if (key === 'keysDown') out.keysDown = [...(value ?? [])]
    else if (key === 'repeatTimers' || key === 'xkb') continue
    else out[key] = clone_plain(value)
  }
  if (out.keysDown === undefined) out.keysDown = []
  return out
}

const capture_cursor = (cursor) => ({
  resourceId: cursor?.resourceId,
  image: clone_plain(cursor?.image),
  pixels: clone_plain(cursor?.pixels),
  mask: clone_plain(cursor?.mask),
  hotspot: clone_plain(cursor?.hotspot),
  visible: cursor?.visible,
  serial: cursor?.serial,
  hidden: cursor?.hidden,
  lastBox: clone_plain(cursor?.lastBox ?? null),
  xi: clone_plain(cursor?.xi ?? null),
})

const capture_barrier_releases = (barriers) =>
  barriers instanceof Map ? [...barriers].map(([key, value]) => [key, clone_plain(value)]) : []

const capture_master = (master) => ({
  pointerId: master.pointerId,
  keyboardId: master.keyboardId,
  name: master.name ?? '',
  enabled: master.enabled !== false,
  pointer: clone_plain(master.pointer ?? {}),
  keyboard: capture_keyboard(master.keyboard),
  grabs: capture_active_grabs(master.grabs),
  cursor: capture_cursor(master.cursor),
  barrierReleases: capture_barrier_releases(master.barrierReleases),
  mru: master.mru ?? 0,
})

const capture_cursor_images = (input) =>
  input?.cursorImages instanceof Map
    ? [...input.cursorImages].map(([key, value]) => [key, clone_plain(value)])
    : []

const capture_input = (input) => {
  const passive = input?.passive ?? { keys: input?.grabs?.keys ?? [], buttons: input?.grabs?.buttons ?? [] }
  const masters = input?.masters instanceof Map ? [...input.masters.values()] : null
  const core = masters === null ? null : input.masters.get(input.core?.pointer ?? 2) ?? masters[0] ?? null
  const legacy = {
    pointer: clone_plain(input?.pointer ?? {}),
    keyboard: capture_keyboard(input?.keyboard),
    keysDown: [...(input?.keysDown ?? [])],
    devices: clone_plain(input?.devices ?? []),
    grabs: capture_grabs(core?.grabs ?? input?.grabs, passive),
  }
  if (masters === null) return legacy
  return {
    version: 2,
    core: clone_plain(input.core),
    masters: masters.map(capture_master),
    passive: { keys: (passive.keys ?? []).map(grab_of), buttons: (passive.buttons ?? []).map(grab_of) },
    devices: clone_plain(input.devices ?? []),
    nextDeviceId: input.nextDeviceId ?? 6,
    cursorImages: capture_cursor_images(input),
    ...legacy,
  }
}

const capture_atoms = (atoms) => {
  const count = atoms?.count ?? 0
  return { count, names: Array.from({ length: count }, (_, index) => atoms.name(index + 1)) }
}

const MAP_KEYS = ['randrCrtcs', 'clientPointer', 'keymap', 'cursorNames', 'xfixesSelections', 'pointerBarriers']
const SET_KEYS = ['installedColormaps']
const PLAIN_KEYS = [
  'randrPrimary', 'randrSelection', 'xiCursor', 'xiPassiveGrab', 'keymapPer',
  'pointerMap', 'modifierMap', 'screenSaver', 'screenSaverForced', 'closeDownMode',
  'fontPath', 'clientDisconnectMode', 'lastBell', 'xfixesCursorSelections',
]

const capture_extension_state = (state) => {
  const out = {}
  for (const key of MAP_KEYS) {
    if (!(state[key] instanceof Map)) continue
    out[key] = { kind: 'map', entries: [...state[key]].map(([entry, value]) => [entry, clone_plain(value)]) }
  }
  for (const key of SET_KEYS) {
    if (!(state[key] instanceof Set)) continue
    out[key] = { kind: 'set', values: clone_plain([...state[key]]) }
  }
  for (const key of PLAIN_KEYS) {
    if (state[key] !== undefined) out[key] = { kind: 'value', value: clone_plain(state[key]) }
  }
  return out
}

const read_pixels = async (state, options) => {
  if (options.pixels instanceof Map) return options.pixels
  if (options.capture === false) return new Map()
  const pixels = await capture_pixels(state).catch(the_error)
  return pixels instanceof Map ? pixels : new Map()
}

export const snapshot_state = async (state, options = {}) => {
  const captured = await read_pixels(state, options)
  return {
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    takenAt: Date.now(),
    time: state.time,
    focus: state.focus,
    screen: clone_plain(state.screen),
    pixmapFormats: clone_plain(PIXMAP_FORMATS),
    nextClientId: state.nextClientId,
    nextClientBase: state.nextClientBase,
    freeClientIds: [...(state.freeClientIds ?? [])],
    atoms: capture_atoms(state.atoms),
    clients: state.clients.map(capture_client),
    resources: [...state.resources.values()].map((record) => snapshot_record(record, captured)),
    selections: [...state.selections].map(([selection, owner]) => [selection, clone_plain(owner)]),
    input: capture_input(state.input),
    extensionState: capture_extension_state(state),
    wayland: state.waylandSurfaces instanceof Map,
  }
}
