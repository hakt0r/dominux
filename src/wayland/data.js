// data — wl_data_device v3 and primary selection: Wayland clipboard/primary
// share X CLIPBOARD/PRIMARY through bounded non-blocking transfers.

import { selection_clear_event } from 'rt:x11/server/protocol/events.js'
import { deliver_to_client } from 'rt:x11/server/events.js'
import * as x11 from 'rt:x11/server/selections.js'
import { load_shim } from '../backend/shim.js'
import { EVENT_TYPES } from './events.js'
import {
  DEFAULT_MIMES,
  append_mime_text,
  flush_mime_text,
  mimes_from_bytes,
  targets_bytes,
  x_target_for,
} from './mimes.js'
import { SEAT_ID } from './seat.js'
import { EMPTY, create_property_writer, create_read_pump, create_supply_queue, create_x_run_pump } from './xfer.js'

export { TEXT_PLAIN, TEXT_UTF8, mime_list, wayland_mime_for, x_target_for } from './mimes.js'

const the_error = (error) => error
const the_null = () => null

const DESCRIPTORS = Object.freeze({
  clipboard: {
    key: 'clipboard',
    atom: 'CLIPBOARD',
    readCommand: 'data_read',
    sourceCommand: 'data_source',
    destroyCommand: 'data_source_destroy',
    supplyKind: 'data',
    offerEvent: EVENT_TYPES.DATA_OFFER,
    doneEvent: EVENT_TYPES.DATA_OFFER_DONE,
    selectionEvent: EVENT_TYPES.SELECTION,
    sendEvent: EVENT_TYPES.DATA_SEND,
    cancelEvent: EVENT_TYPES.DATA_CANCELLED,
  },
  primary: {
    key: 'primary',
    atom: 'PRIMARY',
    readCommand: 'primary_read',
    sourceCommand: 'primary_source',
    destroyCommand: 'primary_source_destroy',
    supplyKind: 'primary',
    offerEvent: EVENT_TYPES.PRIMARY_OFFER,
    doneEvent: EVENT_TYPES.PRIMARY_OFFER_DONE,
    selectionEvent: EVENT_TYPES.PRIMARY_SELECTION,
    sendEvent: EVENT_TYPES.PRIMARY_SEND,
    cancelEvent: EVENT_TYPES.PRIMARY_CANCELLED,
  },
})

const desc_for_event = (type) => Object.values(DESCRIPTORS).find((desc) => desc.offerEvent === type) ?? null

