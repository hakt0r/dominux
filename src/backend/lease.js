// lease — KMS lease ioctl encoding (CREATE_LEASE/GET_LEASE/REVOKE_LEASE),
// the leased-card open path, and the seatd.sock JSON+SCM_RIGHTS client.

import { load_shim, read_bytes, write_bytes } from './shim.js'
import { IOCTL, error_for } from './drm_common.js'
import { open_drm, find_primary_plane, find_cursor_plane } from './drm.js'
import { pick_crtc } from './layout.js'
import {
  LEASE_FD_TOKEN,
  SEATD_SOCKET,
  decode_lease_frame,
  encode_lease_frame,
  lease_fd,
  lease_request,
  release_request,
  revoke_request,
  status_request,
  validate_lease_objects,
} from '../seat/leases.js'

export const CREATE_LEASE = Object.freeze({
  size: 24,
  objectIds: 0,
  objectCount: 8,
  flags: 12,
  lesseeId: 16,
  fd: 20,
})
export const GET_LEASE = Object.freeze({ size: 16, countObjects: 0, pad:4, objectsPtr: 8 })
export const REVOKE_LEASE = Object.freeze({ size: 4, lesseeId: 0 })
export const LIST_LESSEES = Object.freeze({ size: 16, countLessees: 0, pad: 4, lesseesPtr: 8 })
export const LEASE_IOCTL = Object.freeze({
  CREATE: IOCTL.CREATE_LEASE,
  LIST: IOCTL.LIST_LESSEES,
  GET: IOCTL.GET_LEASE,
  REVOKE: IOCTL.REVOKE_LEASE,
})
export const LEASE_FLAG_CLOEXEC = 0x80000
export const MAX_LEASE_CARD_OBJECTS = 1024

const the_error = (error) => error
const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const CARD_PATH = /^\/dev\/dri\/card(\d+)$/

export const lease_card_index = (path) => {
  const match = CARD_PATH.exec(String(path ?? ''))
  return match === null ? 0 : Number(match[1])
}

export const lease_object_ids = (objects) => {
  const checked = validate_lease_objects(objects)
  if (!checked.ok) return checked
  return {
    ok: true,
    ids: [...checked.objects.crtcs, ...checked.objects.connectors, ...checked.objects.planes],
    objects: checked.objects,
  }
}

export const encode_create_lease = ({ objectCount = 0, flags = 0 } = {}) => {
  const bytes = new Uint8Array(CREATE_LEASE.size)
  const view = new DataView(bytes.buffer)
  view.setUint32(CREATE_LEASE.objectCount, objectCount >>> 0, true)
  view.setUint32(CREATE_LEASE.flags, flags >>> 0, true)
  view.setUint32(CREATE_LEASE.lesseeId, 0, true)
  view.setUint32(CREATE_LEASE.fd, 0, true)
  return bytes
}

export const decode_create_lease = (bytes) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return {
    objectIds: view.getBigUint64(CREATE_LEASE.objectIds, true),
    objectCount: view.getUint32(CREATE_LEASE.objectCount, true),
    flags: view.getUint32(CREATE_LEASE.flags, true),
    lesseeId: view.getUint32(CREATE_LEASE.lesseeId, true),
    fd: view.getInt32(CREATE_LEASE.fd, true),
  }
}

export const encode_get_lease = ({ count = 0, objectsPtr = 0n } = {}) => {
  const bytes = new Uint8Array(GET_LEASE.size)
  const view = new DataView(bytes.buffer)
  view.setUint32(GET_LEASE.countObjects, count >>> 0, true)
  view.setBigUint64(GET_LEASE.objectsPtr, BigInt(objectsPtr), true)
  return bytes
}

export const decode_get_lease = (bytes) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return {
    countObjects: view.getUint32(GET_LEASE.countObjects, true),
    objectsPtr: view.getBigUint64(GET_LEASE.objectsPtr, true),
  }
}

