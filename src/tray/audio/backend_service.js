// backend_service — client for the builtin audio control socket. The worker
// answers JSON lines over <runtime>/audio/control; this adapter speaks the same
// backend interface as backend_pipewire.js and reconnects with backoff.

import { create_control_client } from './service_socket.js'
import { service_socket_path } from './service_env.js'
import { node_target, port_direction, snapshot_of_response } from './service_snapshot.js'
import { normalize_levels } from './state.js'

export { service_socket_path } from './service_env.js'

const DEFAULT_TIMEOUT_MS = 2000
const DEFAULT_RETRY_MS = 250
const MAX_RETRY_MS = 30_000
const the_error = (error) => error
const noop = () => {}
const nonempty = (value) => (typeof value === 'string' && value !== '' ? value : '')

export const create_service_backend = (options = {}) => {
  const path = nonempty(options.socket) || nonempty(options.path) || service_socket_path(options.env)
  const read = typeof options.now === 'function' ? options.now : Date.now
  const retry_ms = Number.isFinite(options.retry_ms) ? Math.max(1, options.retry_ms) : DEFAULT_RETRY_MS
  const max_retry_ms = Number.isFinite(options.max_retry_ms)
    ? Math.max(retry_ms, options.max_retry_ms)
    : MAX_RETRY_MS
  const timeout_ms = Number.isFinite(options.timeout_ms) ? options.timeout_ms : DEFAULT_TIMEOUT_MS
  let latest = null
  let latest_levels = undefined
  let failures = 0
  let next_attempt = 0
  let last_error = null

  const adopt = (snapshot) => {
    if (snapshot === null) return
    latest = snapshot
    latest_levels = snapshot.levels
  }

  const client = create_control_client({
    path,
    connect: options.connect,
    timeout_ms,
    on_push: (message) => adopt(snapshot_of_response(message)),
  })

  const delay_of = () => Math.min(max_retry_ms, retry_ms * 2 ** failures)

  const fail_connect = (error) => {
    const detail = error?.message ?? 'audio: service unavailable'
    const message = detail.startsWith('audio: service unavailable') ? detail : `audio: service unavailable: ${detail}`
    const wrapped = new Error(message)
    last_error = wrapped
    next_attempt = read() + delay_of()
    failures += 1
    return wrapped
  }

  const unavailable = () => new Error(last_error === null ? 'audio: service unavailable' : last_error.message)

  const drop = async (error) => {
    await client.close().catch(noop)
    last_error = error
    next_attempt = read() + delay_of()
    failures += 1
    return error
  }

  const open = async () => {
    if (client.connected() === true) return null
    if (read() < next_attempt) return unavailable()
    if (path === '') return fail_connect(new Error('socket path is not configured'))
    const failure = await client.open().catch(the_error)
    if (failure instanceof Error) return fail_connect(failure)
    failures = 0
    next_attempt = 0
    last_error = null
    return null
  }

  const request = async (op, params) => {
    const failure = await open()
    if (failure instanceof Error) return failure
    const response = await client.request(op, params).catch(the_error)
    if (response instanceof Error) return response.transport === true ? drop(response) : response
    adopt(snapshot_of_response(response))
    return response
  }

  const poll = async () => {
    const response = await request('snapshot')
    if (response instanceof Error) return response
    const snapshot = snapshot_of_response(response)
    if (snapshot === null) return new Error('audio: invalid snapshot response')
    adopt(snapshot)
    return snapshot
  }

  const reconcile = async () => {
    if (client.connected() === true) return null
    return open()
  }

  const readLevels = async () => {
    if (latest_levels !== undefined) return latest_levels
    if (client.connected() !== true) return null
    const response = await request('levels')
    if (response instanceof Error) return response
    const levels = normalize_levels(response.levels)
    latest_levels = levels
    return levels
  }

  const find_node = (id) => {
    if (latest === null) return null
    return latest.nodes.find((node) => node.id === Number(id)) ?? null
  }

  const target_of = (id) => {
    const node = find_node(id)
    if (node === null) return new Error(`audio: no such node: ${id}`)
    const target = node_target(node)
    return target === null ? new Error(`audio: unsupported node: ${id}`) : target
  }

  const action = async (op, params) => {
    const response = await request(op, params)
    return response instanceof Error ? response : null
  }

  const set_default = async (name, source) =>
    action('set_default', { name: name ?? null, source: source === true })

  const set_volume = async (id, linear) => {
    const target = target_of(id)
    if (target instanceof Error) return target
    return action('set_volume', { ...target, linear })
  }

  const set_mute = async (id, mute) => {
    const target = target_of(id)
    if (target instanceof Error) return target
    return action('set_mute', { ...target, mute: mute === true })
  }

  const set_profile = async (id, profile) =>
    action('set_profile', { id: Number(id), profile: Number(profile) })

  const set_port = async (id, index) => {
    const device = latest === null
      ? null
      : latest.devices.find((entry) => entry.id === Number(id)) ?? null
    if (device === null) return new Error(`audio: no such device: ${id}`)
    const direction = port_direction(device, index)
    if (direction === null) return new Error(`audio: no such port: ${index}`)
    return action('set_port', { id: Number(id), direction, port: Number(index) })
  }

  const close = async () => {
    const failure = await client.close().catch(the_error)
    latest = null
    latest_levels = undefined
    failures = 0
    next_attempt = 0
    last_error = null
    return failure instanceof Error ? failure : null
  }

  return {
    name: 'audio',
    open,
    poll,
    reconcile,
    close,
    readLevels,
    set_default,
    set_volume,
    set_mute,
    set_profile,
    set_port,
  }
}
