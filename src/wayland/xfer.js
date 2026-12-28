// xfer — bounded non-blocking pipe reads and chunked selection supplies.

import { selection_notify_event, selection_request_event } from 'rt:x11/server/protocol/events.js'
import { deliver_to_client, notify_property } from 'rt:x11/server/events.js'
import { change_property, delete_property, get_property } from 'rt:x11/server/properties.js'

export const INCR_THRESHOLD = 65536
export const READ_CHUNK = 65536
export const READ_CHUNKS_PER_TICK = 4
export const SUPPLY_CHUNK = 65536
export const SUPPLY_CHUNKS_PER_TICK = 4
export const EMPTY = new Uint8Array(0)

const noop = () => {}
const the_error = (error) => error
const failed = (result) => result instanceof Error || (typeof result === 'number' && result < 0)

export const concat = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const read_chunk = async (shim, fd, scratch, chunk) => {
  const got = Number(await shim.read(fd, scratch.pointer, chunk))
  if (got < 0) return null
  if (got === 0) return EMPTY
  return shim.read_bytes(scratch.pointer, got)
}

const pump_one_read = async (shim, scratch, read, budget, chunk) => {
  let left = budget
  while (left > 0) {
    const piece = await read_chunk(shim, read.fd, scratch, chunk)
    if (piece === null) return left
    left -= 1
    if (piece.length === 0) {
      read.done = true
      await shim.close(read.fd).catch(noop)
      read.on_complete(read.context, concat(read.chunks))
      return left
    }
    read.chunks.push(piece)
  }
  return left
}

export const create_read_pump = ({ io_of, on_complete, chunk = READ_CHUNK, per_tick = READ_CHUNKS_PER_TICK }) => {
  const reads = new Map()
  let next = 1

  const start = async (fd, context) => {
    const shim = await io_of()
    if (shim === null) {
      on_complete(context, EMPTY)
      return null
    }
    await shim.set_nonblock(fd).catch(noop)
    const key = next++
    reads.set(key, { fd, chunks: [], context, on_complete, done: false })
    return key
  }

  const pump = async () => {
    if (reads.size === 0) return
    const shim = await io_of()
    if (shim === null) return
    const scratch = { pointer: await shim.alloc(chunk) }
    let budget = per_tick
    for (const [key, read] of [...reads]) {
      if (budget <= 0) break
      budget = await pump_one_read(shim, scratch, read, budget, chunk)
      if (read.done) reads.delete(key)
    }
    await shim.free(scratch.pointer).catch(noop)
  }

  const clear = async () => {
    if (reads.size === 0) return
    const shim = await io_of()
    for (const read of reads.values()) if (shim !== null) await shim.close(read.fd).catch(noop)
    reads.clear()
  }

  return { start, pump, clear, reads }
}

const supply_names = (kind) => (kind === 'primary'
  ? { begin: 'primary_supply_begin', chunk: 'primary_supply_chunk', end: 'primary_supply_end', whole: 'primary_supply' }
  : { begin: 'data_supply_begin', chunk: 'data_supply_chunk', end: 'data_supply_end', whole: 'data_supply' })

const with_pointer = async (shim, bytes, run) => {
  const pointer = await shim.alloc(Math.max(bytes.length, 1))
  if (pointer === null || pointer === undefined) return null
  if (bytes.length > 0) await shim.write_bytes(pointer, bytes)
  const result = await run(pointer)
  await shim.free(pointer).catch(noop)
  return result
}

export const create_supply_queue = ({ io_of, call, has, chunk = SUPPLY_CHUNK, per_tick = SUPPLY_CHUNKS_PER_TICK }) => {
  const queue = []
  const supports_chunked = (names) => typeof has === 'function' && has(names.chunk)

  const write_whole = async (shim, item, names) => {
    await with_pointer(shim, item.data, (pointer) => call(names.whole, item.token, pointer, item.data.length))
    item.done = true
    return 1
  }

  const start_chunked = async (item, names) => {
    if (item.started) return true
    item.started = true
    const result = await call(names.begin, item.token).catch(the_error)
    if (failed(result)) item.done = true
    return !item.done
  }

  const write_chunks = async (shim, item, names, budget) => {
    let left = budget
    while (left > 0 && item.offset < item.data.length) {
      const size = Math.min(chunk, item.data.length - item.offset)
      const piece = item.data.subarray(item.offset, item.offset + size)
      const result = await with_pointer(shim, piece, (pointer) => call(names.chunk, item.token, pointer, size))
      left -= 1
      if (failed(result)) {
        item.done = true
        return left
      }
      item.offset += size
    }
    if (item.offset >= item.data.length) {
      await call(names.end, item.token).catch(the_error)
      item.done = true
    }
    return left
  }

  const pump_item = async (shim, item, budget) => {
    const names = supply_names(item.kind)
    if (item.mode === null) item.mode = supports_chunked(names) ? 'chunked' : 'whole'
    if (item.mode === 'whole') return write_whole(shim, item, names)
    if (!(await start_chunked(item, names))) return budget
    return write_chunks(shim, item, names, budget)
  }

  const queue_supply = (token, data, kind = 'data') => {
    if (token === null || token === undefined) return null
    queue.push({ token, data: data ?? EMPTY, kind, offset: 0, started: false, mode: null, done: false })
    return null
  }

  const pump = async () => {
    if (queue.length === 0) return
    const shim = await io_of()
    if (shim === null) return
    let budget = per_tick
    for (const item of [...queue]) {
      if (item.done) continue
      if (budget <= 0) break
      budget = await pump_item(shim, item, budget)
    }
    for (let index = queue.length - 1; index >= 0; index--) {
      if (queue[index].done) queue.splice(index, 1)
    }
  }

  const clear = () => {
    queue.length = 0
    return null
  }

  return { queue: queue_supply, pump, clear, pending: () => queue.length }
}

