import { unix } from 'rt:net'
import { noop, the_error, the_null } from '../async.js'
const MAGIC = 'i3-ipc',
  HEADER = 14,
  EVENT_BIT = 0x80000000,
  EVENT_WORKSPACE = 0,
  EVENT_WINDOW = 3,
  RECV_POLL_MS = 1,
  SEND_TIMEOUT_MS = 200
const REQUEST = Object.freeze({ GET_WORKSPACES: 1, SUBSCRIBE: 2, GET_TREE: 4 })
const is_timeout = (error) => error?.name === 'TimeoutError' || error?.code === 'ETIMEDOUT'
const is_abort = (error) => error?.name === 'AbortError' || error?.code === 'ABORT_ERR'
const bytes_of = (data) => {
  if (data === null || data === undefined) return new Uint8Array(0)
  if (typeof data.retain === 'function') return data.retain()
  if (data instanceof Uint8Array) return data.slice()
  return new Uint8Array(data)
}
const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const u32_at = (bytes, offset) => view_of(bytes).getUint32(offset, true)
const frame = (type, payload = '') => {
  const body = new TextEncoder().encode(payload), bytes = new Uint8Array(HEADER + body.length), view = view_of(bytes)
  bytes.set(new TextEncoder().encode(MAGIC), 0)
  view.setUint32(6, body.length, true)
  view.setUint32(10, type, true)
  bytes.set(body, HEADER)
  return bytes
}
const decode = (payload) => {
  const parsed = JSON.parse(new TextDecoder().decode(payload))
  return parsed !== null && typeof parsed === 'object' ? parsed : null
}
export const i3_frame = frame
export const workspace_of = (workspace) => ({
  label: String(workspace.name ?? workspace.num ?? ''),
  focused: workspace.focused === true,
  urgent: workspace.urgent === true,
})
export const focused_title = (node) => {
  if (node.focused === true && node.window !== undefined && node.window !== null) return String(node.name ?? '')
  for (const child of node.nodes ?? []) {
    const title = focused_title(child)
    if (title !== '') return title
  }
  for (const child of node.floating_nodes ?? []) {
    const title = focused_title(child)
    if (title !== '') return title
  }
  return ''
}
export const window_event_state = (payload, title) => {
  const change = String(payload?.change ?? ''), container = payload?.container
  if (change === 'close') return { title, changed: false, refresh: true }
  if (container?.focused !== true) return { title, changed: false, refresh: false }
  const has_window = container.window !== undefined && container.window !== null
  return { title: has_window ? String(container.name ?? '') : '', changed: true, refresh: false }
}
const close_fds = (sock, adapter, fds) => {
  for (const fd of Array.isArray(fds) ? fds : []) {
    if (!Number.isInteger(fd) || fd < 0) continue
    const close = typeof sock.closeFd === 'function'
      ? sock.closeFd.bind(sock)
      : typeof adapter?.closeFd === 'function'
      ? adapter.closeFd.bind(adapter)
      : null
    if (close === null) continue
    Promise.resolve().then(() => close(fd)).catch(noop)
  }
}
export const connect_i3 = async (socket, options = {}) => {
  if (typeof socket !== 'string' || socket === '') return null
  const adapter = options.unix ?? unix
  const connect = typeof options.connect === 'function' ? options.connect : adapter.connect.bind(adapter)
  const sock = await Promise.resolve().then(() => connect({ path: socket })).catch(the_error)
  if (sock instanceof Error || sock === null || sock === undefined) return null
  let released = false, pending = new Uint8Array(0), workspaces = [], title = '', changed = false
  const release = () => {
    if (released) return
    released = true
    Promise.resolve().then(() => sock.close()).catch(noop)
  }
  const send = async (bytes) => {
    let offset = 0
    while (offset < bytes.length) {
      const sent = await Promise.resolve().then(() =>
        sock.sendmsg(bytes.subarray(offset), [], { timeout: SEND_TIMEOUT_MS })
      )
      if (!(Number(sent) > 0)) throw new Error('i3: send failed')
      offset += Number(sent)
    }
  }
  const request = (type, payload) => send(frame(type, payload)).catch(the_null)
  const receive = async () => {
    const message = await Promise.resolve().then(() => sock.recvmsg({ timeout: RECV_POLL_MS })).catch(the_error)
    if (message instanceof Error) {
      if (is_timeout(message)) return { kind: 'timeout' }
      if (is_abort(message)) return { kind: 'eof' }
      return { kind: 'error', error: message }
    }
    if (message === null || message === undefined) return { kind: 'eof' }
    close_fds(sock, adapter, message.fds)
    const bytes = bytes_of(message.data)
    return bytes.length === 0 ? { kind: 'eof' } : { kind: 'data', bytes }
  }
  const apply = (type, payload) => {
    if (type === REQUEST.GET_WORKSPACES) {
      const list = decode(payload)
      if (Array.isArray(list)) {
        workspaces = list.map(workspace_of)
        changed = true
      }
      return
    }
    if (type === REQUEST.GET_TREE) {
      const tree = decode(payload)
      if (tree !== null) {
        title = focused_title(tree)
        changed = true
      }
      return
    }
    if ((type & EVENT_BIT) === 0) return
    const event = type & ~EVENT_BIT
    if (event === EVENT_WORKSPACE) {
      request(REQUEST.GET_WORKSPACES).catch(the_null)
      request(REQUEST.GET_TREE).catch(the_null)
      return
    }
    if (event !== EVENT_WINDOW) return
    const next = window_event_state(decode(payload), title)
    if (next.refresh) request(REQUEST.GET_TREE).catch(the_null)
    if (next.changed) {
      title = next.title
      changed = true
    }
  }
  const consume = () => {
    while (pending.length >= HEADER) {
      const length = u32_at(pending, 6)
      if (pending.length < HEADER + length) return
      apply(u32_at(pending, 10), pending.subarray(HEADER, HEADER + length))
      pending = pending.subarray(HEADER + length)
    }
  }
  const poll = async () => {
    if (released) return { closed: true }
    const incoming = await receive()
    if (released) return { closed: true }
    if (incoming.kind === 'timeout' || incoming.kind === 'error') return null
    if (incoming.kind === 'eof') {
      release()
      return { closed: true }
    }
    pending = concat([pending, incoming.bytes])
    consume()
    if (!changed) return null
    changed = false
    return { title, workspaces }
  }
  await request(REQUEST.GET_WORKSPACES).catch(the_null)
  await request(REQUEST.GET_TREE).catch(the_null)
  await request(REQUEST.SUBSCRIBE, JSON.stringify(['workspace', 'window'])).catch(the_null)
  return { poll, close: release }
}
