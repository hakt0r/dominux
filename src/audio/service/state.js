// state — server-wide Pulse object model and deterministic index allocation.

import { VERSION } from '../../version.js'
import {
  CHANNEL_POSITION_FRONT_LEFT,
  CHANNEL_POSITION_FRONT_RIGHT,
  INVALID_INDEX,
  SAMPLE_S16LE,
  VOLUME_NORM,
} from '../pulse/constants.js'
import { random_server_cookie } from '../pulse/auth.js'
import { create_proplist, plist_get_string, plist_set } from '../pulse/proplist.js'
import { linear_to_cvolume, uniform_cvolume } from '../pulse/sample.js'
import { attach_cards, install_cards } from './cards.js'

const SUSPENDED_SPA = 1
const IDLE_SPA = 2
const RUNNING_SPA = 3
const PULSE_RUNNING = 0
const PULSE_IDLE = 1
const PULSE_SUSPENDED = 2
const VOLUME_STEPS = VOLUME_NORM + 1
const DEFAULT_RATE = 48000
const DEFAULT_CHANNELS = 2
const DEFAULT_SOCKET_DRIVER = 'protocol-native.c'
const MODULE_NAME = 'module-native-protocol-unix'

const the_error = (error) => error
const nonempty = (value) => (typeof value === 'string' && value !== '' ? value : '')
const default_random = (count) => {
  const bytes = new Uint8Array(count)
  globalThis.crypto.getRandomValues(bytes)
  return bytes
}
const clone_spec = (spec) => ({ format: spec.format, channels: spec.channels, rate: spec.rate })
const clone_map = (map) => ({ channels: map.channels, positions: [...map.positions] })
const stereo_map = () => ({
  channels: DEFAULT_CHANNELS,
  positions: [CHANNEL_POSITION_FRONT_LEFT, CHANNEL_POSITION_FRONT_RIGHT],
})
const default_spec = (rate) => ({ format: SAMPLE_S16LE, channels: DEFAULT_CHANNELS, rate })

const pulse_state = (spa_state) => {
  if (spa_state === SUSPENDED_SPA) return PULSE_SUSPENDED
  if (spa_state === IDLE_SPA) return PULSE_IDLE
  return PULSE_RUNNING
}

const endpoint_properties = (endpoint, kind) =>
  create_proplist([
    ['device.description', endpoint.description ?? endpoint.name ?? ''],
    ['device.api', 'alsa'],
    ['device.class', 'sound'],
    ['media.class', kind],
  ])

const endpoint_record = (state, endpoint, index) => {
  const kind = endpoint.kind ?? 'sink'
  const spec = clone_spec(endpoint.sample_spec ?? default_spec(state.server.default_sample_spec.rate))
  const map = clone_map(endpoint.channel_map ?? stereo_map())
  const channels = spec.channels
  const volume = linear_to_cvolume(channels, endpoint.volume ?? 1)
  return {
    index,
    name: endpoint.name,
    description: endpoint.description ?? endpoint.name,
    engine_id: endpoint.id,
    sample_spec: spec,
    channel_map: map,
    module: Number.isInteger(endpoint.module) ? endpoint.module : INVALID_INDEX,
    volume: volume instanceof Error ? uniform_cvolume(channels, VOLUME_NORM) : volume,
    mute: endpoint.mute === true,
    monitor_of: INVALID_INDEX,
    monitor_of_name: null,
    monitor_source: INVALID_INDEX,
    monitor_source_name: null,
    latency: Number.isInteger(endpoint.latency) ? endpoint.latency : 0,
    requested_latency: 0,
    driver: endpoint.driver ?? 'dominux-audio',
    flags: 0,
    proplist: endpoint_properties(endpoint, kind),
    base_volume: VOLUME_NORM,
    state: pulse_state(endpoint.state),
    n_volume_steps: VOLUME_STEPS,
    card: INVALID_INDEX,
    ports: (endpoint.ports ?? []).map((port) => ({ ...port })),
    active_port: endpoint.active_port ?? null,
    device: endpoint.device ?? 10,
    kind,
  }
}

