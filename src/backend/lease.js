import { unix } from 'rt:net'
import { load_shim, read_bytes, write_bytes } from './shim.js'
import { the_error } from '../async.js'
import { error_for, IOCTL } from './drm_common.js'
import { find_cursor_plane, find_primary_plane, open_drm } from './drm.js'
import { pick_crtc } from './layout.js'
import {
  decode_lease_frame,
  encode_lease_frame,
  lease_fd,
  LEASE_FD_TOKEN,
  lease_request,
  release_request,
  SEATD_SOCKET,
  status_request,
  validate_lease_objects,
} from '../seat/leases.js'
export const CREATE_LEASE = Object.freeze({ size: 24, objectIds: 0, objectCount: 8, flags: 12, lesseeId: 16, fd: 20 })
export const GET_LEASE = Object.freeze({ size: 16, countObjects: 0, pad: 4, objectsPtr: 8 })
export const REVOKE_LEASE = Object.freeze({ size: 4, lesseeId: 0 })
export const LIST_LESSEES = Object.freeze({ size: 16, countLessees: 0, pad: 4, lesseesPtr: 8 })
export const LEASE_IOCTL = Object.freeze({
  CREATE: IOCTL.CREATE_LEASE,
  LIST: IOCTL.LIST_LESSEES,
  GET: IOCTL.GET_LEASE,
  REVOKE: IOCTL.REVOKE_LEASE,
})
export const LEASE_FLAG_CLOEXEC = 0x80000, MAX_LEASE_CARD_OBJECTS = 1024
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
const lease_view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const encode_lease = (layout, fields) => {
  const bytes = new Uint8Array(layout.size), view = new DataView(bytes.buffer)
  for (const [kind, field, value] of fields) {
    if (kind === 'u64') view.setBigUint64(layout[field], BigInt(value), true)
    else view.setUint32(layout[field], Number(value) >>> 0, true)
  }
  return bytes
}
const decode_lease = (layout, rows, bytes) => {
  const view = lease_view(bytes), out = {}
  for (const [kind, name, field] of rows) {
    out[name] = kind === 'u64'
      ? view.getBigUint64(layout[field], true)
      : kind === 'i32'
      ? view.getInt32(layout[field], true)
      : view.getUint32(layout[field], true)
  }
  return out
}
export const encode_create_lease = ({ objectCount = 0, flags = 0 } = {}) =>
  encode_lease(CREATE_LEASE, [
    ['u32', 'objectCount', objectCount],
    ['u32', 'flags', flags],
    ['u32', 'lesseeId', 0],
    ['u32', 'fd', 0],
  ])
export const decode_create_lease = (bytes) =>
  decode_lease(CREATE_LEASE, [
    ['u64', 'objectIds', 'objectIds'],
    ['u32', 'objectCount', 'objectCount'],
    ['u32', 'flags', 'flags'],
    ['u32', 'lesseeId', 'lesseeId'],
    ['i32', 'fd', 'fd'],
  ], bytes)
export const encode_get_lease = ({ count = 0, objectsPtr = 0n } = {}) =>
  encode_lease(GET_LEASE, [
    ['u32', 'countObjects', count],
    ['u64', 'objectsPtr', objectsPtr],
  ])
export const decode_get_lease = (bytes) =>
  decode_lease(GET_LEASE, [['u32', 'countObjects', 'countObjects'], ['u64', 'objectsPtr', 'objectsPtr']], bytes)
