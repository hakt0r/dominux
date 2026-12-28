import { validate_object_path } from '../dbus/validate.js'
import { AGENT_IFACE, bluez_error, ERROR } from './dbus/names.js'
import { attempt, noop } from '../async.js'
const AGENT_CAPABILITIES = Object.freeze({
  DisplayOnly: 0,
  DisplayYesNo: 1,
  KeyboardOnly: 2,
  NoInputNoOutput: 3,
  KeyboardDisplay: 4,
})
const normalize_capability = (value) => {
  if (value == null || value === '') return 'KeyboardDisplay'
  return typeof value === 'string' && Object.hasOwn(AGENT_CAPABILITIES, value) ? value : null
}
export const capability_io = (capability) => AGENT_CAPABILITIES[capability] ?? AGENT_CAPABILITIES.KeyboardDisplay
const normalize_call_error = (error) =>
  error.name === ERROR.NoReply || error.name === 'timeout' ? bluez_error('Canceled', 'agent did not respond') : error
export const create_agent_bridge = ({ bus, now = Date.now, timeout_ms = 30000, on_remove = noop } = {}) => {
  const agents = new Map()
  let default_agent = null
  let sequence = 0
  const update = (sender, agent) => {
    agents.set(sender, agent)
    if (default_agent !== null && agents.get(default_agent.owner) !== default_agent) default_agent = null
  }
  const remove = (sender, agent, reason) => {
    agents.delete(sender)
    if (default_agent === agent) default_agent = null
    on_remove(agent, reason)
  }
  const register = (sender, path, capability) => {
    const normalized = normalize_capability(capability)
    if (normalized === null) return bluez_error('InvalidArguments', `unknown agent capability ${capability}`)
    if (typeof path !== 'string' || validate_object_path(path) instanceof Error) {
      return bluez_error('InvalidArguments', `invalid agent path ${path}`)
    }
    if (agents.has(sender)) return bluez_error('AlreadyExists', 'an agent is already registered for this client')
    update(sender, {
      owner: sender,
      path,
      capability: normalized,
      io_capability: AGENT_CAPABILITIES[normalized],
      registered_at: now(),
      sequence: ++sequence,
    })
    return null
  }
  const unregister = (sender, path) => {
    const agent = agents.get(sender)
    if (agent === undefined || agent.path !== path) return bluez_error('DoesNotExist', `unknown agent ${path}`)
    remove(sender, agent, 'unregister')
    return null
  }
  const request_default = (sender, path) => {
    const agent = agents.get(sender)
    if (agent === undefined || agent.path !== path) return bluez_error('DoesNotExist', `unknown agent ${path}`)
    default_agent = agent
    return null
  }
  const call = async (agent, member, signature = '', body = [], options = {}) => {
    if (agent == null) return bluez_error('DoesNotExist', 'no agent registered')
    if (typeof bus?.call !== 'function') return bluez_error('NotSupported', 'bus cannot call agents')
    const request = {
      destination: agent.owner,
      path: agent.path,
      interface: AGENT_IFACE,
      member,
      signature,
      body,
      timeout: options.timeout_ms ?? timeout_ms,
    }
    const reply = await attempt(() => bus.call(request))
    return reply instanceof Error ? normalize_call_error(reply) : reply
  }
  const cancel = (agent) => {
    if (agent == null) return Promise.resolve(null)
    const pending = call(agent, 'Cancel', '', [], { timeout_ms: 1000 })
    Promise.resolve(pending).catch(noop)
    return pending
  }
  const disconnect = (sender) => {
    const agent = agents.get(sender)
    if (agent === undefined) return null
    remove(sender, agent, 'disconnect')
    return agent
  }
  return {
    register,
    unregister,
    request_default,
    select: (sender) => agents.get(sender) ?? default_agent ?? null,
    call,
    cancel,
    disconnect,
    default_agent: () => default_agent,
    get: (sender) => agents.get(sender) ?? null,
    list: () => [...agents.values()],
  }
}
