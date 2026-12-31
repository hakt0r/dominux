import { clamp_percent, volume_of } from './scale.js'
import { default_sink, default_source, patch_state } from './state.js'
const fail = (message) => new Error(message)
const node_by_id = (state, id) => state.nodes.find((node) => node.id === id) ?? null
const device_by_id = (state, id) => state.devices.find((device) => device.id === id) ?? null
const default_node = (state, target) => (target === 'source' ? default_source(state) : default_sink(state))
const stream_action = (state, parsed) => {
  const node = node_by_id(state, parsed.id)
  if (node === null || node.stream !== true) return fail(`no such stream: ${parsed.id}`)
  if (parsed.kind === 'stream-mute') {
    const mute = !node.mute
    return {
      type: 'mute',
      target: `mute:${node.id}`,
      node: node.id,
      desired: { mute },
      patch: { type: 'mute', id: node.id, mute },
      call: (client) => client.set_mute(node.id, mute),
    }
  }
  const percent = clamp_percent(parsed.percent)
  return {
    type: 'volume',
    target: `volume:${node.id}`,
    node: node.id,
    coalesce: `volume:${node.id}`,
    desired: { percent },
    patch: { type: 'volume', id: node.id, volume: volume_of(percent), percent },
    call: (client) => client.set_volume(node.id, volume_of(percent)),
  }
}
const device_volume = (state, parsed) => {
  const node = default_node(state, parsed.target)
  if (node === null) return fail(`no default ${parsed.target}`)
  const percent = clamp_percent(parsed.percent)
  return {
    type: 'volume',
    target: `volume:${node.id}`,
    node: node.id,
    coalesce: `volume:${node.id}`,
    desired: { percent },
    patch: { type: 'volume', id: node.id, volume: volume_of(percent), percent },
    call: (client) => client.set_volume(node.id, volume_of(percent)),
  }
}
const toggle_mute = (state, parsed) => {
  const node = default_node(state, parsed.target)
  if (node === null) return fail(`no default ${parsed.target}`)
  const mute = !node.mute
  return {
    type: 'mute',
    target: `mute:${node.id}`,
    node: node.id,
    desired: { mute },
    patch: { type: 'mute', id: node.id, mute },
    call: (client) => client.set_mute(node.id, mute),
  }
}
const select_default = (state, parsed) => {
  const source = parsed.kind === 'source'
  const kind = source ? 'source' : 'sink'
  const node = node_by_id(state, parsed.id)
  if (node === null || node.kind !== kind) return fail(`no such ${kind}: ${parsed.id}`)
  return {
    type: 'default',
    target: `default:${kind}`,
    default_kind: kind,
    node: node.id,
    desired: { name: node.name },
    patch: { type: 'default', target: kind, name: node.name },
    call: (client) => client.set_default(node.name, source),
  }
}
const profile_action = (state, parsed) => {
  const device = device_by_id(state, parsed.device)
  if (device === null) return fail(`no such device: ${parsed.device}`)
  if (!device.profiles.some((entry) => entry.index === parsed.profile)) {
    return fail(`no such profile: ${parsed.profile}`)
  }
  return {
    type: 'profile',
    target: `profile:${device.id}`,
    device: device.id,
    desired: { profile: parsed.profile },
    patch: { type: 'profile', device: device.id, profile: parsed.profile },
    call: (client) => client.set_profile(device.id, parsed.profile),
  }
}
const port_action = (state, parsed) => {
  const device = device_by_id(state, parsed.device)
  if (device === null) return fail(`no such device: ${parsed.device}`)
  const port = device.ports.find((entry) => entry.index === parsed.index) ?? null
  if (port === null) return fail(`no such port: ${parsed.index}`)
  return {
    type: 'port',
    target: `port:${device.id}`,
    device: device.id,
    desired: { index: port.index },
    patch: { type: 'port', device: device.id, direction: port.direction, index: port.index },
    call: (client) => client.set_port(device.id, port.index),
  }
}
const PLANNERS = {
  sink: select_default,
  source: select_default,
  mute: toggle_mute,
  'volume-set': device_volume,
  'stream-mute': stream_action,
  'stream-volume-set': stream_action,
  profile: profile_action,
  port: port_action,
}
// Plan a parsed action against the current view state. Returns either an Error
// with the user-facing message or a descriptor whose optimistic patch can be
// applied synchronously before the backend call starts.
export const plan_action = (parsed, state) => {
  const planner = PLANNERS[parsed.kind]
  return planner === undefined ? fail(`unknown action: ${parsed.kind}`) : planner(state, parsed)
}
// Compatibility helper for callers that still want a one-shot perform.
export const perform = async (parsed, state, client) => {
  const plan = plan_action(parsed, state)
  if (plan instanceof Error) return { state, error: plan }
  const error = await Promise.resolve().then(() => plan.call(client)).catch((reason) =>
    reason instanceof Error ? reason : new Error(String(reason))
  )
  if (error instanceof Error) return { state, error }
  return { state: patch_state(state, plan.patch), error: null }
}