const monitor_record = (state, sink, index) => {
  const description = `Monitor of ${sink.description}`
  return {
    index,
    name: `${sink.name}.monitor`,
    description,
    engine_id: sink.engine_id,
    sample_spec: clone_spec(sink.sample_spec),
    channel_map: clone_map(sink.channel_map),
    module: INVALID_INDEX,
    volume: uniform_cvolume(sink.sample_spec.channels, VOLUME_NORM),
    mute: false,
    monitor_of: sink.index,
    monitor_of_name: sink.name,
    monitor_source: INVALID_INDEX,
    monitor_source_name: null,
    latency: sink.latency,
    requested_latency: 0,
    driver: sink.driver,
    flags: 0,
    proplist: create_proplist([
      ['device.description', description],
      ['device.class', 'monitor'],
      ['media.class', 'Audio/Source'],
    ]),
    base_volume: VOLUME_NORM,
    state: sink.state,
    n_volume_steps: VOLUME_STEPS,
    card: INVALID_INDEX,
    ports: [],
    active_port: null,
    device: sink.device,
    kind: 'monitor',
  }
}

const add_monitor_state = (state, sink) => {
  const monitor_index = state.next.source
  state.next.source += 1
  const monitor = monitor_record(state, sink, monitor_index)
  state.sources.set(monitor_index, monitor)
  sink.monitor_source = monitor_index
  sink.monitor_source_name = monitor.name
  return monitor
}

export const add_sink_state = (state, endpoint) => {
  const index = state.next.sink
  state.next.sink += 1
  const record = endpoint_record(state, { ...endpoint, kind: 'sink' }, index)
  state.sinks.set(index, record)
  add_monitor_state(state, record)
  return record
}

export const add_source_state = (state, endpoint) => {
  const index = state.next.source
  state.next.source += 1
  const record = endpoint_record(state, { ...endpoint, kind: 'source' }, index)
  record.monitor_of = endpoint.monitor_of ?? INVALID_INDEX
  record.monitor_of_name = endpoint.monitor_of_name ?? null
  state.sources.set(index, record)
  return record
}

export const remove_sink_state = (state, index) => {
  const record = state.sinks.get(index) ?? null
  if (record === null) return null
  state.sinks.delete(index)
  if (record.monitor_source !== INVALID_INDEX) state.sources.delete(record.monitor_source)
  const monitor = [...state.sources.values()].find((entry) => entry.monitor_of === index) ?? null
  if (monitor !== null) state.sources.delete(monitor.index)
  if (state.server.default_sink === record.name) state.server.default_sink = null
  return record
}

export const remove_source_state = (state, index) => {
  const record = state.sources.get(index) ?? null
  if (record === null) return null
  state.sources.delete(index)
  if (state.server.default_source === record.name) state.server.default_source = null
  return record
}

const install_endpoints = (state, sinks, sources) => {
  const sink_records = sinks.map((endpoint) => {
    const index = state.next.sink
    state.next.sink += 1
    const record = endpoint_record(state, { ...endpoint, kind: 'sink' }, index)
    state.sinks.set(index, record)
    return record
  })
  for (const endpoint of sources) add_source_state(state, endpoint)
  for (const record of sink_records) add_monitor_state(state, record)
  state.server.default_sink = state.server.default_sink ?? sink_records[0]?.name ?? null
  state.server.default_source = state.server.default_source ?? first_real_source(state)?.name ?? null
}

const first_real_source = (state) => {
  for (const source of state.sources.values()) {
    if (source.monitor_of === INVALID_INDEX) return source
  }
  return null
}

export const module_record = (index, name, argument) => ({
  index,
  name,
  argument,
  n_used: 0,
  proplist: create_proplist([
    ['module.author', 'dominux'],
    ['module.version', VERSION],
    ['module.description', 'dominux sound server native protocol'],
  ]),
})

export const add_module_state = (state, name, argument) => {
  const index = state.next.module
  state.next.module += 1
  const record = module_record(index, name, argument)
  state.modules.set(index, record)
  return record
}

const server_cookie = (options) => {
  if (Number.isInteger(options.server_cookie) && options.server_cookie >= 0 && options.server_cookie <= 0xffffffff) {
    return options.server_cookie
  }
  const random = typeof options.random === 'function' ? options.random : default_random
  return random_server_cookie(random)
}

const server_record = (options, config) => {
  const env = options.env ?? {}
  const rate = config?.sample_rate ?? DEFAULT_RATE
  const cookie = server_cookie(options)
  if (cookie instanceof Error) return cookie
  return {
    name: options.server_name ?? 'dominux',
    version: options.server_version ?? VERSION,
    user: options.user ?? (nonempty(env.USER) || 'user'),
    host: options.host ?? (nonempty(env.HOSTNAME) || 'localhost'),
    cookie,
    default_sample_spec: default_spec(rate),
    default_channel_map: stereo_map(),
    default_sink: options.default_sink ?? null,
    default_source: options.default_source ?? null,
  }
}