export const encode_revoke_lease = (lesseeId) => {
  const bytes = new Uint8Array(REVOKE_LEASE.size)
  new DataView(bytes.buffer).setUint32(REVOKE_LEASE.lesseeId, lesseeId >>> 0, true)
  return bytes
}

export const decode_revoke_lease = (bytes) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(REVOKE_LEASE.lesseeId, true)

export const encode_list_lessees = ({ count = 0, lesseesPtr = 0n } = {}) => {
  const bytes = new Uint8Array(LIST_LESSEES.size)
  const view = new DataView(bytes.buffer)
  view.setUint32(LIST_LESSEES.countLessees, count >>> 0, true)
  view.setBigUint64(LIST_LESSEES.lesseesPtr, BigInt(lesseesPtr), true)
  return bytes
}

export const decode_list_lessees = (bytes) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return {
    countLessees: view.getUint32(LIST_LESSEES.countLessees, true),
    lesseesPtr: view.getBigUint64(LIST_LESSEES.lesseesPtr, true),
  }
}

const u32_bytes = (ids) => {
  const bytes = new Uint8Array(ids.length * 4)
  const view = new DataView(bytes.buffer)
  ids.forEach((id, index) => view.setUint32(index * 4, id >>> 0, true))
  return bytes
}

const shim_read = (shim, ptr, len) =>
  (typeof shim.read_bytes === 'function' ? shim.read_bytes(ptr, len) : read_bytes(ptr, len))

const shim_write = (shim, ptr, bytes) =>
  (typeof shim.write_bytes === 'function' ? shim.write_bytes(ptr, bytes) : write_bytes(ptr, bytes))

const read_u32_array = async (shim, ptr, count) => {
  const bytes = await shim_read(shim, ptr, count * 4)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return Array.from({ length: count }, (_, index) => view.getUint32(index * 4, true))
}

const ioctl_failure = (shim, request) => error_for(shim, `DRM lease ioctl 0x${request.toString(16)}`)

export const create_lease = async (fd, objects, options = {}) => {
  const ids = lease_object_ids(objects)
  if (!ids.ok) return new Error(ids.errors[0])
  if (ids.ids.length > MAX_LEASE_CARD_OBJECTS) return new Error('lease object set is too large')
  const shim = options.shim ?? await load_shim()
  const flags = options.flags ?? LEASE_FLAG_CLOEXEC
  const idsPtr = await shim.alloc(Math.max(1, ids.ids.length) * 4)
  const ptr = await shim.alloc(CREATE_LEASE.size)
  try {
    await shim_write(shim, idsPtr, u32_bytes(ids.ids))
    await shim_write(shim, ptr, encode_create_lease({ objectCount: ids.ids.length, flags }))
    await shim.poke_ptr(ptr, CREATE_LEASE.objectIds, idsPtr)
    const rc = await shim.ioctl(fd, LEASE_IOCTL.CREATE, ptr)
    if (rc < 0) return await ioctl_failure(shim, LEASE_IOCTL.CREATE)
    const out = decode_create_lease(await shim_read(shim, ptr, CREATE_LEASE.size))
    if (!(out.fd >= 0)) return new Error('CREATE_LEASE returned no descriptor')
    return { ok: true, leaseId: out.lesseeId, fd: out.fd, flags: out.flags }
  } finally {
    await shim.free(ptr).catch(the_error)
    await shim.free(idsPtr).catch(the_error)
  }
}

