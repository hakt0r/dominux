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
  const waiters = []
  let closed = false
  const wake = () => {
    for (const notify of waiters.splice(0)) notify()
  }
  const link = {
    sent,
    inbox,
    get closed() {
      return closed
    },
    async send(bytes) {
      sent.push(bytes.slice())
      const reply = await on_send(bytes.slice(), link)
      if (reply !== null && reply !== undefined) enqueue(reply)
      return undefined
    },
    async pump_readable() {
      return inbox.length > 0
    },
    wait_readable(timeout) {
      if (inbox.length > 0 || closed) return Promise.resolve(true)
      if (timeout !== undefined && timeout !== null && !(Number(timeout) > 0)) return Promise.resolve(false)
      return new Promise((resolve) => {
        let settled = false
        let timer = null
        const finish = (value) => {
          if (settled) return
          settled = true
          if (timer !== null) clearTimeout(timer)
          const index = waiters.indexOf(notify)
          if (index >= 0) waiters.splice(index, 1)
          resolve(value)
        }
        const notify = () => finish(true)
        waiters.push(notify)
        if (timeout !== undefined && timeout !== null) {
          timer = setTimeout(() => finish(inbox.length > 0 || closed), Math.max(0, Number(timeout)))
        }
      })
    },
    take() {
      if (inbox.length === 0) return new Uint8Array(0)
      return join(inbox.splice(0))
    },
    unread(bytes) {
      if (bytes.length > 0) {
        inbox.unshift(bytes)
        wake()
      }
    },
    async close() {
      closed = true
      wake()
    },
    push(bytes) {
      enqueue(bytes)
    },
  }
  const enqueue = (bytes) => {
    inbox.push(bytes)
    wake()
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
    async wait_readable(timeout) {
      if (chunks.length > 0 || closed) return true
      if (timeout !== undefined && timeout !== null && !(Number(timeout) > 0)) return false
      if (timeout === undefined || timeout === null) await new Promise(() => {})
      await sleep(Number(timeout))
      return chunks.length > 0 || closed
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
