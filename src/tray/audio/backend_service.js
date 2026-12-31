import { noop, the_error } from '../../async.js'
import { create_control_client } from './service_socket.js'
import { service_socket_path } from './service_env.js'
import { node_target, port_direction, snapshot_of_response } from './service_snapshot.js'
import { normalize_levels } from './state.js'
export { service_socket_path } from './service_env.js'
// Every control request (snapshot, action or levels) uses the same 2 s reply
// timeout. Actions use an independent lane/connection when a snapshot is in
// flight so a stale snapshot timeout cannot delay or drop a mute action.
const DEFAULT_TIMEOUT_MS = 2000
const DEFAULT_RETRY_MS = 250
const MAX_RETRY_MS = 30_000
const nonempty = (value) => (typeof value === 'string' && value !== '' ? value : '')
const create_lane_state = () => ({ failures: 0, next_attempt: 0, last_error: null, opening: null })
export const create_service_backend = (options = {}) => {
  const path = nonempty(options.socket) || nonempty(options.path) || service_socket_path(options.env)
  const read = typeof options.now === 'function' ? options.now : Date.now
  const retry_ms = Number.isFinite(options.retry_ms) ? Math.max(1, options.retry_ms) : DEFAULT_RETRY_MS
  const max_retry_ms = Number.isFinite(options.max_retry_ms) ? Math.max(retry_ms, options.max_retry_ms) : MAX_RETRY_MS
  const timeout_ms = Number.isFinite(options.timeout_ms) ? options.timeout_ms : DEFAULT_TIMEOUT_MS
  let latest = null
  let latest_levels = undefined
  let pending_actions = 0
  let polling = null
  const lanes = { normal: create_lane_state(), action: create_lane_state() }
  const change_listeners = new Set()
  if (typeof options.on_change === 'function') change_listeners.add(options.on_change)
  const emit_change = (snapshot) => {
    for (const listener of [...change_listeners]) {
      try {
        listener(snapshot)
      } catch (error) {
        console.error('dominux audio: change listener failed', error?.message ?? error)
      }
    }
  }
  const adopt = (snapshot) => {
    if (snapshot === null) return
    latest = snapshot
    latest_levels = snapshot.levels
  }
  const client = create_control_client({
    path,
    connect: options.connect,
    timeout_ms,
    on_push: (message) => {
      const snapshot = snapshot_of_response(message)
      if (snapshot === null) return
      adopt(snapshot)
      emit_change(snapshot)
    },
  })
  const delay_of = (lane) => Math.min(max_retry_ms, retry_ms * 2 ** lane.failures)
  const fail_connect = (lane, error) => {
    const detail = error?.message ?? 'audio: service unavailable'
    const wrapped = new Error(
      detail.startsWith('audio: service unavailable') ? detail : `audio: service unavailable: ${detail}`,
    )
    lane.last_error = wrapped
    lane.next_attempt = read() + delay_of(lane)
    lane.failures += 1
    return wrapped
  }
  const unavailable = (lane) => new Error(
    lane.last_error === null ? 'audio: service unavailable' : lane.last_error.message,
  )
  const drop = async (lane, error) => {
    await client.close(lane === lanes.action ? 'action' : 'normal').catch(noop)
    lane.last_error = error
    lane.next_attempt = read() + delay_of(lane)
    lane.failures += 1
    return error
  }
  const open_lane = async (name) => {
    const lane = lanes[name]
    if (client.connected(name) === true) return null
    if (lane.opening !== null) return lane.opening
    if (read() < lane.next_attempt) return unavailable(lane)
    if (path === '') return fail_connect(lane, new Error('socket path is not configured'))
    const task = (async () => {
      const failure = await client.open(name).catch(the_error)
      if (failure instanceof Error) return fail_connect(lane, failure)
      lane.failures = 0
      lane.next_attempt = 0
      lane.last_error = null
      return null
    })()
    lane.opening = task
    const result = await task
    if (lane.opening === task) lane.opening = null
    return result
  }
  const open = () => open_lane('normal')
  const lane_for_request = (request_options = {}) => {
    if (request_options.lane === 'action' || request_options.lane === 'normal') return request_options.lane
    if (request_options.priority !== 'high') return 'normal'
    if (client.lane_for(request_options) === 'action') return 'action'
    const normal = lanes.normal
    if (read() < normal.next_attempt || (normal.last_error !== null && client.connected('normal') !== true)) {
      return 'action'
    }
    return 'normal'
  }
  const request = async (op, params, request_options = {}) => {
    const name = lane_for_request(request_options)
    const failure = await open_lane(name)
    if (failure instanceof Error) return failure
    const routed = { ...request_options, lane: name }
    const response = await client.request(op, params, routed).catch(the_error)
    if (response instanceof Error) return response.transport === true ? drop(lanes[name], response) : response
    adopt(snapshot_of_response(response))
    return response
  }
  const poll = async () => {
    if (polling !== null) return polling
    // A periodic snapshot must not starve or queue behind a user action; skip it
    // while an action is in flight and rely on the next tick / push update.
    if (pending_actions > 0) return latest
    const task = (async () => {
      const response = await request('snapshot', undefined, { priority: 'normal', coalesce: true })
      if (response instanceof Error) return response
      const snapshot = snapshot_of_response(response)
      if (snapshot === null) return new Error('audio: invalid snapshot response')
      adopt(snapshot)
      return snapshot
    })()
    const wrapped = task.finally(() => {
      if (polling === wrapped) polling = null
    })
    polling = wrapped
    return wrapped
  }
  const reconcile = async () => client.connected('normal') === true ? null : open()
  const readLevels = async () => {
    if (latest_levels !== undefined) return latest_levels
    if (client.connected('normal') !== true) return null
    const response = await request('levels')
    if (response instanceof Error) return response
    const levels = normalize_levels(response.levels)
    latest_levels = levels
    return levels
  }
  const find_node = (id) => latest === null ? null : latest.nodes.find((node) => node.id === Number(id)) ?? null
  const target_of = (id) => {
    const node = find_node(id)
    if (node === null) return new Error(`audio: no such node: ${id}`)
    const target = node_target(node)
    return target === null ? new Error(`audio: unsupported node: ${id}`) : target
  }
  const action = async (op, params) => {
    pending_actions += 1
    try {
      const response = await request(op, params, { priority: 'high' })
      return response instanceof Error ? response : null
    } finally {
      pending_actions -= 1
    }
  }
  const with_target = async (id, op, fields) => {
    const target = target_of(id)
    return target instanceof Error ? target : action(op, { ...target, ...fields })
  }
  const set_default = async (name, source) => action('set_default', { name: name ?? null, source: source === true })
  const set_volume = (id, linear) => with_target(id, 'set_volume', { linear })
  const set_mute = (id, mute) => with_target(id, 'set_mute', { mute: mute === true })
  const set_profile = async (id, profile) => action('set_profile', { id: Number(id), profile: Number(profile) })
  const set_port = async (id, index) => {
    const device = latest === null ? null : latest.devices.find((entry) => entry.id === Number(id)) ?? null
    if (device === null) return new Error(`audio: no such device: ${id}`)
    const direction = port_direction(device, index)
    if (direction === null) return new Error(`audio: no such port: ${index}`)
    return action('set_port', { id: Number(id), direction, port: Number(index) })
  }
  const close = async () => {
    const failure = await client.close().catch(the_error)
    latest = null
    latest_levels = undefined
    for (const lane of [lanes.normal, lanes.action]) {
      lane.failures = 0
      lane.next_attempt = 0
      lane.last_error = null
      lane.opening = null
    }
    return failure instanceof Error ? failure : null
  }
  return {
    name: 'audio',
    open,
    poll,
    reconcile,
    close,
    on_change(listener) {
      if (typeof listener !== 'function') return noop
      change_listeners.add(listener)
      return () => change_listeners.delete(listener)
    },
    readLevels,
    set_default,
    set_volume,
    set_mute,
    set_profile,
    set_port,
  }
}