export const encode_revoke_lease = (lesseeId) => encode_lease(REVOKE_LEASE, [['u32', 'lesseeId', lesseeId]])
export const decode_revoke_lease = (bytes) => lease_view(bytes).getUint32(REVOKE_LEASE.lesseeId, true)
const u32_bytes = (ids) => {
  const bytes = new Uint8Array(ids.length * 4)
  const view = new DataView(bytes.buffer)
  ids.forEach((id, index) => view.setUint32(index * 4, id >>> 0, true))
  return bytes
}
const shim_read = (
  shim,
  ptr,
  len,
) => (typeof shim.read_bytes === 'function' ? shim.read_bytes(ptr, len) : read_bytes(ptr, len))
const shim_write = (
  shim,
  ptr,
  bytes,
) => (typeof shim.write_bytes === 'function' ? shim.write_bytes(ptr, bytes) : write_bytes(ptr, bytes))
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
  const shim = options.shim ?? await load_shim(), flags = options.flags ?? LEASE_FLAG_CLOEXEC
  const idsPtr = await shim.alloc(Math.max(1, ids.ids.length) * 4), ptr = await shim.alloc(CREATE_LEASE.size)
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
  const idsPtr = await shim.alloc(count * 4), table = await shim.alloc(GET_LEASE.size)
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
  const shim = options.shim ?? await load_shim(), ptr = await shim.alloc(REVOKE_LEASE.size)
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
  return { index: source.index, path: source.path, leased: true, leaseFd: source.fd, drm: { ...drm, leased: true } }
}
const is_timeout = (error) => error?.name === 'TimeoutError' || error?.code === 'ETIMEDOUT'
const is_abort = (error) => error?.name === 'AbortError' || error?.code === 'ABORT_ERR'
const net_error = (error) => {
  if (error instanceof Error) {
    const code = typeof error.code === 'string' ? error.code : ''
    if (code === '' || error.message.includes(code)) return error
    const wrapped = new Error(`${error.message} (${code})`)
    wrapped.name = error.name
    wrapped.code = error.code
    return wrapped
  }
  const message = typeof error?.message === 'string' ? error.message : String(error ?? 'unknown error')
  const wrapped = new Error(message)
  if (typeof error?.name === 'string') wrapped.name = error.name
  if (error?.code !== undefined) wrapped.code = error.code
  return wrapped
}
const bytes_of = (data) => {
  if (data === null || data === undefined) return new Uint8Array(0)
  if (typeof data.retain === 'function') return data.retain()
  if (data instanceof Uint8Array) return data.slice()
  return new Uint8Array(data)
}
const close_fd = async (sock, adapter, fd) => {
  if (!Number.isInteger(fd) || fd < 0) return
  const close = typeof sock.closeFd === 'function'
    ? sock.closeFd.bind(sock)
    : typeof adapter?.closeFd === 'function'
    ? adapter.closeFd.bind(adapter)
    : null
  if (close === null) return
  await Promise.resolve().then(() => close(fd)).catch(the_error)
}
const connect_error = (socket, error) => {
  const normalized = net_error(error)
  const failure = new Error(`seatd: connect ${socket} failed: ${normalized.message}`)
  if (normalized.code !== undefined) failure.code = normalized.code
  return failure
}
const send_all = async (sock, bytes, deadline) => {
  let offset = 0
  while (offset < bytes.length) {
    const left = deadline - Date.now()
    if (left <= 0) return new Error('seatd: send timed out')
    const sent = await Promise.resolve().then(() =>
      sock.sendmsg(bytes.subarray(offset), [], { timeout: Math.max(1, Math.ceil(left)) })
    ).catch(the_error)
    if (sent instanceof Error) {
      if (is_timeout(sent)) return new Error('seatd: send timed out')
      if (is_abort(sent)) return new Error('seatd: connection closed')
      return new Error(`seatd: send failed: ${net_error(sent).message}`)
    }
    if (!(Number(sent) > 0)) return new Error('seatd: send failed')
    offset += Number(sent)
  }
  return null
}
const recv_line = async (sock, adapter, deadline) => {
  const chunks = []
  let total = 0
  let received_fds = []
  const discard = async () => {
    for (const fd of received_fds) await close_fd(sock, adapter, fd)
    received_fds = []
  }
  try {
    for (;;) {
      const left = deadline - Date.now()
      if (left <= 0) {
        await discard()
        return new Error('seatd: request timed out')
      }
      const message = await Promise.resolve().then(() =>
        sock.recvmsg({ timeout: Math.max(1, Math.ceil(left)) })
      ).catch(the_error)
      if (message instanceof Error) {
        await discard()
        if (is_timeout(message)) return new Error('seatd: request timed out')
        if (is_abort(message)) return new Error('seatd: connection closed')
        return new Error(`seatd: recv failed: ${net_error(message).message}`)
      }
      if (message === null || message === undefined) {
        await discard()
        return new Error('seatd: connection closed')
      }
      const fds = Array.isArray(message.fds) ? message.fds : []
      if (fds.length > 0) {
        if (received_fds.length === 0) {
          received_fds = [fds[0]]
          for (const extra of fds.slice(1)) await close_fd(sock, adapter, extra)
        } else {
          for (const extra of fds) await close_fd(sock, adapter, extra)
        }
      }
      const bytes = bytes_of(message.data)
      if (bytes.length === 0) {
        if (received_fds.length === 0) return new Error('seatd: connection closed')
        continue
      }
      chunks.push(bytes)
      total += bytes.length
      const all = new Uint8Array(total)
      let at = 0
      for (const chunk of chunks) {
        all.set(chunk, at)
        at += chunk.length
      }
      if (all.includes(0x0a)) return { bytes: all, fds: received_fds }
    }
  } catch (error) {
    await discard()
    throw error
  }
}
const send_lease_request = async (request, options = {}) => {
  const adapter = options.unix ?? unix
  const socket = options.socket ?? SEATD_SOCKET, timeout = options.timeoutMs ?? 1000
  const encoded = encode_lease_frame(request, [])
  if (!encoded.ok) return new Error(encoded.errors[0])
  const connect = typeof options.connect === 'function' ? options.connect : adapter.connect.bind(adapter)
  const sock = await Promise.resolve().then(() => connect({ path: socket })).catch(the_error)
  if (sock instanceof Error) return connect_error(socket, sock)
  if (sock === null || sock === undefined) return new Error(`seatd: connect ${socket} failed`)
  const deadline = Date.now() + timeout
  try {
    const sent = await send_all(sock, encoded.bytes, deadline)
    if (sent instanceof Error) return sent
    const line = await recv_line(sock, adapter, deadline)
    if (line instanceof Error) return line
    const received = line.fds.length > 0 ? [line.fds[0]] : [], decoded = decode_lease_frame(line.bytes, received)
    if (!decoded.ok) {
      if (received.length > 0) await close_fd(sock, adapter, received[0])
      return new Error(decoded.errors[0])
    }
    if (decoded.message.ok !== true) {
      if (received.length > 0) await close_fd(sock, adapter, received[0])
      return { ok: false, error: decoded.message.error ?? 'error', message: decoded.message.message ?? '' }
    }
    if (decoded.message.leaseId === undefined) {
      if (received.length > 0) await close_fd(sock, adapter, received[0])
      return decoded.message
    }
    if (is_object(request) && request.op !== 'lease') {
      if (received.length > 0) await close_fd(sock, adapter, received[0])
      return { ok: true, leaseId: decoded.message.leaseId, fd: LEASE_FD_TOKEN }
    }
    const fd = lease_fd(decoded.message, decoded.fds)
    if (fd instanceof Error) return fd
    return { ok: true, leaseId: decoded.message.leaseId, fd }
  } finally {
    await Promise.resolve().then(() => sock.close()).catch(the_error)
  }
}
export const request_lease = (options = {}) => send_lease_request(lease_request(options), options)
export const release_lease_request = (leaseId, options = {}) => send_lease_request(release_request(leaseId), options)
export const lease_status = (options = {}) => send_lease_request(status_request(), options)
const list_of = (value) => {
  if (value == null) return null
  const entries = Array.isArray(value) ? value : String(value).split(',')
  const list = entries.map((entry) => String(entry).trim()).filter(Boolean)
  return list.length === 0 ? null : list
}
export const lease_objects_for_card = (card, config = {}, options = {}) => {
  const outputs = list_of(config.outputs) ??
    (typeof config.output === 'string' && config.output !== '' ? [config.output] : null)
  const connectors = (card?.drm?.connectors ?? []).filter((connector) =>
    connector.connected === true && (outputs === null || outputs.includes(connector.name))
  )
  if (connectors.length === 0) return new Error('no connectors are assigned to the lease')
  const resources = card.drm.resources ?? { crtcs: [] }, used = new Set(), crtcs = []
  for (const connector of connectors) {
    const crtcId = pick_crtc(connector, resources, used)
    if (crtcId > 0 && !crtcs.includes(crtcId)) crtcs.push(crtcId)
  }
  if (crtcs.length === 0) return new Error('no CRTC is available for the lease')
  const planes = [...new Set((options.planes ?? []).filter((id) => Number.isInteger(id) && id > 0))]
  return { ok: true, objects: { crtcs, connectors: [...new Set(connectors.map((connector) => connector.id))], planes } }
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
  let objects = options.objects ?? null, probeFd = null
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
  const requested = await Promise.resolve().then(() =>
    ask({
      socket: options.socket ?? config.leaseSocket ?? SEATD_SOCKET,
      seat: options.seat ?? config.seat ?? 'seat0',
      card: cardPath,
      objects,
      timeoutMs: options.timeoutMs,
      shim,
    })
  ).catch(the_error)
  if (requested instanceof Error) return requested
  if (requested?.ok !== true) return new Error(requested?.message ?? requested?.error ?? 'lease request was refused')
  return { ok: true, leaseId: requested.leaseId, fd: requested.fd, path: cardPath, objects }
}
