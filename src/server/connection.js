// connection — per-client framing, setup and the output queue.

import { bad_length, bad_request } from '../protocol/errors.js'
import { parse_setup, setup_failure, setup_success } from '../protocol/setup.js'
import { reader } from '../protocol/reader.js'
import { cookie_matches, find_cookie } from '../protocol/xauth.js'
import { PIXMAP_FORMATS, screen_setup } from './state.js'
import { dispatch } from './dispatch.js'
import { free_client_resources } from './resources.js'
import { peer_allowed } from './access.js'

export const ID_MASK = 0x1fffff
const MAX_REQUEST_WORDS = 65535
const BIG_REQUEST_WORDS = 4 * 1024 * 1024
const MAX_INPUT = 8 * 1024 * 1024

const concat = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const CLIENT_ID_MAX = 0x80000000 / 0x200000

export const take_client_id = (state) => {
  const id = state.nextClientId === 0 ? 1 : state.nextClientId
  if (id < CLIENT_ID_MAX) {
    state.nextClientId = id + 1
    return id
  }
  const free = state.freeClientIds ?? (state.freeClientIds = [])
  return free.length > 0 ? free.pop() : 0
}

export const release_client_id = (state, id) => {
  if (id <= 0) return null
  const free = state.freeClientIds ?? (state.freeClientIds = [])
  free.push(id)
  return null
}

export const create_client = (state, fd, peer = '', transport = 'unix') => {
  const id = take_client_id(state)
  if (id === 0) return null
  const client = {
    id,
    fd,
    peer,
    transport,
    address: peer,
    base: state.nextClientBase * id,
    mask: ID_MASK,
    shift: 0,
    next: 0,
    sequence: 0,
    little: true,
    setupDone: false,
    maxRequestWords: MAX_REQUEST_WORDS,
    bigRequests: false,
    input: new Uint8Array(0),
    out: [],
    outFds: [],
    fds: [],
    pending: new Uint8Array(0),
    closed: false,
    closeDownMode: 0,
    authName: '',
  }
  state.clients.push(client)
  return client
}

export const accepts_setup = (state, client, setup) => {
  if (!peer_allowed(state.access, client.transport, client.address)) return false
  if (state.config.noauth === true) return true
  const entries = state.xauthEntries ?? null
  if (entries === null) return state.config.requireAuth !== true
  const expected = find_cookie(entries, state.config.display ?? 0)
  if (expected === null) return state.config.requireAuth !== true
  return setup.authName === 'MIT-MAGIC-COOKIE-1' && cookie_matches(expected, setup.authData)
}

const setup_screen = (state) => {
  const screen = screen_setup(state)
  const view = state.view
  if (view?.active !== true) return screen
  const mm = view.toLogical(screen.mmWidth, screen.mmHeight)
  return { ...screen, width: view.width, height: view.height, mmWidth: mm.x, mmHeight: mm.y }
}

const consume_setup = (state, client) => {
  const setup = parse_setup(client.input)
  if (setup === null) return false
  client.input = client.input.subarray(setup.consumed)
  if (!accepts_setup(state, client, setup)) {
    client.out.push(setup_failure('Authorization required'))
    client.closed = true
    return true
  }
  client.little = setup.little
  client.authName = setup.authName
  client.setupDone = true
  client.out.push(setup_success({
    little: setup.little,
    idBase: client.base,
    idMask: client.mask,
    maxRequestLength: MAX_REQUEST_WORDS,
    pixmapFormats: PIXMAP_FORMATS,
    screens: [setup_screen(state)],
  }))
  return true
}

const frame_of = (client) => {
  if (client.input.length < 4) return null
  const view = new DataView(client.input.buffer, client.input.byteOffset, client.input.byteLength)
  const words = view.getUint16(2, client.little)
  if (words !== 0) {
    const bytes = words * 4
    if (client.input.length < bytes) return null
    return { bytes }
  }
  if (client.input.length < 8) return null
  const total = view.getUint32(4, client.little) * 4
  if (total < 8) return { bytes: 0, bad: true }
  if (client.input.length < total) return null
  return { bytes: total, big: true }
}

const terminate = (state, client, reason) => {
  client.out.push(bad_length(client.sequence + 1, client.input[0] ?? 0, client.little))
  client.closed = true
  state.lastError = reason
}

const FD_REQUESTS = Object.freeze({
  DRI3: new Set([2, 4, 7]),
  'MIT-SHM': new Set([6]),
})

const takes_fd = (state, opcode, minor) => {
  if (opcode < 128) return false
  const entry = state.byMajor?.get(opcode)
  if (entry === undefined) return false
  return FD_REQUESTS[entry.name]?.has(minor) === true
}

const run_request = (state, client) => {
  const framed = frame_of(client)
  if (framed === null) return false
  if (framed.bad === true) {
    terminate(state, client, 'request length below header')
    return false
  }
  const limit = (client.bigRequests ? BIG_REQUEST_WORDS : client.maxRequestWords) * 4
  if (framed.bytes > limit) {
    terminate(state, client, 'request too long')
    return false
  }
  const packet = client.input.subarray(0, framed.bytes)
  client.input = client.input.subarray(framed.bytes)
  const opcode = packet[0]
  const data = packet[1]
  client.sequence += 1
  const fds = takes_fd(state, opcode, data) ? client.fds.splice(0) : []
  const header = framed.big === true ? 8 : 4
  const request = { opcode, data, seq: client.sequence, packet, fds, r: reader(packet.subarray(header), client.little) }
  let reply = null
  try {
    reply = dispatch(state, client, request)
  } catch (error) {
    state.lastError = error
    const minor = opcode >= 128 ? data : 0
    reply = bad_request(client.sequence, opcode, minor, client.little)
  }
  if (reply !== null && reply !== undefined) client.out.push(reply)
  return true
}

const run_requests = (state, client) => {
  while (!client.closed && run_request(state, client)) {
    if (client.input.length > MAX_INPUT) {
      terminate(state, client, 'input buffer overflow')
      break
    }
  }
}

export const receive = (state, client, bytes, fds = []) => {
  if (bytes.length === 0 && fds.length === 0) return
  if (fds.length > 0) client.fds.push(...fds)
  const joined = new Uint8Array(client.input.length + bytes.length)
  joined.set(client.input, 0)
  joined.set(bytes, client.input.length)
  client.input = joined
  if (!client.setupDone && !consume_setup(state, client)) return
  run_requests(state, client)
}

export const take_output = (client) => {
  if (client.pending.length > 0) {
    client.out.unshift(client.pending)
    client.pending = new Uint8Array(0)
  }
  if (client.out.length === 0) return null
  const bytes = concat(client.out)
  const fds = client.outFds
  client.out = []
  client.outFds = []
  return { bytes, fds }
}

export const keep_remainder = (client, bytes, written) => {
  client.pending = written < bytes.length ? bytes.subarray(written) : new Uint8Array(0)
}

export const close_client = (state, client, destroy_window) => {
  if (client.closed === true) return
  client.closed = true
  release_client_id(state, client.id)
  free_client_resources(state, client, destroy_window)
  state.clients = state.clients.filter((other) => other !== client)
}
