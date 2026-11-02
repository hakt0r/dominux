// data — wl_data_device v3: the Wayland clipboard and the X selections share
// their bytes through a pipe per transfer. Everything is inert until a
// SELECTION or an X owner appears.

import { selection_clear_event, selection_notify_event, selection_request_event } from 'rt:x11/server/protocol/events.js'
import { deliver_to_client, notify_property } from 'rt:x11/server/events.js'
import { change_property, delete_property, get_property } from 'rt:x11/server/properties.js'
import * as x11 from 'rt:x11/server/selections.js'
import { load_shim } from '../backend/shim.js'
import { EVENT_TYPES } from './events.js'
import { SEAT_ID } from './seat.js'

export const TEXT_UTF8 = 'text/plain;charset=utf-8'
export const TEXT_PLAIN = 'text/plain'
const X_UTF8 = 'UTF8_STRING'
const X_STRING = 'STRING'
const X_TEXT = 'TEXT'
const DEFAULT_MIMES = Object.freeze([TEXT_UTF8, TEXT_PLAIN])
const TEXT_TARGETS = new Set([X_UTF8, X_STRING, X_TEXT])
const INCR_THRESHOLD = 65536
const READ_CHUNK = 65536
const EMPTY = new Uint8Array(0)
const the_error = (error) => error
const the_null = () => null
const noop = () => {}

export const mime_list = (text) =>
  String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

export const x_target_for = (mime) =>
  mime === TEXT_UTF8 ? X_UTF8 : mime === TEXT_PLAIN ? X_STRING : mime

export const wayland_mime_for = (target) =>
  target === X_UTF8 ? TEXT_UTF8 : target === X_STRING || target === X_TEXT ? TEXT_PLAIN : target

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

const unique = (items) => [...new Set(items)]

const selectable = (name) => name.includes('/') || TEXT_TARGETS.has(name)