export const get_lease = async (fd, options = {}) => {
  const shim = options.shim ?? await load_shim()
  const probe = await shim.alloc(GET_LEASE.size)
  let count = 0
  try {
    await shim_write(shim, probe, encode_get_lease())
    const rc = await shim.ioctl(fd, LEASE_IOCTL.GET, probe)
    if (rc < 0) return await ioctl_failure(shim, LEASE_IOCTL.GET)
    count = decode_get_lease(await shim_read(shim, probe, GET_LEASE.size)).countObjects
  } finally {
    await shim.free(probe).catch(the_error)
  }
  if (count === 0) return { ok: true, objectIds: [] }
  if (count > MAX_LEASE_CARD_OBJECTS) return new Error('GET_LEASE reported too many objects')
  const idsPtr = await shim.alloc(count * 4)
  const table = await shim.alloc(GET_LEASE.size)
  try {
    await shim_write(shim, idsPtr, new Uint8Array(count * 4))
    await shim_write(shim, table, encode_get_lease({ count }))
    await shim.poke_ptr(table, GET_LEASE.objectsPtr, idsPtr)
    const rc = await shim.ioctl(fd, LEASE_IOCTL.GET, table)
    if (rc < 0) return await ioctl_failure(shim, LEASE_IOCTL.GET)
    const out = decode_get_lease(await shim_read(shim, table, GET_LEASE.size))
    const reported = Math.min(out.countObjects, count)
    return { ok: true, objectIds: await read_u32_array(shim, idsPtr, reported) }
  } finally {
    await shim.free(table).catch(the_error)
    await shim.free(idsPtr).catch(the_error)
  }
}

export const revoke_lease = async (fd, lesseeId, options = {}) => {
  if (!Number.isInteger(lesseeId) || lesseeId < 0) return new Error('lease id must be a non-negative integer')
  const shim = options.shim ?? await load_shim()
  const ptr = await shim.alloc(REVOKE_LEASE.size)
  try {
    await shim_write(shim, ptr, encode_revoke_lease(lesseeId))
    const rc = await shim.ioctl(fd, LEASE_IOCTL.REVOKE, ptr)
    if (rc < 0) return await ioctl_failure(shim, LEASE_IOCTL.REVOKE)
    return { ok: true, leaseId: lesseeId }
  } finally {
    await shim.free(ptr).catch(the_error)
  }
}

export const lease_card_config = (config = {}) => {
  const fd = Number.isInteger(config.leaseFd) && config.leaseFd >= 0 ? config.leaseFd : null
  if (fd === null) return null
  const path = typeof config.card === 'string' && config.card !== ''
    ? config.card
    : Array.isArray(config.cards) && typeof config.cards[0] === 'string'
      ? config.cards[0]
      : '/dev/dri/card0'
  return { fd, path, index: lease_card_index(path) }
}

export const open_lease_card = async (config = {}, open = null) => {
  const source = lease_card_config(config)
  if (source === null) return new Error('no lease fd configured')
  if (typeof open !== 'function') return new Error('open_lease_card needs an open function')
  const drm = await Promise.resolve().then(() => open(source.path, { fd: source.fd, lease: true })).catch(the_error)
  if (drm instanceof Error) return drm
  return {
    index: source.index,
    path: source.path,
    leased: true,
    leaseFd: source.fd,
    drm: { ...drm, leased: true },
  }
}

const close_socket = async (shim, fd) => {
  if (Number.isInteger(fd) && fd >= 0) await shim.close(fd).catch(the_error)
}

const sleep_ms = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const EAGAIN = 11
const EWOULDBLOCK = 11

const would_block = async (shim) => {
  if (typeof shim.errno !== 'function') return true
  const value = await Promise.resolve().then(() => shim.errno()).catch(the_error)
  return value === EAGAIN || value === EWOULDBLOCK
}

const write_all = async (shim, fd, ptr, length, deadline) => {
  let offset = 0
  while (offset < length) {
    const at = offset === 0 ? ptr : await shim.ptr_offset(ptr, offset)
    const sent = await shim.send(fd, at, length - offset)
    if (sent instanceof Error) return sent
    if (sent > 0) {
      offset += sent
      continue
    }
    if (!await would_block(shim)) return new Error('seatd: send failed')
    if (Date.now() >= deadline) return new Error('seatd: send timed out')
    await sleep_ms(1)
  }
  return null
}

