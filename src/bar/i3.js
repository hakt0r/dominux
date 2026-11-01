// i3 — a tiny i3 IPC client for the bar: workspace strip and focused title.
// Polled from the frame loop with poll(2) so it never blocks the runtime.

import { readMemory, writeMemory } from 'rt:ffi'
import { load_shim } from '../backend/shim.js'

const MAGIC = 'i3-ipc'
const HEADER = 14
const POLLIN = 1
const REQUEST = Object.freeze({
  GET_WORKSPACES: 1,
  SUBSCRIBE: 2,
  GET_TREE: 4,
})
const EVENT_BIT = 0x80000000
const EVENT_WORKSPACE = 0
const EVENT_WINDOW = 3

const the_null = () => null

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

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const u32_at = (bytes, offset) => view_of(bytes).getUint32(offset, true)

const frame = (type, payload = '') => {
  const body = new TextEncoder().encode(payload)
  const bytes = new Uint8Array(HEADER + body.length)
  bytes.set(new TextEncoder().encode(MAGIC), 0)
  view_of(bytes).setUint32(6, body.length, true)
  view_of(bytes).setUint32(10, type, true)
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

const POLL_MS = 200
const the_noop = () => {}

export const connect_i3 = async (socket) => {
  if (typeof socket !== 'string' || socket === '') return null
  const shim = await load_shim()
  const fd = await shim.connect_unix(socket).catch(() => -1)
  if (fd < 0) return null
  await shim.set_timeout(fd, POLL_MS).catch(the_noop)
  let send_ptr = null
  let recv_ptr = null
  let poll_ptr = null
  try {
    send_ptr = await shim.alloc(65536)
    recv_ptr = await shim.alloc(65536)
    poll_ptr = await shim.alloc(8)
  } catch {
    for (const pointer of [send_ptr, recv_ptr, poll_ptr]) if (pointer !== null) await shim.free(pointer).catch(the_noop)
    await shim.close(fd).catch(the_noop)
    return null
  }
  let released = false
  let pending = new Uint8Array(0)
  let workspaces = []
  let title = ''
  let changed = false

  const release = () => {
    if (released) return
    released = true
    shim.close(fd).catch(the_noop)
    shim.free(send_ptr).catch(the_noop)
    shim.free(recv_ptr).catch(the_noop)
    shim.free(poll_ptr).catch(the_noop)
  }

  const send = async (bytes) => {
    await writeMemory(send_ptr, bytes)
    let sent = 0
    while (sent < bytes.length) {
      const at = await shim.ptr_offset(send_ptr, sent)
      const count = await shim.send(fd, at, bytes.length - sent)
      if (count <= 0) return
      sent += count
    }
  }

  const request = (type, payload) => send(frame(type, payload)).catch(() => null)

  const readable = async () => {
    const bytes = new Uint8Array(8)
    const view = view_of(bytes)
    view.setInt32(0, fd, true)
    view.setInt16(4, POLLIN, true)
    await writeMemory(poll_ptr, bytes)
    const ready = await shim.poll(poll_ptr, 1, 0).catch(() => 0)
    return ready > 0
  }

  const apply = (type, payload) => {
    if (type === REQUEST.GET_WORKSPACES) {
      const list = decode(payload)
      if (!Array.isArray(list)) return
      workspaces = list.map(workspace_of)
      changed = true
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
      request(REQUEST.GET_WORKSPACES).catch(() => null)
      return
    }
    if (event !== EVENT_WINDOW) return
    const data = decode(payload)
    const container = data?.container
    if (container === undefined || container === null) return
    if (container.focused === true) {
      title = String(container.name ?? '')
      changed = true
    }
  }

  const consume = () => {
    while (pending.length >= HEADER) {
      const length = u32_at(pending, 6)
      if (pending.length < HEADER + length) return
      const type = u32_at(pending, 10)
      apply(type, pending.subarray(HEADER, HEADER + length))
      pending = pending.subarray(HEADER + length)
    }
  }

  const poll = async () => {
    if (released) return { closed: true }
    if (!await readable()) return null
    const got = await shim.recv(fd, recv_ptr, 65536).catch(() => 0)
    if (got === 0) {
      release()
      return { closed: true }
    }
    if (got < 0) return null
    pending = concat([pending, await readMemory(recv_ptr, got)])
    consume()
    if (!changed) return null
    changed = false
    return { title, workspaces }
  }

  await request(REQUEST.GET_WORKSPACES).catch(() => null)
  await request(REQUEST.GET_TREE).catch(() => null)
  await request(REQUEST.SUBSCRIBE, JSON.stringify(['workspace', 'window'])).catch(() => null)

  return { poll, close: release }
}
