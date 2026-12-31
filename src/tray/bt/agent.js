import { noop } from '../../async.js'
import {
  AGENT_CAPABILITY,
  AGENT_IFACE,
  AGENT_MANAGER_IFACE,
  AGENT_MANAGER_PATH,
  AGENT_PATH,
  AGENT_REJECTED,
  call,
  UI_TIMEOUT_MS,
  UNKNOWN_METHOD,
} from './bluez.js'
const ALREADY_EXISTS = 'org.bluez.Error.AlreadyExists'
const already_registered = (value) => value instanceof Error && value.name === ALREADY_EXISTS
let serial = 0
const next_id = () => {
  serial += 1
  return serial
}
const make_prompt = (message, id, fields) => ({
  id,
  path: String(message.body?.[0] ?? ''),
  member: message.member,
  submit: true,
  ...fields,
})
const PIN = { kind: 'secret', name: 'pin', label: 'PIN' }
const PASSKEY = { kind: 'secret', name: 'passkey', label: 'Passkey' }
const PROMPT_MAKERS = {
  RequestPinCode: (message, id) =>
    make_prompt(message, id, { ...PIN, detail: 'Enter the PIN shown on the device', value: '' }),
  RequestPasskey: (message, id) =>
    make_prompt(message, id, { ...PASSKEY, detail: 'Enter the passkey shown on the device', value: '' }),
  RequestConfirmation: (message, id) =>
    make_prompt(message, id, {
      kind: 'input',
      name: 'confirm',
      label: 'Confirm passkey',
      detail: `Does ${message.body?.[1] ?? ''} match the device?`,
      value: String(message.body?.[1] ?? ''),
    }),
  AuthorizeService: (message, id) =>
    make_prompt(message, id, {
      kind: 'input',
      name: 'confirm',
      label: 'Authorize service',
      detail: String(message.body?.[1] ?? ''),
      value: 'yes',
    }),
  DisplayPinCode: (message, id) =>
    make_prompt(message, id, {
      ...PIN,
      detail: 'Enter this PIN on the device',
      value: String(message.body?.[1] ?? ''),
      submit: false,
    }),
  DisplayPasskey: (message, id) =>
    make_prompt(message, id, {
      ...PASSKEY,
      detail: 'Enter this passkey on the device',
      value: String(message.body?.[1] ?? ''),
      submit: false,
    }),
}
const DISPLAY_MAKERS = { DisplayPinCode: PROMPT_MAKERS.DisplayPinCode, DisplayPasskey: PROMPT_MAKERS.DisplayPasskey }
const value_of = (member, value) => {
  if (member === 'RequestPinCode') return typeof value === 'string' && value !== '' ? value : null
  if (member === 'RequestPasskey') {
    const parsed = Number(value)
    return Number.isInteger(parsed) && parsed >= 0 && parsed <= 999999 ? parsed : null
  }
  return true
}
const signature_of = (member) => member === 'RequestPinCode' ? 's' : member === 'RequestPasskey' ? 'u' : ''
export const create_agent = ({ bus, on_prompt = noop } = {}) => {
  const pending = []
  let current = null
  let off = null
  const send = (fields) => Promise.resolve(bus.send(fields)).catch(noop)
  const reply = (message, signature = '', body = []) =>
    send({ type: 'method_return', destination: message.sender, replySerial: message.serial, signature, body })
  const error_message = (message, name, reason) =>
    send({
      type: 'error',
      destination: message.sender,
      replySerial: message.serial,
      errorName: name,
      signature: 's',
      body: [reason],
    })
  const reject_message = (message, reason) => error_message(message, AGENT_REJECTED, reason)
  const advance = () => {
    current = pending[0] ?? null
    on_prompt(current === null ? null : current.prompt)
  }
  const request = (message, make) => {
    pending.push({ message, prompt: make(message, next_id()) })
    advance()
  }
  const display = (message, make) => {
    reply(message)
    if (pending.length === 0) on_prompt(make(message, next_id()))
  }
  const answer = (value) => {
    if (current === null) return false
    const resolved = value_of(current.prompt.member, value)
    if (resolved === null) return false
    const signature = signature_of(current.prompt.member)
    pending.shift()
    reply(current.message, signature, signature === '' ? [] : [resolved])
    advance()
    return true
  }
  const reject = (reason = 'Cancelled') => {
    if (current === null) return false
    reject_message(pending.shift().message, reason)
    advance()
    return true
  }
  const release = () => {
    while (pending.length > 0) reject_message(pending.shift().message, 'Agent released')
    current = null
    on_prompt(null)
  }
  const handle = (message) => {
    if (PROMPT_MAKERS[message.member] !== undefined && DISPLAY_MAKERS[message.member] === undefined) {
      request(message, PROMPT_MAKERS[message.member])
      return undefined
    }
    if (DISPLAY_MAKERS[message.member] !== undefined) {
      display(message, DISPLAY_MAKERS[message.member])
      return undefined
    }
    if (message.member === 'Cancel') {
      reject('Cancelled')
      return reply(message)
    }
    if (message.member === 'Release') {
      release()
      return reply(message)
    }
    return error_message(message, UNKNOWN_METHOD, `${message.member} is not served`)
  }
  const attach = () => {
    if (off !== null) return true
    if (typeof bus?.on !== 'function' || typeof bus?.send !== 'function') return false
    try {
      off = bus.on({ type: 'method_call', path: AGENT_PATH, interface: AGENT_IFACE }, handle)
    } catch {
      off = null
    }
    return off !== null
  }
  const register = async (manager_path = AGENT_MANAGER_PATH) => {
    if (!attach()) return new Error('Bluetooth service: this bus cannot serve an agent object')
    const registered = await call(bus, manager_path, AGENT_MANAGER_IFACE, 'RegisterAgent', 'os', [
      AGENT_PATH,
      AGENT_CAPABILITY,
    ], UI_TIMEOUT_MS)
    if (registered instanceof Error && !already_registered(registered)) return registered
    const defaulted = await call(bus, manager_path, AGENT_MANAGER_IFACE, 'RequestDefaultAgent', 'o', [
      AGENT_PATH,
    ], UI_TIMEOUT_MS)
    if (defaulted instanceof Error && !already_registered(defaulted)) return defaulted
    return defaulted instanceof Error ? [] : defaulted
  }
  return Object.freeze({ register, handle, answer, reject })
}
