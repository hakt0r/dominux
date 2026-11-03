// agent — org.bluez.Agent1 served over the tray's own bus connection. The bus
// can answer method calls (`on` + `send`), so no object-name registration is
// needed: BlueZ registers this object path against our unique bus name.

import {
  AGENT_CAPABILITY, AGENT_IFACE, AGENT_MANAGER_IFACE, AGENT_MANAGER_PATH, AGENT_PATH, AGENT_REJECTED,
  UNKNOWN_METHOD, call,
} from './bluez.js'

const the_noop = () => {}

let serial = 0

const next_id = () => {
  serial += 1
  return serial
}

export const create_agent = ({ bus, on_prompt = the_noop } = {}) => {
  const pending = []
  let current = null
  let off = null

  const send = (fields) => Promise.resolve(bus.send(fields)).catch(the_noop)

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

  const prompt = (message, fields) => ({
    id: next_id(),
    path: String(message.body?.[0] ?? ''),
    member: message.member,
    submit: true,
    ...fields,
  })

  const pin_prompt = (message) =>
    prompt(message, {
      kind: 'secret', name: 'pin', label: 'PIN', detail: 'Enter the PIN shown on the device', value: '',
    })

  const passkey_prompt = (message) =>
    prompt(message, {
      kind: 'secret', name: 'passkey', label: 'Passkey', detail: 'Enter the passkey shown on the device', value: '',
    })

  const confirmation_prompt = (message) =>
    prompt(message, {
      kind: 'input',
      name: 'confirm',
      label: 'Confirm passkey',
      detail: `Does ${message.body?.[1] ?? ''} match the device?`,
      value: String(message.body?.[1] ?? ''),
    })

  const service_prompt = (message) =>
    prompt(message, {
      kind: 'input', name: 'confirm', label: 'Authorize service', detail: String(message.body?.[1] ?? ''), value: 'yes',
    })

  const display_pin_prompt = (message) =>
    prompt(message, {
      kind: 'secret',
      name: 'pin',
      label: 'PIN',
      detail: 'Enter this PIN on the device',
      value: String(message.body?.[1] ?? ''),
      submit: false,
    })

  const display_passkey_prompt = (message) =>
    prompt(message, {
      kind: 'secret', name: 'passkey', label: 'Passkey', detail: 'Enter this passkey on the device',
      value: String(message.body?.[1] ?? ''), submit: false,
    })

  const advance = () => {
    current = pending[0] ?? null
    on_prompt(current === null ? null : current.prompt)
  }

  const request = (message, make) => {
    pending.push({ message, prompt: make(message) })
    advance()
  }

  const display = (message, make) => {
    reply(message)
    if (pending.length === 0) on_prompt(make(message))
  }

  const value_of = (member, value) => {
    if (member === 'RequestPinCode') return typeof value === 'string' && value !== '' ? value : null
    if (member === 'RequestPasskey') {
      const parsed = Number(value)
      return Number.isInteger(parsed) && parsed >= 0 && parsed <= 999999 ? parsed : null
    }
    return true
  }

  const signature_of = (member) => {
    if (member === 'RequestPinCode') return 's'
    return member === 'RequestPasskey' ? 'u' : ''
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
    const entry = pending.shift()
    reject_message(entry.message, reason)
    advance()
    return true
  }

  const release = () => {
    while (pending.length > 0) reject_message(pending.shift().message, 'Agent released')
    current = null
    on_prompt(null)
  }

  const handle = (message) => {
    switch (message.member) {
      case 'RequestPinCode':
        return request(message, pin_prompt)
      case 'RequestPasskey':
        return request(message, passkey_prompt)
      case 'RequestConfirmation':
        return request(message, confirmation_prompt)
      case 'AuthorizeService':
        return request(message, service_prompt)
      case 'DisplayPinCode':
        return display(message, display_pin_prompt)
      case 'DisplayPasskey':
        return display(message, display_passkey_prompt)
      case 'Cancel':
        reject('Cancelled')
        return reply(message)
      case 'Release':
        release()
        return reply(message)
      default:
        return error_message(message, UNKNOWN_METHOD, `${message.member} is not served`)
    }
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
    if (!attach()) return new Error('bluez: this bus cannot serve an agent object')
    const registered = await call(bus, manager_path, AGENT_MANAGER_IFACE, 'RegisterAgent', 'os',
      [AGENT_PATH, AGENT_CAPABILITY])
    if (registered instanceof Error) return registered
    return call(bus, manager_path, AGENT_MANAGER_IFACE, 'RequestDefaultAgent', 'o', [AGENT_PATH])
  }

  return Object.freeze({
    register,
    handle,
    answer,
    reject,
  })
}
