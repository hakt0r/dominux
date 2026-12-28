// devices — reconcile service state with the engine's device/endpoint snapshot.

import {
  INVALID_INDEX,
  SUBSCRIPTION_EVENT_CARD,
  SUBSCRIPTION_EVENT_CHANGE,
  SUBSCRIPTION_EVENT_NEW,
  SUBSCRIPTION_EVENT_REMOVE,
  SUBSCRIPTION_EVENT_SINK,
  SUBSCRIPTION_EVENT_SOURCE,
} from '../pulse/constants.js'
import { attach_cards, sync_cards } from './cards.js'
import { emit_facility } from './events.js'
import {
  add_sink_state,
  add_source_state,
  remove_sink_state,
  remove_source_state,
} from './state.js'

const the_error = (error) => error

const call_engine = async (engine, name) => {
  if (engine === null || engine === undefined || typeof engine[name] !== 'function') return []
  const value = await Promise.resolve().then(() => engine[name]()).catch(the_error)
  return value instanceof Error ? [] : (Array.isArray(value) ? value : [])
}

const endpoint_fields = (record, endpoint) => {
  record.engine_id = endpoint.id
  record.device = endpoint.device ?? record.device
  record.name = endpoint.name ?? record.name
  record.description = endpoint.description ?? record.description
  record.latency = Number.isInteger(endpoint.latency) ? endpoint.latency : record.latency
  record.driver = endpoint.driver ?? record.driver
  return record
}

const real_sources = (state) =>
  [...state.sources.values()].filter((entry) => entry.monitor_of === INVALID_INDEX)

const sync_sink_list = (state, endpoints) => {
  const by_name = new Map([...state.sinks.values()].map((record) => [record.name, record]))
  const wanted = new Set()
  const added = []
  const removed = []
  for (const endpoint of endpoints) {
    const existing = by_name.get(endpoint.name) ?? null
    wanted.add(endpoint.name)
    if (existing !== null) {
      endpoint_fields(existing, endpoint)
      continue
    }
    added.push(add_sink_state(state, endpoint))
  }
  for (const record of [...state.sinks.values()]) {
    if (wanted.has(record.name)) continue
    const gone = remove_sink_state(state, record.index)
    if (gone !== null) removed.push(gone)
  }
  return { added, removed }
}

const sync_source_list = (state, endpoints) => {
  const existing_map = new Map(real_sources(state).map((record) => [record.name, record]))
  const wanted = new Set()
  const added = []
  const removed = []
  for (const endpoint of endpoints) {
    const existing = existing_map.get(endpoint.name) ?? null
    wanted.add(endpoint.name)
    if (existing !== null) {
      endpoint_fields(existing, endpoint)
      continue
    }
    added.push(add_source_state(state, endpoint))
  }
  for (const record of [...real_sources(state)]) {
    if (wanted.has(record.name)) continue
    const gone = remove_source_state(state, record.index)
    if (gone !== null) removed.push(gone)
  }
  return { added, removed }
}

const restore_defaults = (state) => {
  const sink_present = [...state.sinks.values()].some((entry) => entry.name === state.server.default_sink)
  if (!sink_present) state.server.default_sink = [...state.sinks.values()][0]?.name ?? null
  const source_present = real_sources(state).some((entry) => entry.name === state.server.default_source)
  if (!source_present) state.server.default_source = real_sources(state)[0]?.name ?? null
}

const emit_changes = (state, changes) => {
  for (const card of changes.cards.added) emit_facility(state, SUBSCRIPTION_EVENT_CARD, SUBSCRIPTION_EVENT_NEW, card.index)
  for (const card of changes.cards.changed) emit_facility(state, SUBSCRIPTION_EVENT_CARD, SUBSCRIPTION_EVENT_CHANGE, card.index)
  for (const card of changes.cards.removed) emit_facility(state, SUBSCRIPTION_EVENT_CARD, SUBSCRIPTION_EVENT_REMOVE, card.index)
  for (const record of changes.sinks.added) emit_facility(state, SUBSCRIPTION_EVENT_SINK, SUBSCRIPTION_EVENT_NEW, record.index)
  for (const record of changes.sinks.removed) emit_facility(state, SUBSCRIPTION_EVENT_SINK, SUBSCRIPTION_EVENT_REMOVE, record.index)
  for (const record of changes.sources.added) emit_facility(state, SUBSCRIPTION_EVENT_SOURCE, SUBSCRIPTION_EVENT_NEW, record.index)
  for (const record of changes.sources.removed) emit_facility(state, SUBSCRIPTION_EVENT_SOURCE, SUBSCRIPTION_EVENT_REMOVE, record.index)
}

export const sync_engine_state = async (service) => {
  const sinks = await call_engine(service.engine, 'sinks')
  const sources = await call_engine(service.engine, 'sources')
  const devices = await call_engine(service.engine, 'devices')
  const cards = sync_cards(service.state, devices)
  const sink_changes = sync_sink_list(service.state, sinks)
  const source_changes = sync_source_list(service.state, sources)
  attach_cards(service.state)
  restore_defaults(service.state)
  const changes = { cards, sinks: sink_changes, sources: source_changes }
  emit_changes(service.state, changes)
  if (sink_changes.added.length > 0 || sink_changes.removed.length > 0 ||
    source_changes.added.length > 0 || source_changes.removed.length > 0) {
    service.state_dirty = true
  }
  return changes
}

export const rescan_engine = async (service) => {
  if (typeof service.engine.rescan === 'function') {
    await Promise.resolve().then(() => service.engine.rescan()).catch(the_error)
  }
  return sync_engine_state(service)
}
