// modules — dynamic module-null-sink / module-null-source lifecycle in server state.

import {
  CHANNEL_POSITION_FRONT_LEFT,
  CHANNEL_POSITION_FRONT_RIGHT,
  CHANNEL_POSITION_MONO,
  INVALID_INDEX,
  SAMPLE_FLOAT32LE,
  SAMPLE_S16LE,
  SAMPLE_S32LE,
  SUBSCRIPTION_EVENT_CHANGE,
  SUBSCRIPTION_EVENT_MODULE,
  SUBSCRIPTION_EVENT_NEW,
  SUBSCRIPTION_EVENT_REMOVE,
  SUBSCRIPTION_EVENT_SERVER,
  SUBSCRIPTION_EVENT_SINK,
  SUBSCRIPTION_EVENT_SOURCE,
} from '../pulse/constants.js'
import { emit_facility } from './events.js'
import {
  add_module_state,
  add_sink_state,
  add_source_state,
  remove_sink_state,
  remove_source_state,
  set_default_name,
} from './state.js'

const the_error = (error) => error
const SUPPORTED = Object.freeze({
  'module-null-sink': 'sink',
  'module-null-source': 'source',
})
const FORMATS = Object.freeze({
  s16le: SAMPLE_S16LE,
  float32le: SAMPLE_FLOAT32LE,
  s32le: SAMPLE_S32LE,
})

const channel_map_for = (channels) => ({
  channels,
  positions: channels === 1
    ? [CHANNEL_POSITION_MONO]
    : Array.from({ length: channels }, (_, index) =>
        index % 2 === 0 ? CHANNEL_POSITION_FRONT_LEFT : CHANNEL_POSITION_FRONT_RIGHT),
})