export const create_data_bridge = (state, host, { selections = x11, io = null, foreign_send = null } = {}) => {
  const offers = new Map()
  const primaryOffers = new Map()
  const selectionsByAtom = { CLIPBOARD: null, PRIMARY: null }
  const xSources = { CLIPBOARD: null, PRIMARY: null }
  let loading = null

  const now = () => state.time ?? Date.now()
  const atom = (name) => state.atoms.intern(name)
  const call = async (name, ...args) => Number(await Promise.resolve(host.call(name, ...args)))
  const has = (name) => typeof host.has === 'function' && host.has(name)

  const io_of = () => {
    if (io !== null) return Promise.resolve(io)
    if (loading === null) loading = load_shim().catch(the_null)
    return loading
  }

  const offers_for = (desc) => (desc.key === 'primary' ? primaryOffers : offers)
  const client_of_window = (window) => state.clients.find((client) => client.id === window?.owner) ?? null
  const current_for = (desc) => selectionsByAtom[desc.atom]

  const property = create_property_writer({ state, now, atom })

  const read = create_read_pump({
    io_of,
    on_complete: (request, data) => {
      const window = state.resources.get(request.requestor)
      const client = client_of_window(window)
      if (window === undefined || client === null) return
      property.write(window, client, request, data, request.target, 8)
    },
  })

  const supplier = create_supply_queue({
    io_of,
    call: (name, ...args) => Promise.resolve(host.call(name, ...args)).then(Number).catch(the_error),
    has,
  })

  const desc_for_selection = (selection) => {
    const name = typeof selection === 'number' ? state.atoms.name(selection) : selection
    return Object.values(DESCRIPTORS).find((desc) => desc.atom === name) ?? null
  }

  const fail = (window, client, request) => {
    property.fail(window, client, request)
    return window
  }

  const finish_empty = (desc, kind, token) => {
    if (kind === 'data') supplier.queue(token, EMPTY, desc.supplyKind)
    return null
  }

  const runs = create_x_run_pump({ state, selections, now, atom, on_finish: finish_run, on_empty: finish_empty })

  const create_source = async (desc, record, mimes) => {
    const source = await call(desc.sourceCommand, SEAT_ID, mimes.join('\n')).catch(the_error)
    if (!(source > 0)) {
      if (xSources[desc.atom] === record) xSources[desc.atom] = null
      return null
    }
    if (xSources[desc.atom] !== record) return null
    record.source = source
    record.mimes = mimes
    return record
  }

  const destroy_source = async (desc) => {
    const record = xSources[desc.atom]
    if (record === null) return null
    xSources[desc.atom] = null
    if (record.source > 0) await call(desc.destroyCommand, record.source).catch(the_error)
    return null
  }

  const begin_x_owner = async (desc, owner) => {
    await destroy_source(desc)
    const record = {
      selection: atom(desc.atom), owner: owner.owner, source: 0,
      mimes: [...DEFAULT_MIMES], deadline: now() + 500,
    }
    xSources[desc.atom] = record
    runs.start(desc, 'targets', atom('TARGETS'), null)
    return null
  }

  function finish_run(request, data) {
    if (request.kind === 'data') {
      supplier.queue(request.token, data ?? EMPTY, request.desc.supplyKind)
      return null
    }
    const desc = request.desc
    const record = xSources[desc.atom]
    if (record === null || record.source > 0) return null
    if (record.selection !== request.selection || record.owner !== request.owner) return null
    const found = data === null ? [] : mimes_from_bytes(data, request.little, state.atoms)
    const mimes = found.length > 0 ? found : [...DEFAULT_MIMES]
    return create_source(desc, record, mimes)
  }

  const x_owner = (desc) => {
    const selection = atom(desc.atom)
    const record = selections.get_owner(state, selection)
    if (record === null || record.owner === 0 || selections.is_local_owner(state, selection)) return null
    return record
  }

  const sync_one_x_owner = async (desc) => {
    const owner = x_owner(desc)
    if (owner === null) {
      await destroy_source(desc)
      return null
    }
    const current = xSources[desc.atom]
    if (current !== null && current.selection === atom(desc.atom) && current.owner === owner.owner) {
      if (current.source === 0 && now() > current.deadline) {
        await create_source(desc, current, [...DEFAULT_MIMES])
      }
      return null
    }
    return begin_x_owner(desc, owner)
  }

  const start_read = async (request, mime, desc) => {
    const selection = current_for(desc)
    if (selection === null) return fail(state.resources.get(request.requestor), client_of_window(state.resources.get(request.requestor)), request)
    const fd = Number(await Promise.resolve(host.call(desc.readCommand, selection.offer, mime)).catch(the_error))
    if (!(fd >= 0)) {
      const window = state.resources.get(request.requestor)
      fail(window, client_of_window(window), request)
      return null
    }
    await read.start(fd, request)
    return null
  }

  const serve_request = (request) => {
    const window = state.resources.get(request.requestor)
    const client = client_of_window(window)
    if (window === undefined || client === null) return null
    const desc = desc_for_selection(request.selection)
    const selection = desc === null ? null : current_for(desc)
    if (selection === null) return fail(window, client, request)
    const target = state.atoms.name(request.target)
    if (target === 'TARGETS') {
      property.write(window, client, request, targets_bytes(selection.mimes, client.little, state.atoms), atom('ATOM'), 32)
      return null
    }
    const mime = selection.mimes.find((candidate) => x_target_for(candidate) === target)
    if (mime === undefined) return fail(window, client, request)
    return start_read(request, mime, desc)
  }

  const on_selection_event = (desc, offer) => {
    const selection = atom(desc.atom)
    if (!(offer > 0)) {
      selectionsByAtom[desc.atom] = null
      offers_for(desc).clear()
      selections.clear_local_owner(state, selection, now())
      return null
    }
    const previous = selections.get_owner(state, selection)
    if (previous !== null && !selections.is_local_owner(state, selection)) {
      const previousClient = client_of_window(state.resources.get(previous.owner))
      if (previousClient !== null) {
        deliver_to_client(previousClient, selection_clear_event(previousClient.sequence & 0xffff, {
          time: now(), owner: previous.owner, selection,
        }, previousClient.little))
      }
    }
    const entry = offers_for(desc).get(offer)
    selectionsByAtom[desc.atom] = { offer, mimes: entry?.mimes ?? [...DEFAULT_MIMES] }
    selections.install_local_owner(state, selection, now(), local_event)
    return null
  }

  const local_event = (_state, bytes) => {
    const event = selections.decode_local_event(bytes)
    if (event === null) return null
    if (event.kind === 'clear') {
      const desc = desc_for_selection(event.selection)
      if (desc !== null) selectionsByAtom[desc.atom] = null
      return null
    }
    if (event.kind === 'notify') return event.property !== 0 ? null : runs.mark_failed(event.requestor, event.target)
    if (event.kind === 'request') return serve_request(event)
    return null
  }

  const on_send = (event, desc) => {
    const record = xSources[desc.atom]
    if (record === null || record.source !== event.a) {
      if (typeof foreign_send === 'function' && foreign_send(event) === true) return null
      return finish_empty(desc, 'data', event.b)
    }
    return runs.start(desc, 'data', atom(x_target_for(event.text)), event.b)
  }

  const offer_entry = (map, id) => {
    let offer = map.get(id)
    if (offer === undefined) {
      offer = { id, mimes: [], pending: '', done: false }
      map.set(id, offer)
    }
    return offer
  }

  const on_offer = (desc, event) => {
    append_mime_text(offer_entry(offers_for(desc), event.a), event.text)
    return null
  }

  const on_offer_done = (desc, event) => {
    const offer = offer_entry(offers_for(desc), event.a)
    flush_mime_text(offer)
    offer.done = true
    return null
  }

  const on_cancelled = (event) => {
    for (const desc of Object.values(DESCRIPTORS)) {
      const record = xSources[desc.atom]
      if (record !== null && record.source === event.a) xSources[desc.atom] = null
      const map = offers_for(desc)
      if (map.has(event.a)) map.delete(event.a)
      const selection = selectionsByAtom[desc.atom]
      if (selection !== null && selection.offer === event.a) {
        selectionsByAtom[desc.atom] = null
        selections.clear_local_owner(state, atom(desc.atom), now())
      }
    }
    return null
  }

  const handle = (event) => {
    const offerDesc = desc_for_event(event.type)
    if (offerDesc !== null) return on_offer(offerDesc, event)
    for (const desc of Object.values(DESCRIPTORS)) {
      if (event.type === desc.doneEvent) return on_offer_done(desc, event)
      if (event.type === desc.selectionEvent) return on_selection_event(desc, event.a)
      if (event.type === desc.sendEvent) return on_send(event, desc)
    }
    if (event.type === EVENT_TYPES.DATA_CANCELLED || event.type === EVENT_TYPES.PRIMARY_CANCELLED) {
      return on_cancelled(event)
    }
    return null
  }

  const sync = async () => {
    await read.pump()
    property.pump()
    await runs.pump()
    await supplier.pump()
    for (const desc of Object.values(DESCRIPTORS)) await sync_one_x_owner(desc)
  }

  const pump = async () => {
    const result = await call('data_pump').catch(the_error)
    if (has('primary_pump')) await call('primary_pump').catch(the_error)
    return result
  }

  const stop = async () => {
    await read.clear()
    supplier.clear()
    property.clear()
    runs.clear()
    for (const desc of Object.values(DESCRIPTORS)) await destroy_source(desc)
    offers.clear()
    primaryOffers.clear()
    selectionsByAtom.CLIPBOARD = null
    selectionsByAtom.PRIMARY = null
  }

  return {
    handle,
    sync,
    pump,
    stop,
    offers,
    primaryOffers,
    state_of: () => ({
      waylandSelection: selectionsByAtom.CLIPBOARD,
      waylandPrimarySelection: selectionsByAtom.PRIMARY,
      xSource: xSources.CLIPBOARD,
      xPrimarySource: xSources.PRIMARY,
    }),
  }
}