export const create_data_bridge = (state, host, { selections = x11, io = null } = {}) => {
  const offers = new Map()
  const reads = new Map()
  const xruns = new Map()
  const writes = new Map()
  let waylandSelection = null
  let xSource = null
  let nextRead = 1
  let nextXRun = 1
  let loading = null

  const now = () => state.time ?? Date.now()
  const atom = (name) => state.atoms.intern(name)
  const call = async (name, ...args) => Number(await Promise.resolve(host.call(name, ...args)))

  const io_of = () => {
    if (io !== null) return Promise.resolve(io)
    if (loading === null) loading = load_shim().catch(the_null)
    return loading
  }

  const client_of_window = (window) => state.clients.find((client) => client.id === window?.owner) ?? null

  const notify = (client, request, property) =>
    deliver_to_client(client, selection_notify_event(client.sequence & 0xffff, {
      time: now(),
      requestor: request.requestor,
      selection: request.selection,
      target: request.target,
      property,
    }, client.little))

  const fail = (window, client, request) => {
    if (client !== null && request.property !== 0) notify(client, request, 0)
    return window
  }

  const write_answer = (window, client, request, data, type, format) => {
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
    notify(client, request, request.property)
  }

  const targets_of = (mimes, little) => {
    const ids = unique([...mimes.map((mime) => atom(x_target_for(mime))), atom('TARGETS')])
    const bytes = new Uint8Array(ids.length * 4)
    const view = new DataView(bytes.buffer)
    ids.forEach((id, index) => view.setUint32(index * 4, id, little))
    return bytes
  }

  const serve_request = (request) => {
    const window = state.resources.get(request.requestor)
    const client = client_of_window(window)
    if (window === undefined || client === null) return null
    if (waylandSelection === null || request.selection !== atom('CLIPBOARD')) return fail(window, client, request)
    const target = state.atoms.name(request.target)
    if (target === 'TARGETS') {
      write_answer(window, client, request, targets_of(waylandSelection.mimes, client.little), atom('ATOM'), 32)
      return null
    }
    const mime = waylandSelection.mimes.find((candidate) => x_target_for(candidate) === target)
    if (mime === undefined) return fail(window, client, request)
    start_read(request, mime)
    return null
  }

  const answer_read = (request, data) => {
    const window = state.resources.get(request.requestor)
    const client = client_of_window(window)
    if (window === undefined || client === null) return
    write_answer(window, client, request, data, request.target, 8)
  }

  const start_read = async (request, mime) => {
    const fd = Number(await Promise.resolve(host.call('data_read', waylandSelection.offer, mime)).catch(the_error))
    if (!(fd >= 0)) {
      const window = state.resources.get(request.requestor)
      fail(window, client_of_window(window), request)
      return
    }
    const shim = await io_of()
    if (shim === null) {
      answer_read(request, EMPTY)
      return
    }
    await shim.set_nonblock(fd).catch(noop)
    reads.set(nextRead++, { fd, chunks: [], request })
  }

  const read_chunk = async (shim, fd, scratch) => {
    const got = Number(await shim.read(fd, scratch.pointer, READ_CHUNK))
    if (got < 0) return null
    if (got === 0) return EMPTY
    return shim.read_bytes(scratch.pointer, got)
  }

  const pump_reads = async () => {
    if (reads.size === 0) return
    const shim = await io_of()
    if (shim === null) return
    const scratch = { pointer: await shim.alloc(READ_CHUNK) }
    for (const [key, read] of [...reads]) {
      const chunk = await read_chunk(shim, read.fd, scratch)
      if (chunk === null) continue
      if (chunk.length === 0) {
        reads.delete(key)
        await shim.close(read.fd).catch(noop)
        answer_read(read.request, concat(read.chunks))
      } else {
        read.chunks.push(chunk)
      }
    }
    await shim.free(scratch.pointer).catch(noop)
  }

  const start_x_run = (kind, selection, target, token) => {
    const owner = selections.get_owner(state, selection)
    if (owner === null || owner.owner === 0 || selections.is_local_owner(state, selection)) return finish_empty(kind, token)
    const ownerWindow = state.resources.get(owner.owner)
    const ownerClient = client_of_window(ownerWindow)
    if (ownerClient === null) return finish_empty(kind, token)
    const window = selections.requestor_window(state)
    const property = atom(`_DOMINUX_SELECTION_${nextXRun++}`)
    const request = { kind, selection, target, property, window: window.id, token, chunks: [], incr: false, failed: false, little: ownerClient.little }
    xruns.set(property, request)
    deliver_to_client(ownerClient, selection_request_event(ownerClient.sequence & 0xffff, {
      time: now(),
      owner: owner.owner,
      requestor: window.id,
      selection,
      target,
      property,
    }, ownerClient.little))
    return null
  }

  const supply = async (token, data) => {
    if (token === null || token === undefined) return
    const shim = await io_of()
    if (shim === null) return
    const pointer = await shim.alloc(Math.max(data.length, 1))
    if (data.length > 0) await shim.write_bytes(pointer, data)
    await call('data_supply', token, pointer, data.length).catch(the_error)
    await shim.free(pointer).catch(noop)
  }

  const finish_empty = (kind, token) => {
    if (kind === 'data') supply(token, EMPTY).catch(noop)
    return null
  }

  const mimes_from_targets = (data, little) => {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const mimes = []
    for (let offset = 0; offset + 4 <= data.length; offset += 4) {
      const name = state.atoms.name(view.getUint32(offset, little))
      if (name === null || !selectable(name)) continue
      mimes.push(wayland_mime_for(name))
    }
    return unique(mimes)
  }

  const destroy_source = async () => {
    if (xSource !== null && xSource.source > 0) await call('data_source_destroy', xSource.source).catch(the_error)
    xSource = null
  }

  const create_source = async (selection, owner, mimes) => {
    const source = await call('data_source', SEAT_ID, mimes.join('\n')).catch(the_error)
    if (!(source > 0)) return null
    return { selection, owner, source, mimes, deadline: 0 }
  }

  const begin_x_owner = async (selection, owner) => {
    await destroy_source()
    xSource = { selection, owner, source: 0, mimes: [...DEFAULT_MIMES], deadline: now() + 500 }
    start_x_run('targets', selection, atom('TARGETS'), null)
  }

  const finish_x_run = async (request, data) => {
    if (request.kind === 'data') return supply(request.token, data ?? EMPTY)
    if (xSource === null || xSource.source > 0) return
    const found = data === null ? [] : mimes_from_targets(data, request.little)
    const mimes = found.length > 0 ? found : [...DEFAULT_MIMES]
    xSource = await create_source(xSource.selection, xSource.owner, mimes)
  }

  const pump_x_runs = async () => {
    if (xruns.size === 0) return
    const incr = atom('INCR')
    for (const [property, request] of [...xruns]) {
      const window = state.resources.get(request.window)
      if (request.failed) {
        xruns.delete(property)
        await finish_x_run(request, null)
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
      xruns.delete(property)
      await finish_x_run(request, concat(request.chunks))
    }
  }

  const pump_writes = () => {
    for (const [key, write] of [...writes]) {
      if (get_property(write.window, write.property) !== null) continue
      const chunk = write.offset < write.data.length
        ? write.data.subarray(write.offset, write.offset + INCR_THRESHOLD)
        : EMPTY
      write.offset += chunk.length
      change_property(state, write.window, write.property, write.type, 8, chunk.slice(), 0)
      notify_property(state, write.window, write.property, now(), false)
      if (chunk.length === 0) writes.delete(key)
    }
  }

  const x_owner = (selection) => {
    const record = selections.get_owner(state, selection)
    if (record === null || record.owner === 0 || selections.is_local_owner(state, selection)) return null
    return record
  }

  const sync_x_owner = async () => {
    const clipboard = atom('CLIPBOARD')
    const primary = atom('PRIMARY')
    const clip = x_owner(clipboard)
    const prim = clip === null ? x_owner(primary) : null
    const chosen = clip !== null ? { selection: clipboard, owner: clip.owner } : prim !== null ? { selection: primary, owner: prim.owner } : null
    if (chosen === null) {
      await destroy_source()
      return
    }
    if (xSource !== null && xSource.selection === chosen.selection && xSource.owner === chosen.owner) {
      if (xSource.source === 0 && now() > xSource.deadline) {
        xSource = await create_source(xSource.selection, xSource.owner, [...DEFAULT_MIMES])
      }
      return
    }
    await begin_x_owner(chosen.selection, chosen.owner)
  }

  const on_selection = (offer) => {
    const clipboard = atom('CLIPBOARD')
    if (offer <= 0) {
      waylandSelection = null
      selections.clear_local_owner(state, clipboard, now())
      return null
    }
    const previous = selections.get_owner(state, clipboard)
    if (previous !== null && !selections.is_local_owner(state, clipboard)) {
      const previousClient = client_of_window(state.resources.get(previous.owner))
      if (previousClient !== null) {
        deliver_to_client(previousClient, selection_clear_event(previousClient.sequence & 0xffff, {
          time: now(), owner: previous.owner, selection: clipboard,
        }, previousClient.little))
      }
    }
    waylandSelection = { offer, mimes: offers.get(offer)?.mimes ?? [...DEFAULT_MIMES] }
    selections.install_local_owner(state, clipboard, now(), local_event)
    return null
  }

  const local_event = (_state, bytes) => {
    const event = selections.decode_local_event(bytes)
    if (event === null) return null
    if (event.kind === 'clear') {
      if (event.selection === atom('CLIPBOARD')) waylandSelection = null
      return null
    }
    if (event.kind === 'notify') {
      if (event.property === 0) {
        for (const request of xruns.values()) {
          if (request.window === event.requestor && request.target === event.target) request.failed = true
        }
      }
      return null
    }
    if (event.kind === 'request') return serve_request(event)
    return null
  }

  const on_send = (event) => {
    if (xSource === null || xSource.source !== event.a) return finish_empty('data', event.b)
    return start_x_run('data', xSource.selection, atom(x_target_for(event.text)), event.b)
  }

  const handle = (event) => {
    if (event.type === EVENT_TYPES.DATA_OFFER) {
      offers.set(event.a, { mimes: mime_list(event.text) })
      return null
    }
    if (event.type === EVENT_TYPES.SELECTION) return on_selection(event.a)
    if (event.type === EVENT_TYPES.DATA_SEND) return on_send(event)
    return null
  }

  const sync = async () => {
    await pump_reads()
    pump_writes()
    await pump_x_runs()
    await sync_x_owner()
  }

  const stop = async () => {
    const shim = await io_of()
    for (const read of reads.values()) if (shim !== null) await shim.close(read.fd).catch(noop)
    reads.clear()
    xruns.clear()
    writes.clear()
    await destroy_source()
    waylandSelection = null
  }

  return { handle, sync, stop, offers, state_of: () => ({ waylandSelection, xSource }) }
}
