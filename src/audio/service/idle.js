// idle — suspend-on-idle timer per endpoint and stream activity bookkeeping.

import {
  INVALID_INDEX,
  SUBSCRIPTION_EVENT_CHANGE,
  SUBSCRIPTION_EVENT_SINK,
  SUBSCRIPTION_EVENT_SOURCE,
} from '../pulse/constants.js'
import { emit_facility } from './events.js'

const the_error = (error) => error
const PULSE_RUNNING = 0
const PULSE_SUSPENDED = 2

const facility_of = (kind) => (kind === 'sink' ? SUBSCRIPTION_EVENT_SINK : SUBSCRIPTION_EVENT_SOURCE)

const endpoints = (state) => [
  ...[...state.sinks.values()].map((record) => ({ record, kind: 'sink' })),
  ...[...state.sources.values()]
    .filter((record) => record.monitor_of === INVALID_INDEX)
    .map((record) => ({ record, kind: 'source' })),
]

const endpoint_by_name = (state, name) => {
  const sink = [...state.sinks.values()].find((record) => record.name === name) ?? null
  if (sink !== null) return { record: sink, kind: 'sink' }
  const source = [...state.sources.values()]
    .find((record) => record.monitor_of === INVALID_INDEX && record.name === name) ?? null
  return source === null ? null : { record: source, kind: 'source' }
}

const busy = (state, record, kind) => {
  const map = kind === 'sink' ? state.sink_inputs : state.source_outputs
  const slot = kind === 'sink' ? 'sink' : 'source'
  for (const stream of map.values()) {
    if (stream[slot] === record.index) return true
    if (stream.target_name === record.name) return true
  }
  return false
}

const set_state = (service, record, kind, suspended) => {
  record.state = suspended ? PULSE_SUSPENDED : PULSE_RUNNING
  emit_facility(service.state, facility_of(kind), SUBSCRIPTION_EVENT_CHANGE, record.index)
}

export const set_endpoint_suspended = async (service, record, kind, suspended) => {
  const result = await Promise.resolve()
    .then(() => service.engine.suspend(record.engine_id, suspended === true))
    .catch(the_error)
  if (result instanceof Error) return result
  if (suspended === true) service.idle_suspended.add(record.index)
  else service.idle_suspended.delete(record.index)
  set_state(service, record, kind, suspended === true)
  return null
}

export const note_activity = async (service, name, now = service.now()) => {
  if (typeof name !== 'string' || name === '') return null
  const target = endpoint_by_name(service.state, name)
  if (target === null) return null
  service.idle_activity.set(target.record.index, now)
  if (!service.idle_suspended.has(target.record.index)) return null
  const resumed = await set_endpoint_suspended(service, target.record, target.kind, false)
  return resumed instanceof Error ? resumed : null
}

export const resume_endpoint = async (service, record, kind, now = service.now()) => {
  if (record === null || record === undefined) return null
  service.idle_activity.set(record.index, now)
  if (!service.idle_suspended.has(record.index)) return null
  return set_endpoint_suspended(service, record, kind, false)
}

export const suspend_idle = async (service, now = service.now()) => {
  const timeout = service.config?.suspend_timeout_ms ?? 0
  if (!Number.isInteger(timeout) || timeout <= 0) return 0
  let suspended = 0
  for (const { record, kind } of endpoints(service.state)) {
    if (service.idle_suspended.has(record.index)) continue
    const last = service.idle_activity.get(record.index) ?? service.created_at
    if (busy(service.state, record, kind)) {
      service.idle_activity.set(record.index, now)
      continue
    }
    if (now - last < timeout) continue
    const result = await set_endpoint_suspended(service, record, kind, true)
    if (!(result instanceof Error)) suspended += 1
  }
  return suspended
}