export const create_server_state = (options = {}) => {
  const config = options.config ?? {}
  const server = server_record(options, config)
  if (server instanceof Error) return server
  const state = {
    server,
    clients: new Map(),
    sinks: new Map(),
    sources: new Map(),
    sink_inputs: new Map(),
    source_outputs: new Map(),
    cards: new Map(),
    modules: new Map(),
    next: {
      client: 0,
      sink: 0,
      source: 0,
      sink_input: 0,
      source_output: 0,
      module: 0,
      card: 0,
    },
    config,
    engine: options.engine ?? null,
    stats: { xruns: 0, underruns: 0, overflows: 0 },
  }
  const module = module_record(0, MODULE_NAME, '')
  state.modules.set(module.index, module)
  state.next.module = 1
  install_cards(state, options.devices ?? [])
  install_endpoints(state, options.sinks ?? [], options.sources ?? [])
  attach_cards(state)
  return state
}

const call_engine = async (engine, name, ...args) => {
  if (engine === null || engine === undefined || typeof engine[name] !== 'function') {
    return name === 'sinks' || name === 'sources' || name === 'devices' ? [] : null
  }
  return Promise.resolve().then(() => engine[name](...args)).catch(the_error)
}

export const create_state_for_engine = async (engine, options = {}) => {
  const sinks = await call_engine(engine, 'sinks')
  if (sinks instanceof Error) return sinks
  const sources = await call_engine(engine, 'sources')
  if (sources instanceof Error) return sources
  const devices = await call_engine(engine, 'devices')
  if (devices instanceof Error) return devices
  return create_server_state({ ...options, engine, sinks, sources, devices })
}

export const add_client = (state, options = {}) => {
  const index = state.next.client
  state.next.client += 1
  const proplist = options.proplist instanceof Map ? new Map(options.proplist) : create_proplist([])
  if (typeof options.name === 'string' && options.name !== '' && !proplist.has('application.name')) {
    plist_set(proplist, 'application.name', options.name)
  }
  const client = {
    index,
    proplist,
    module: 0,
    driver: DEFAULT_SOCKET_DRIVER,
    subscription_mask: 0,
    session: options.session ?? null,
    peer_uid: options.peer_uid ?? null,
  }
  state.clients.set(index, client)
  return client
}

export const remove_client = (state, index) => {
  const client = state.clients.get(index) ?? null
  if (client !== null) state.clients.delete(index)
  return client
}

export const update_client_name = (client, fields = {}) => {
  if (client === null || client === undefined) return new Error('audio: client not found')
  if (fields.proplist instanceof Map) {
    client.proplist = new Map(fields.proplist)
  }
  if (typeof fields.application_name === 'string' && fields.application_name !== '') {
    plist_set(client.proplist, 'application.name', fields.application_name)
  }
  return client
}

export const client_name = (client) => {
  if (client === null || client === undefined) return null
  return plist_get_string(client.proplist, 'application.name')
}

export const find_client = (state, index) => state.clients.get(index) ?? null

export const find_sink = (state, index) => state.sinks.get(index) ?? null
export const find_source = (state, index) => state.sources.get(index) ?? null

export const find_sink_by_name = (state, name) =>
  [...state.sinks.values()].find((sink) => sink.name === name) ?? null

export const find_source_by_name = (state, name) =>
  [...state.sources.values()].find((source) => source.name === name) ?? null

export const default_sink = (state) =>
  state.server.default_sink === null ? null : find_sink_by_name(state, state.server.default_sink)

export const default_source = (state) =>
  state.server.default_source === null ? null : find_source_by_name(state, state.server.default_source)

export const set_default_name = (state, name, source) => {
  if (source === true) state.server.default_source = name
  else state.server.default_sink = name
}

export const find_sink_input = (state, index) => state.sink_inputs.get(index) ?? null
export const find_source_output = (state, index) => state.source_outputs.get(index) ?? null

export const add_sink_input = (state, fields) => {
  const index = state.next.sink_input
  state.next.sink_input += 1
  const record = { index, ...fields }
  state.sink_inputs.set(index, record)
  return record
}

export const add_source_output = (state, fields) => {
  const index = state.next.source_output
  state.next.source_output += 1
  const record = { index, ...fields }
  state.source_outputs.set(index, record)
  return record
}

export const remove_sink_input = (state, index) => {
  const record = state.sink_inputs.get(index) ?? null
  if (record !== null) state.sink_inputs.delete(index)
  return record
}

export const remove_source_output = (state, index) => {
  const record = state.source_outputs.get(index) ?? null
  if (record !== null) state.source_outputs.delete(index)
  return record
}




