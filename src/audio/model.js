import { attempt } from '../async.js'
import { INVALID_INDEX } from './pulse/constants.js'
import { cvolume_average_linear } from './pulse/sample.js'
import { plist_get_string } from './pulse/proplist.js'
import { client_name, find_sink, find_source } from './service/state.js'
const SPA_SINK_RUNNING = 3, SPA_SINK_IDLE = 2, SPA_SINK_SUSPENDED = 1, SPA_STREAM_SUSPENDED = 1, SPA_STREAM_RUNNING = 3
const SINK_NODE_BASE = 0, SOURCE_NODE_BASE = 1000, PLAYBACK_NODE_BASE = 2000, RECORD_NODE_BASE = 3000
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
const stream_description = (stream) =>
  plist_get_string(stream.proplist, 'media.name') ?? `${stream.direction}-${stream.channel}`
const stream_node = (state, stream, id, klass) => {
  const client = state.clients.get(stream.client) ?? null
  const target = stream.direction === 'playback' ? find_sink(state, stream.sink) : find_source(state, stream.source)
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
    levels: options.levels ?? null,
    devices,
    nodes,
    xruns: stats.xruns,
    stats: { ...stats },
  }
}
export const engine_diagnostics = async (service) => {
  const engine = service?.engine
  if (engine === null || engine === undefined || typeof engine.snapshot !== 'function') return {}
  const snapshot = await attempt(() => engine.snapshot())
  if (snapshot instanceof Error || snapshot === null || typeof snapshot !== 'object') return {}
  return {
    latency_us: Number.isFinite(Number(snapshot.latency_us)) ? Number(snapshot.latency_us) : undefined,
    realtime: snapshot.realtime === true,
    mlocked: snapshot.mlocked === true,
    resampled: Number.isFinite(Number(snapshot.resampled)) ? Number(snapshot.resampled) : 0,
    engine_xruns: Number.isFinite(Number(snapshot.xruns)) ? Number(snapshot.xruns) : 0,
  }
}
export const service_snapshot = async (service, options = {}) => {
  const reuse = options.reuse === true
  const cache = service.snapshot_cache ?? null
  const fresh_levels = !reuse && options.levels !== false
  const fresh_devices = !reuse && options.devices !== false
  const levels = fresh_levels
    ? (typeof service.engine.levels === 'function' ? await attempt(() => service.engine.levels()) : null)
    : (cache?.levels ?? null)
  const devices = fresh_devices
    ? (typeof service.engine.devices === 'function' ? await attempt(() => service.engine.devices()) : [])
    : (cache?.devices ?? [])
  const snapshot = snapshot_of(service.state, {
    levels: levels instanceof Error ? null : levels,
    devices: devices instanceof Error ? [] : devices,
  })
  if (fresh_levels || fresh_devices) {
    service.snapshot_cache = {
      levels: fresh_levels ? snapshot.levels : (cache?.levels ?? snapshot.levels),
      devices: fresh_devices ? snapshot.devices : (cache?.devices ?? snapshot.devices),
    }
  }
  return snapshot
}