const recv_line = async (shim, fd, recvPtr, capacity, fdPtr, deadline) => {
  const chunks = []
  let total = 0
  for (;;) {
    await shim_write(shim, fdPtr, new Uint8Array(4).fill(0xff))
    const got = await shim.recv_fds(fd, recvPtr, capacity, fdPtr, 1)
    if (got instanceof Error) return got
    if (got === 0) return new Error('seatd: connection closed')
    if (got < 0) {
      if (!await would_block(shim)) return new Error('seatd: recv failed')
      if (Date.now() >= deadline) return new Error('seatd: request timed out')
      await sleep_ms(1)
      continue
    }
    const bytes = await shim_read(shim, recvPtr, got)
    chunks.push(bytes)
    total += bytes.length
    const all = new Uint8Array(total)
    let at = 0
    for (const chunk of chunks) {
      all.set(chunk, at)
      at += chunk.length
    }
    if (all.includes(0x0a)) return { bytes: all, fd: await read_fd(shim, fdPtr) }
  }
}

const read_fd = async (shim, fdPtr) => {
  const raw = await shim_read(shim, fdPtr, 4)
  const value = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getInt32(0, true)
  return value >= 0 ? value : LEASE_FD_TOKEN
}

export const send_lease_request = async (request, options = {}) => {
  const shim = options.shim ?? await load_shim()
  const socket = options.socket ?? SEATD_SOCKET
  const timeout = options.timeoutMs ?? 1000
  const encoded = encode_lease_frame(request, [])
  if (!encoded.ok) return new Error(encoded.errors[0])
  const socketFd = await shim.connect_unix(socket).catch(the_error)
  if (socketFd instanceof Error) return socketFd
  if (socketFd < 0) return await error_for(shim, `connect ${socket}`)
  const sendPtr = await shim.alloc(encoded.bytes.length)
  const recvPtr = await shim.alloc(4096)
  const fdPtr = await shim.alloc(4)
  const deadline = Date.now() + timeout
  try {
    if (typeof shim.set_nonblock === 'function') await shim.set_nonblock(socketFd).catch(the_error)
    await shim_write(shim, sendPtr, encoded.bytes)
    const sent = await write_all(shim, socketFd, sendPtr, encoded.bytes.length, deadline)
    if (sent instanceof Error) return sent
    const line = await recv_line(shim, socketFd, recvPtr, 4096, fdPtr, deadline)
    if (line instanceof Error) return line
    const received = line.fd === LEASE_FD_TOKEN ? [] : [line.fd]
    const decoded = decode_lease_frame(line.bytes, received)
    if (!decoded.ok) {
      if (received.length > 0) await shim.close(received[0]).catch(the_error)
      return new Error(decoded.errors[0])
    }
    if (decoded.message.ok !== true) {
      if (received.length > 0) await shim.close(received[0]).catch(the_error)
      return { ok: false, error: decoded.message.error ?? 'error', message: decoded.message.message ?? '' }
    }
    if (decoded.message.leaseId === undefined) {
      if (received.length > 0) await shim.close(received[0]).catch(the_error)
      return decoded.message
    }
    if (is_object(request) && request.op !== 'lease') {
      if (received.length > 0) await shim.close(received[0]).catch(the_error)
      return { ok: true, leaseId: decoded.message.leaseId, fd: LEASE_FD_TOKEN }
    }
    const fd = lease_fd(decoded.message, decoded.fds)
    if (fd instanceof Error) return fd
    return { ok: true, leaseId: decoded.message.leaseId, fd }
  } finally {
    await shim.free(fdPtr).catch(the_error)
    await shim.free(recvPtr).catch(the_error)
    await shim.free(sendPtr).catch(the_error)
    await close_socket(shim, socketFd)
  }
}

export const request_lease = (options = {}) =>
  send_lease_request(lease_request(options), options)

export const release_lease_request = (leaseId, options = {}) =>
  send_lease_request(release_request(leaseId), options)

export const revoke_lease_request = (leaseId, options = {}) =>
  send_lease_request(revoke_request(leaseId), options)

export const lease_status = (options = {}) =>
  send_lease_request(status_request(), options)

export const lease_reply_frame = (message, fds = []) => encode_lease_frame(message, fds)

