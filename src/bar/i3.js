import { readMemory, writeMemory } from 'rt:ffi'
import { load_shim } from '../backend/shim.js'
import { as_minus_one, as_zero, noop, the_null } from '../async.js'
const MAGIC = 'i3-ipc',
  HEADER = 14,
  POLLIN = 1,
  EVENT_BIT = 0x80000000,
  EVENT_WORKSPACE = 0,
  EVENT_WINDOW = 3,
  POLL_MS = 200
const REQUEST = Object.freeze({ GET_WORKSPACES: 1, SUBSCRIBE: 2, GET_TREE: 4 })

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
export const connect_i3 = async (socket) => {
  if (typeof socket !== 'string' || socket === '') return null
  const shim = await load_shim(), fd = await shim.connect_unix(socket).catch(as_minus_one)
  if (fd < 0) return null
  await shim.set_timeout(fd, POLL_MS).catch(noop)
  const pointers = {}
  try {
    pointers.send = await shim.alloc(65536)
    pointers.recv = await shim.alloc(65536)
    pointers.poll = await shim.alloc(8)
  } catch {
    for (const pointer of Object.values(pointers)) await shim.free(pointer).catch(noop)
    await shim.close(fd).catch(noop)
    return null
  }
  let released = false, pending = new Uint8Array(0), workspaces = [], title = '', changed = false
  const release = () => {
    if (released) return
    released = true
    for (const job of [shim.close(fd), shim.free(pointers.send), shim.free(pointers.recv), shim.free(pointers.poll)]) {
      job.catch(noop)
    }
  }
  const send = async (bytes) => {
    await writeMemory(pointers.send, bytes)
    let sent = 0
    while (sent < bytes.length) {
      const at = await shim.ptr_offset(pointers.send, sent), count = await shim.send(fd, at, bytes.length - sent)
      if (count <= 0) return
      sent += count
    }
  }
  const request = (type, payload) => send(frame(type, payload)).catch(the_null)
  const readable = async () => {
    const bytes = new Uint8Array(8), view = view_of(bytes)
    view.setInt32(0, fd, true)
    view.setInt16(4, POLLIN, true)
    await writeMemory(pointers.poll, bytes)
    return (await shim.poll(pointers.poll, 1, 0).catch(as_zero)) > 0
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
    if (!await readable()) return null
    const got = await shim.recv(fd, pointers.recv, 65536).catch(as_zero)
    if (got === 0) {
      release()
      return { closed: true }
    }
    if (got < 0) return null
    pending = concat([pending, await readMemory(pointers.recv, got)])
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