const notify_client = (client, request, selection, property, time) =>
  deliver_to_client(client, selection_notify_event(client.sequence & 0xffff, {
    time, requestor: request.requestor, selection, target: request.target, property,
  }, client.little))

export const create_property_writer = ({ state, now, atom }) => {
  const writes = new Map()

  const write = (window, client, request, data, type, format) => {
    if (data.length > INCR_THRESHOLD && format === 8) {
      const marker = new Uint8Array(4)
      new DataView(marker.buffer).setUint32(0, data.length, client.little)
      change_property(state, window, request.property, atom('INCR'), 32, marker, 0)
      notify_property(state, window, request.property, now(), false)
      writes.set(`${request.requestor}:${request.property}`, { window, property: request.property, type, data, offset: 0 })
    } else {
      change_property(state, window, request.property, type, format, data.slice(), 0)
      notify_property(state, window, request.property, now(), false)
    }
    notify_client(client, request, request.selection, request.property, now())
    return window
  }

  const fail = (_window, client, request) => {
    if (client !== null && request.property !== 0) {
      notify_client(client, request, request.selection, 0, now())
    }
    return null
  }

  const pump = () => {
    for (const [key, entry] of [...writes]) {
      if (get_property(entry.window, entry.property) !== null) continue
      const chunk = entry.offset < entry.data.length
        ? entry.data.subarray(entry.offset, entry.offset + INCR_THRESHOLD)
        : EMPTY
      entry.offset += chunk.length
      change_property(state, entry.window, entry.property, entry.type, 8, chunk.slice(), 0)
      notify_property(state, entry.window, entry.property, now(), false)
      if (chunk.length === 0) writes.delete(key)
    }
    return null
  }

  return { write, fail, pump, writes, clear: () => writes.clear() }
}

export const create_x_run_pump = ({ state, selections, now, atom, on_finish, on_empty }) => {
  const runs = new Map()
  let next = 1

  const start = (desc, kind, target, token) => {
    const selection = atom(desc.atom)
    const owner = selections.get_owner(state, selection)
    if (owner === null || owner.owner === 0 || selections.is_local_owner(state, selection)) {
      return on_empty(desc, kind, token)
    }
    const ownerClient = (state.clients ?? []).find((client) => client.id === state.resources.get(owner.owner)?.owner) ?? null
    if (ownerClient === null) return on_empty(desc, kind, token)
    const window = selections.requestor_window(state)
    const property = atom(`_DOMINUX_SELECTION_${next++}`)
    const request = {
      desc, kind, selection, target, property, window: window.id, token, owner: owner.owner,
      chunks: [], incr: false, failed: false, little: ownerClient.little,
    }
    runs.set(property, request)
    deliver_to_client(ownerClient, selection_request_event(ownerClient.sequence & 0xffff, {
      time: now(), owner: owner.owner, requestor: window.id, selection, target, property,
    }, ownerClient.little))
    return null
  }

  const pump = async () => {
    if (runs.size === 0) return
    const incr = atom('INCR')
    for (const [property, request] of [...runs]) {
      const window = state.resources.get(request.window)
      if (request.failed) {
        runs.delete(property)
        await on_finish(request, null)
        continue
      }
      const record = window === undefined ? null : get_property(window, property)
      if (record === null) continue
      if (record.type === incr) {
        delete_property(window, property)
        request.incr = true
        continue
      }
      request.chunks.push(record.data)
      delete_property(window, property)
      if (request.incr && record.data.length > 0) continue
      runs.delete(property)
      await on_finish(request, concat(request.chunks))
    }
  }

  const mark_failed = (requestor, target) => {
    for (const request of runs.values()) {
      if (request.window === requestor && request.target === target) request.failed = true
    }
    return null
  }

  const clear = () => {
    runs.clear()
    return null
  }

  return { start, pump, mark_failed, clear, runs }
}
