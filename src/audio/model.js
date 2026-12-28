// model — tray/CLI compatible snapshot derived from Pulse server state.

import { INVALID_INDEX } from './pulse/constants.js'
import { cvolume_average_linear } from './pulse/sample.js'
import { plist_get_string } from './pulse/proplist.js'
import {
  client_name,
  find_sink,
  find_source,
} from './service/state.js'

const the_error = (error) => error
const SPA_SINK_RUNNING = 3
const SPA_SINK_IDLE = 2
const SPA_SINK_SUSPENDED = 1
const SPA_STREAM_SUSPENDED = 1
const SPA_STREAM_RUNNING = 3
const SINK_NODE_BASE = 0
const SOURCE_NODE_BASE = 1000
const PLAYBACK_NODE_BASE = 2000
const RECORD_NODE_BASE = 3000

const spa_state = (pulse_state) => {
  if (pulse_state === 0) return SPA_SINK_RUNNING
  if (pulse_state === 1) return SPA_SINK_IDLE
  return SPA_SINK_SUSPENDED
}

const normalize_device = (raw) => ({
  id: Number.isInteger(raw?.id) ? raw.id : 0,
  name: String(raw?.name ?? ''),
  description: String(raw?.description ?? ''),
  class: String(raw?.class ?? 'Audio/Device'),
  formFactor: String(raw?.formFactor ?? raw?.form_factor ?? 'speaker'),
  profile: Number.isInteger(raw?.profile) ? raw.profile : 0,
  profiles: Array.isArray(raw?.profiles) ? raw.profiles.map((entry) => ({ ...entry })) : [],
  ports: Array.isArray(raw?.ports) ? raw.ports.map((entry) => ({ ...entry })) : [],
})

const endpoint_node = (endpoint, id, klass) => ({
  id,
  name: endpoint.name,
  description: endpoint.description,
  class: klass,
  app: '',
  media: '',
  volume: cvolume_average_linear(endpoint.volume),
  mute: endpoint.mute === true,
  channels: endpoint.sample_spec.channels,
  state: spa_state(endpoint.state),
  device: endpoint.device,
})

const stream_description = (stream) => {
  const media = plist_get_string(stream.proplist, 'media.name')
  return media ?? `${stream.direction}-${stream.channel}`
}

const stream_node = (state, stream, id, klass) => {
  const client = state.clients.get(stream.client) ?? null
  const target = stream.direction === 'playback'
    ? find_sink(state, stream.sink)
    : find_source(state, stream.source)
  return {
    id,
    name: stream_description(stream),
    description: stream_description(stream),
    class: klass,
    app: client_name(client) ?? plist_get_string(stream.proplist, 'application.name') ?? '',
    media: plist_get_string(stream.proplist, 'media.name') ?? '',
    volume: cvolume_average_linear(stream.cvolume),
    mute: stream.mute === true,
    channels: stream.sample_spec.channels,
    state: stream.corked ? SPA_STREAM_SUSPENDED : SPA_STREAM_RUNNING,
    device: target?.device ?? 0,
  }
}

export const snapshot_of = (state, options = {}) => {
  const devices = Array.isArray(options.devices) ? options.devices.map(normalize_device) : []
  const levels = options.levels ?? null
  const nodes = []
  for (const sink of state.sinks.values()) {
    nodes.push(endpoint_node(sink, SINK_NODE_BASE + sink.index, 'Audio/Sink'))
  }
  for (const source of state.sources.values()) {
    if (source.monitor_of !== INVALID_INDEX) continue
    nodes.push(endpoint_node(source, SOURCE_NODE_BASE + source.index, 'Audio/Source'))
  }
  for (const stream of state.sink_inputs.values()) {
    nodes.push(stream_node(state, stream, PLAYBACK_NODE_BASE + stream.index, 'Stream/Output/Audio'))
  }
  for (const stream of state.source_outputs.values()) {
    nodes.push(stream_node(state, stream, RECORD_NODE_BASE + stream.index, 'Stream/Input/Audio'))
  }
  const stats = state.stats ?? { xruns: 0, underruns: 0, overflows: 0 }
  return {
    sink: state.server.default_sink ?? '',
    source: state.server.default_source ?? '',
    levels,
    devices,
    nodes,
    xruns: stats.xruns,
    stats: { ...stats },
  }
}

export const engine_diagnostics = async (service) => {
  const engine = service?.engine
  if (engine === null || engine === undefined || typeof engine.snapshot !== 'function') return {}
  const snapshot = await Promise.resolve().then(() => engine.snapshot()).catch(the_error)
  if (snapshot instanceof Error || snapshot === null || typeof snapshot !== 'object') return {}
  return {
    latency_us: Number.isFinite(Number(snapshot.latency_us)) ? Number(snapshot.latency_us) : undefined,
    realtime: snapshot.realtime === true,
    mlocked: snapshot.mlocked === true,
    resampled: Number.isFinite(Number(snapshot.resampled)) ? Number(snapshot.resampled) : 0,
    engine_xruns: Number.isFinite(Number(snapshot.xruns)) ? Number(snapshot.xruns) : 0,
  }
}

export const service_snapshot = async (service) => {
  const levels = typeof service.engine.levels === 'function'
    ? await Promise.resolve().then(() => service.engine.levels()).catch(the_error)
    : null
  const devices = typeof service.engine.devices === 'function'
    ? await Promise.resolve().then(() => service.engine.devices()).catch(the_error)
    : []
  return snapshot_of(service.state, {
    levels: levels instanceof Error ? null : levels,
    devices: devices instanceof Error ? [] : devices,
  })
}
