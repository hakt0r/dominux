import { attempt } from '../async.js'
import { INVALID_INDEX, SUBSCRIPTION_EVENT_CARD, SUBSCRIPTION_EVENT_CHANGE, SUBSCRIPTION_EVENT_NEW,
  SUBSCRIPTION_EVENT_REMOVE, SUBSCRIPTION_EVENT_SINK, SUBSCRIPTION_EVENT_SOURCE, } from '../pulse/constants.js'
import { attach_cards, sync_cards } from './cards.js'
import { emit_facility } from './events.js'
import { add_sink_state, add_source_state, remove_sink_state, remove_source_state } from './state.js'
const call_engine = async (engine, name) => {
  if (engine === null || engine === undefined || typeof engine[name] !== 'function') return []
  const value = await attempt(() => engine[name]())
  return value instanceof Error ? [] : (Array.isArray(value) ? value : []) }
const endpoint_fields = (record, endpoint) => { record.engine_id = endpoint.id
  record.device = endpoint.device ?? record.device
  record.name = endpoint.name ?? record.name
  record.description = endpoint.description ?? record.description
  record.latency = Number.isInteger(endpoint.latency) ? endpoint.latency : record.latency
  record.driver = endpoint.driver ?? record.driver
  return record }
const real_sources = (state) => [...state.sources.values()].filter((entry) => entry.monitor_of === INVALID_INDEX)
const sync_list = (state, endpoints, existing_list, add, remove) => {
  const by_name = new Map(existing_list(state).map((record) => [record.name, record]))
  const wanted = new Set()
  const added = []
  const removed = []
  for (const endpoint of endpoints) { const existing = by_name.get(endpoint.name) ?? null
    wanted.add(endpoint.name)
    if (existing !== null) { endpoint_fields(existing, endpoint); continue }
    added.push(add(state, endpoint)) }
  for (const record of [...existing_list(state)]) { if (wanted.has(record.name)) continue
    const gone = remove(state, record.index)
    if (gone !== null) removed.push(gone) }
  return { added, removed } }
const sink_records = (state) => [...state.sinks.values()]
const sync_sink_list = (state, endpoints) => sync_list(state, endpoints, sink_records, add_sink_state, remove_sink_state)
const sync_source_list = (state, endpoints) => sync_list(state, endpoints, real_sources, add_source_state, remove_source_state)
const restore_defaults = (state) => { const sinks = [...state.sinks.values()]
  if (!sinks.some((entry) => entry.name === state.server.default_sink)) {
    state.server.default_sink = sinks[0]?.name ?? null }
  const sources = real_sources(state)
  if (!sources.some((entry) => entry.name === state.server.default_source)) {
    state.server.default_source = sources[0]?.name ?? null } }
const emit_changes = (state, changes) => {
  for (const card of changes.cards.added) emit_facility(state, SUBSCRIPTION_EVENT_CARD, SUBSCRIPTION_EVENT_NEW, card.index)
  for (const card of changes.cards.changed) emit_facility(state, SUBSCRIPTION_EVENT_CARD, SUBSCRIPTION_EVENT_CHANGE, card.index)
  for (const card of changes.cards.removed) emit_facility(state, SUBSCRIPTION_EVENT_CARD, SUBSCRIPTION_EVENT_REMOVE, card.index)
  for (const record of changes.sinks.added) emit_facility(state, SUBSCRIPTION_EVENT_SINK, SUBSCRIPTION_EVENT_NEW, record.index)
  for (const record of changes.sinks.removed) emit_facility(state, SUBSCRIPTION_EVENT_SINK, SUBSCRIPTION_EVENT_REMOVE, record.index)
  for (const record of changes.sources.added) emit_facility(state, SUBSCRIPTION_EVENT_SOURCE, SUBSCRIPTION_EVENT_NEW, record.index)
  for (const record of changes.sources.removed) emit_facility(state, SUBSCRIPTION_EVENT_SOURCE, SUBSCRIPTION_EVENT_REMOVE, record.index)
}
export const sync_engine_state = async (service) => { const sinks = await call_engine(service.engine, 'sinks')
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
    source_changes.added.length > 0 || source_changes.removed.length > 0) { service.state_dirty = true }
  return changes }
export const rescan_engine = async (service) => {
  if (typeof service.engine.rescan === 'function') await attempt(() => service.engine.rescan())
  return sync_engine_state(service) }
