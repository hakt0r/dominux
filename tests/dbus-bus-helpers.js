import { assert, test } from 'test:runner'
import { authenticate } from '../src/dbus/auth.js'
import { connect } from '../src/dbus/bus.js'
import { build_message, parse_message } from '../src/dbus/message.js'

export const ENCODER = new TextEncoder()
export const DECODER = new TextDecoder()
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export const join = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export const create_link = (on_send) => {
  const inbox = []
  const sent = []
  let closed = false
  const link = {
    sent,
    inbox,
    get closed() {
      return closed
    },
    async send(bytes) {
      sent.push(bytes.slice())
      const reply = await on_send(bytes.slice(), link)
      if (reply !== null && reply !== undefined) inbox.push(reply)
      return undefined
    },
    async pump_readable() {
      return inbox.length > 0
    },
    take() {
      if (inbox.length === 0) return new Uint8Array(0)
      return join(inbox.splice(0))
    },
    unread(bytes) {
      if (bytes.length > 0) inbox.unshift(bytes)
    },
    async close() {
      closed = true
    },
    push(bytes) {
      inbox.push(bytes)
    },
  }
  return link
}

export const signal = (options) =>
  build_message({
    type: 'signal',
    serial: 900,
    sender: ':1.9',
    path: '/x',
    interface: 'a.b',
    member: 'Changed',
    ...options,
  })

export const reply_for = (message, link, options) => {
  if (message.type !== 'method_call') return null
  link.reply_serial = (link.reply_serial ?? 100) + 1
  const base = { serial: link.reply_serial, replySerial: message.serial, destination: message.fields.sender }
  switch (message.fields.member) {
    case 'Hello':
      return build_message({ ...base, type: 'method_return', signature: 's', body: [options.unique_name ?? ':1.42'] })
    case 'RequestName':
      return build_message({ ...base, type: 'method_return', signature: 'u', body: [options.request_code ?? 1] })
    case 'ReleaseName':
      return build_message({ ...base, type: 'method_return', signature: 'u', body: [options.release_code ?? 1] })
    case 'AddMatch':
    case 'RemoveMatch':
      return null
    case 'Echo':
      return build_message({ ...base, type: 'method_return', signature: message.signature, body: message.body })
    case 'Boom':
      return build_message({ ...base, type: 'error', errorName: 'org.example.Nope', signature: 's', body: ['no way'] })
    case 'EmitDuring':
      link.push(signal({ member: 'Ping', interface: 'a.b', signature: 's', body: ['during'] }))
      return build_message({ ...base, type: 'method_return', signature: '', body: [] })
    case 'Get':
      return build_message({
        ...base,
        type: 'method_return',
        signature: 'v',
        body: [{ signature: 's', value: 'hello' }],
      })
    case 'GetAll':
      return build_message({
        ...base,
        type: 'method_return',
        signature: 'a{sv}',
        body: [new Map([['colour', { signature: 's', value: 'blue' }]])],
      })
    case 'Set':
      return build_message({ ...base, type: 'method_return', signature: '', body: [] })
    case 'Silent':
      return null
    default:
      return build_message({
        ...base,
        type: 'error',
        errorName: 'org.freedesktop.DBus.Error.UnknownMethod',
        signature: 's',
        body: ['unknown'],
      })
  }
}

export const fake_bus = (options = {}) => {
  const received = []
  const link = create_link((bytes, self) => {
    const message = parse_message(bytes)
    if (message instanceof Error) return null
    received.push(message)
    return reply_for(message, self, options)
  })
  return { link, received }
}

export const connect_fake = async (options = {}) => {
  const { link, received } = fake_bus(options)
  const bus = await connect({ transport: link })
  assert.ok(!(bus instanceof Error), bus?.message)
  return { bus, link, received }
}

export const members = (received) => received.map((message) => message.fields.member)

export const scripted_link = (lines) => {
  const chunks = lines.map((line) => ENCODER.encode(line))
  const sent = []
  let closed = false
  return {
    sent,
    chunks,
    get closed() {
      return closed
    },
    async send(bytes) {
      sent.push(bytes.slice())
      return undefined
    },
    async pump_readable() {
      return chunks.length > 0
    },
    take() {
      return chunks.length > 0 ? chunks.shift() : new Uint8Array(0)
    },
    unread(bytes) {
      if (bytes.length > 0) chunks.unshift(bytes)
    },
    async close() {
      closed = true
    },
  }
}
