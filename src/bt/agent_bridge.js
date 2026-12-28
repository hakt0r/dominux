import { validate_object_path } from '../dbus/validate.js'
import { AGENT_IFACE, ERROR, bluez_error } from './dbus/names.js'

const the_error = (error) => error
const noop = () => {}

export const AGENT_CAPABILITIES = Object.freeze({
  DisplayOnly: 0,
  DisplayYesNo: 1,
  KeyboardOnly: 2,
  NoInputNoOutput: 3,
  KeyboardDisplay: 4,
})

export const normalize_capability = (value) => {
  if (value === undefined || value === null || value === '') return 'KeyboardDisplay'
  return typeof value === 'string' && Object.hasOwn(AGENT_CAPABILITIES, value) ? value : null
}

export const capability_io = (capability) => AGENT_CAPABILITIES[capability] ?? AGENT_CAPABILITIES.KeyboardDisplay

const normalize_call_error = (error) => {
  if (error.name === ERROR.NoReply || error.name === 'timeout') {
    return bluez_error('Canceled', 'agent did not respond')
  }
  return error
}

export const create_agent_bridge = ({
  bus,
  now = Date.now,
  timeout_ms = 30000,
  on_remove = noop,
} = {}) => {
  const agents = new Map()
  let default_agent = null
  let sequence = 0

  const register = (sender, path, capability) => {
    const normalized = normalize_capability(capability)
    if (normalized === null) return bluez_error('InvalidArguments', `unknown agent capability ${capability}`)
    if (typeof path !== 'string' || validate_object_path(path) instanceof Error) {
      return bluez_error('InvalidArguments', `invalid agent path ${path}`)
    }
    if (agents.has(sender)) return bluez_error('AlreadyExists', 'an agent is already registered for this client')
    const agent = {
      owner: sender,
      path,
      capability: normalized,
      io_capability: AGENT_CAPABILITIES[normalized],
      registered_at: now(),
      sequence: ++sequence,
    }
    agents.set(sender, agent)
    return null
  }

  const unregister = (sender, path) => {
    const agent = agents.get(sender)
    if (agent === undefined || agent.path !== path) return bluez_error('DoesNotExist', `unknown agent ${path}`)
    agents.delete(sender)
    if (default_agent === agent) default_agent = null
    on_remove(agent, 'unregister')
    return null
  }

  const request_default = (sender, path) => {
    const agent = agents.get(sender)
    if (agent === undefined || agent.path !== path) return bluez_error('DoesNotExist', `unknown agent ${path}`)
    default_agent = agent
    return null
  }

  const select = (sender) => agents.get(sender) ?? default_agent ?? null

  const call = async (agent, member, signature = '', body = [], options = {}) => {
    if (agent === null || agent === undefined) return bluez_error('DoesNotExist', 'no agent registered')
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
    const reply = await Promise.resolve().then(() => bus.call(request)).catch(the_error)
    return reply instanceof Error ? normalize_call_error(reply) : reply
  }

  const cancel = (agent) => {
    if (agent === null || agent === undefined) return Promise.resolve(null)
    const pending = call(agent, 'Cancel', '', [], { timeout_ms: 1000 })
    Promise.resolve(pending).catch(noop)
    return pending
  }

  const disconnect = (sender) => {
    const agent = agents.get(sender)
    if (agent === undefined) return null
    agents.delete(sender)
    if (default_agent === agent) default_agent = null
    on_remove(agent, 'disconnect')
    return agent
  }

  return {
    register,
    unregister,
    request_default,
    select,
    call,
    cancel,
    disconnect,
    default_agent: () => default_agent,
    get: (sender) => agents.get(sender) ?? null,
    list: () => [...agents.values()],
  }
}