const parse_args = (argument) => {
  const tokens = typeof argument === 'string' && argument.trim() !== '' ? argument.trim().split(/\s+/) : []
  const values = {}
  for (const token of tokens) {
    const cut = token.indexOf('=')
    if (cut <= 0) continue
    values[token.slice(0, cut)] = token.slice(cut + 1).replace(/^['"]|['"]$/g, '')
  }
  const rate = values.rate === undefined ? 48000 : Number(values.rate)
  if (!Number.isInteger(rate) || rate < 8000 || rate > 192000) return new Error('audio: invalid null module rate')
  const channels = values.channels === undefined ? 2 : Number(values.channels)
  if (!Number.isInteger(channels) || channels < 1 || channels > 8) return new Error('audio: invalid null module channels')
  const format = values.format === undefined ? SAMPLE_S16LE : (FORMATS[values.format.toLowerCase()] ?? null)
  if (format === null) return new Error('audio: invalid null module format')
  return { values, rate, channels, format }
}

const unique_name = (state, kind, wanted) => {
  const base = wanted !== undefined && wanted !== '' ? wanted : (kind === 'sink' ? 'null-sink' : 'null-source')
  const taken = new Set([...state.sinks.values(), ...state.sources.values()].map((entry) => entry.name))
  if (!taken.has(base)) return base
  for (let suffix = 2; suffix < 10000; suffix += 1) {
    const candidate = `${base}-${suffix}`
    if (!taken.has(candidate)) return candidate
  }
  return `${base}-${Date.now()}`
}

const module_endpoint = (state, index) => {
  for (const map of [state.sinks, state.sources]) {
    for (const record of map.values()) {
      if (record.module === index && record.monitor_of === INVALID_INDEX) return record
    }
  }
  return null
}

const endpoint_request = (kind, name, args, module_index) => ({
  name,
  description: name === 'null-sink' ? 'Null Output' : name === 'null-source' ? 'Null Input' : name,
  driver: 'module-null-sink',
  kind,
  module: module_index,
  sample_spec: { format: args.format, channels: args.channels, rate: args.rate },
  channel_map: channel_map_for(args.channels),
  volume: 1,
  mute: false,
  latency: 0,
  state: 3,
  device: INVALID_INDEX,
  ports: [],
  active_port: null,
})

export const load_null_module = async (service, name, argument) => {
  const kind = SUPPORTED[name] ?? null
  if (kind === null) return new Error(`audio: unsupported module: ${name}`)
  if (typeof service.engine.add_endpoint !== 'function') {
    return new Error('audio: engine does not support null modules')
  }
  const args = parse_args(argument)
  if (args instanceof Error) return args
  const wanted = kind === 'sink' ? args.values.sink_name : args.values.source_name
  const endpoint_name = unique_name(service.state, kind, wanted)
  const module = add_module_state(service.state, name, argument ?? '')
  module.n_used = 1
  const request = endpoint_request(kind, endpoint_name, args, module.index)
  const created = await Promise.resolve()
    .then(() => service.engine.add_endpoint(kind, request))
    .catch(the_error)
  if (created instanceof Error) {
    service.state.modules.delete(module.index)
    return created
  }
  const record = kind === 'sink'
    ? add_sink_state(service.state, { ...request, id: created.id, name: endpoint_name })
    : add_source_state(service.state, { ...request, id: created.id, name: endpoint_name })
  emit_facility(service.state, SUBSCRIPTION_EVENT_MODULE, SUBSCRIPTION_EVENT_NEW, module.index)
  const facility = kind === 'sink' ? SUBSCRIPTION_EVENT_SINK : SUBSCRIPTION_EVENT_SOURCE
  emit_facility(service.state, facility, SUBSCRIPTION_EVENT_NEW, record.index)
  if (kind === 'sink' && record.monitor_source !== INVALID_INDEX) {
    emit_facility(service.state, SUBSCRIPTION_EVENT_SOURCE, SUBSCRIPTION_EVENT_NEW, record.monitor_source)
  }
  service.state_dirty = true
  return { module, record }
}

const restore_default = async (service, kind) => {
  const map = kind === 'sink' ? service.state.sinks : service.state.sources
  const lowered = [...map.values()].find((entry) => entry.monitor_of === INVALID_INDEX) ?? null
  const name = lowered?.name ?? null
  const result = await Promise.resolve()
    .then(() => service.engine.set_default(name, kind === 'source'))
    .catch(the_error)
  if (!(result instanceof Error)) {
    set_default_name(service.state, name, kind === 'source')
    emit_facility(service.state, SUBSCRIPTION_EVENT_SERVER, SUBSCRIPTION_EVENT_CHANGE, 0)
  }
  return null
}

export const unload_null_module = async (service, index) => {
  const module = service.state.modules.get(index) ?? null
  if (module === null) return new Error('audio: module not found')
  if (!Object.hasOwn(SUPPORTED, module.name)) return new Error('audio: module cannot be unloaded')
  const record = module_endpoint(service.state, index)
  if (record === null) return new Error('audio: module endpoint not found')
  if (typeof service.engine.remove_endpoint === 'function') {
    const result = await Promise.resolve()
      .then(() => service.engine.remove_endpoint(record.engine_id))
      .catch(the_error)
    if (result instanceof Error) return result
  }
  const kind = record.kind === 'source' ? 'source' : 'sink'
  const monitor_index = kind === 'sink' ? record.monitor_source : INVALID_INDEX
  if (kind === 'sink') remove_sink_state(service.state, record.index)
  else remove_source_state(service.state, record.index)
  service.state.modules.delete(index)
  const facility = kind === 'sink' ? SUBSCRIPTION_EVENT_SINK : SUBSCRIPTION_EVENT_SOURCE
  emit_facility(service.state, facility, SUBSCRIPTION_EVENT_REMOVE, record.index)
  if (monitor_index !== INVALID_INDEX) {
    emit_facility(service.state, SUBSCRIPTION_EVENT_SOURCE, SUBSCRIPTION_EVENT_REMOVE, monitor_index)
  }
  emit_facility(service.state, SUBSCRIPTION_EVENT_MODULE, SUBSCRIPTION_EVENT_REMOVE, index)
  await restore_default(service, kind)
  service.state_dirty = true
  return { module, record }
}
