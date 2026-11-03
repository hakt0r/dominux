// perform — turn a parsed action into one backend call and the optimistic
// state the menu shows before the graph echoes the change back.

import { adjusted_percent, clamp_percent, volume_of } from './scale.js'
import { default_sink, default_source } from './state.js'

const failed = (state, message) => ({ state, error: new Error(message) })

const with_node = (state, id, patch) => ({
  ...state,
  nodes: state.nodes.map((node) => (node.id === id ? { ...node, ...patch } : node)),
})

const with_volume = (state, id, percent) => {
  const next = clamp_percent(percent)
  return with_node(state, id, { volume: volume_of(next), percent: next })
}

const with_profile = (state, id, profile) => ({
  ...state,
  devices: state.devices.map((device) => (device.id === id ? { ...device, profile } : device)),
})

const route_is_active = (entry, port) =>
  entry.direction === port.direction ? entry.index === port.index : entry.active

const with_port = (state, id, port) => ({
  ...state,
  devices: state.devices.map((device) => {
    if (device.id !== id) return device
    const ports = device.ports.map((entry) => ({ ...entry, active: route_is_active(entry, port) }))
    return { ...device, ports }
  }),
})

const node_by_id = (state, id) => state.nodes.find((node) => node.id === id) ?? null
const device_by_id = (state, id) => state.devices.find((device) => device.id === id) ?? null

const select_default = async (state, client, id, source) => {
  const kind = source ? 'source' : 'sink'
  const node = node_by_id(state, id)
  if (node === null || node.kind !== kind) return failed(state, `no such ${kind}: ${id}`)
  const error = await client.set_default(node.name, source)
  return error === null ? { state: { ...state, [kind]: node.name }, error } : { state, error }
}

const toggle_mute = async (state, client, target) => {
  const node = target === 'source' ? default_source(state) : default_sink(state)
  if (node === null) return failed(state, `no default ${target}`)
  const mute = !node.mute
  const error = await client.set_mute(node.id, mute)
  return error === null ? { state: with_node(state, node.id, { mute }), error } : { state, error }
}

const set_volume = async (state, client, node, percent) => {
  const next = clamp_percent(percent)
  const error = await client.set_volume(node.id, volume_of(next))
  return error === null ? { state: with_volume(state, node.id, next), error } : { state, error }
}

const device_volume = async (state, client, parsed) => {
  const node = parsed.target === 'source' ? default_source(state) : default_sink(state)
  if (node === null) return failed(state, `no default ${parsed.target}`)
  const percent = parsed.kind === 'volume-set' ? parsed.percent : adjusted_percent(node.volume, parsed.delta)
  return set_volume(state, client, node, percent)
}

const stream_action = async (state, client, parsed) => {
  const node = node_by_id(state, parsed.id)
  if (node === null || node.stream !== true) return failed(state, `no such stream: ${parsed.id}`)
  if (parsed.kind === 'stream-mute') {
    const mute = !node.mute
    const error = await client.set_mute(node.id, mute)
    return error === null ? { state: with_node(state, node.id, { mute }), error } : { state, error }
  }
  const percent = parsed.kind === 'stream-volume-set'
    ? parsed.percent
    : adjusted_percent(node.volume, parsed.delta)
  return set_volume(state, client, node, percent)
}

const profile_action = async (state, client, parsed) => {
  const device = device_by_id(state, parsed.device)
  if (device === null) return failed(state, `no such device: ${parsed.device}`)
  const profile = device.profiles.find((entry) => entry.index === parsed.profile) ?? null
  if (profile === null) return failed(state, `no such profile: ${parsed.profile}`)
  const error = await client.set_profile(device.id, profile.index)
  return error === null ? { state: with_profile(state, device.id, profile.index), error } : { state, error }
}

const port_action = async (state, client, parsed) => {
  const device = device_by_id(state, parsed.device)
  if (device === null) return failed(state, `no such device: ${parsed.device}`)
  const port = device.ports.find((entry) => entry.index === parsed.index) ?? null
  if (port === null) return failed(state, `no such port: ${parsed.index}`)
  const error = await client.set_port(device.id, port.index)
  return error === null ? { state: with_port(state, device.id, port), error } : { state, error }
}

export const perform = async (parsed, state, client) => {
  switch (parsed.kind) {
    case 'sink':
      return select_default(state, client, parsed.id, false)
    case 'source':
      return select_default(state, client, parsed.id, true)
    case 'mute':
      return toggle_mute(state, client, parsed.target)
    case 'volume':
    case 'volume-set':
      return device_volume(state, client, parsed)
    case 'stream-mute':
    case 'stream-volume':
    case 'stream-volume-set':
      return stream_action(state, client, parsed)
    case 'profile':
      return profile_action(state, client, parsed)
    case 'port':
      return port_action(state, client, parsed)
    default:
      return failed(state, `unknown action: ${parsed.kind}`)
  }
}