export const lease_request_frame = (bytes, fds = []) => decode_lease_frame(bytes, fds)

export const is_lease_request = (value) => is_object(value) && typeof value.op === 'string'

const list_of = (value) => {
  if (value === null || value === undefined) return null
  const entries = Array.isArray(value) ? value : String(value).split(',')
  const list = entries.map((entry) => String(entry).trim()).filter(Boolean)
  return list.length === 0 ? null : list
}

export const lease_objects_for_card = (card, config = {}, options = {}) => {
  const outputs = list_of(config.outputs) ?? (typeof config.output === 'string' && config.output !== '' ? [config.output] : null)
  const connectors = (card?.drm?.connectors ?? []).filter((connector) =>
    connector.connected === true && (outputs === null || outputs.includes(connector.name)))
  if (connectors.length === 0) return new Error('no connectors are assigned to the lease')
  const resources = card.drm.resources ?? { crtcs: [] }
  const used = new Set()
  const crtcs = []
  for (const connector of connectors) {
    const crtcId = pick_crtc(connector, resources, used)
    if (crtcId > 0 && !crtcs.includes(crtcId)) crtcs.push(crtcId)
  }
  if (crtcs.length === 0) return new Error('no CRTC is available for the lease')
  const planes = [...new Set((options.planes ?? []).filter((id) => Number.isInteger(id) && id > 0))]
  return {
    ok: true,
    objects: {
      crtcs,
      connectors: [...new Set(connectors.map((connector) => connector.id))],
      planes,
    },
  }
}

const planes_for = async (fd, resources, crtcs) => {
  const planes = []
  for (const crtcId of crtcs) {
    const primary = await Promise.resolve().then(() => find_primary_plane(fd, resources, crtcId)).catch(the_error)
    if (!(primary instanceof Error) && primary?.id > 0) planes.push(primary.id)
    const cursor = await Promise.resolve().then(() => find_cursor_plane(fd, resources, crtcId)).catch(the_error)
    if (!(cursor instanceof Error) && cursor?.id > 0) planes.push(cursor.id)
  }
  return [...new Set(planes)]
}

const lease_card_path = (config = {}) => {
  if (typeof config.card === 'string' && config.card !== '') return config.card
  const cards = list_of(config.cards)
  if (cards !== null) return cards[0]
  return '/dev/dri/card0'
}

export const acquire_lease = async (config = {}, options = {}) => {
  const shim = options.shim ?? await load_shim()
  const cardPath = options.card ?? lease_card_path(config)
  let objects = options.objects ?? null
  let probeFd = null
  if (objects === null) {
    const open = options.open ?? ((path) => open_drm(path, { shim }))
    const card = await Promise.resolve().then(() => open(cardPath)).catch(the_error)
    if (card instanceof Error) return card
    probeFd = card?.drm?.fd ?? null
    const planned = lease_objects_for_card(card, config)
    if (planned instanceof Error) {
      if (Number.isInteger(probeFd) && probeFd >= 0) await shim.close(probeFd).catch(the_error)
      return planned
    }
    objects = planned.objects
    if (options.planes === undefined && options.find_planes !== false) {
      objects = { ...objects, planes: await planes_for(card.drm.fd, card.drm.resources, objects.crtcs) }
    }
  }
  if (Number.isInteger(probeFd) && probeFd >= 0) await shim.close(probeFd).catch(the_error)
  const ask = options.request ?? request_lease
  const requested = await Promise.resolve().then(() => ask({
    socket: options.socket ?? config.leaseSocket ?? SEATD_SOCKET,
    seat: options.seat ?? config.seat ?? 'seat0',
    card: cardPath,
    objects,
    timeoutMs: options.timeoutMs,
    shim,
  })).catch(the_error)
  if (requested instanceof Error) return requested
  if (requested?.ok !== true) {
    return new Error(requested?.message ?? requested?.error ?? 'lease request was refused')
  }
  return { ok: true, leaseId: requested.leaseId, fd: requested.fd, path: cardPath, objects }
}
