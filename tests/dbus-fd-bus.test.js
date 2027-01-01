// dbus-fd-bus — UNIX_FD header handling on the client bus: sending fds with
// calls, receiving reply/signal fds, and explicit ownership on the transport.

import { assert, test } from 'test:runner'
import { connect } from '../src/dbus/bus.js'
import { build_message, parse_message } from '../src/dbus/message.js'

const create_link = (on_send) => {
  const inbox = []
  const fdsQueue = []
  const sent = []
  const sentFds = []
  const closedFds = []
  const waiters = new Set()
  let closed = false
  let serial = 100
  const wake = () => {
    for (const finish of [...waiters]) finish(true)
  }
  const reply = (incoming, options = {}) => {
    serial += 1
    const bytes = build_message({
      type: 'method_return',
      serial,
      replySerial: incoming.serial,
      destination: incoming.fields.sender,
      signature: options.signature ?? '',
      body: options.body ?? [],
      ...(options.unixFds === undefined ? {} : { unixFds: options.unixFds }),
    })
    return { bytes, fds: options.fds ?? [] }
  }
  const link = {
    sent,
    sentFds,
    closedFds,
    get closed() {
      return closed
    },
    async send(bytes, fds = []) {
      sent.push(bytes.slice())
      sentFds.push([...fds])
      const incoming = parse_message(bytes)
      if (incoming instanceof Error) return undefined
      const response = await on_send(incoming, reply)
      if (response !== null && response !== undefined) {
        inbox.push(response.bytes)
        if (response.fds.length > 0) fdsQueue.push(...response.fds)
        wake()
      }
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
          waiters.delete(finish)
          resolve(value)
        }
        waiters.add(finish)
        if (timeout !== undefined && timeout !== null) timer = setTimeout(() => finish(inbox.length > 0 || closed), timeout)
      })
    },
    take() {
      return inbox.length > 0 ? inbox.shift() : new Uint8Array(0)
    },
    take_fds() {
      return fdsQueue.splice(0)
    },
    unread(bytes) {
      if (bytes.length > 0) inbox.unshift(bytes)
    },
    push(bytes, fds = []) {
      inbox.push(bytes)
      if (fds.length > 0) fdsQueue.push(...fds)
      wake()
    },
    async close() {
      closed = true
      wake()
    },
    close_fd(fd) {
      closedFds.push(fd)
      return null
    },
  }
  return link
}

const connect_fake = async (on_send) => {
  const link = create_link(on_send)
  const bus = await connect({ transport: link, unix_fd: true })
  assert.ok(!(bus instanceof Error), bus?.message)
  return { bus, link }
}

await test('call_with_fds sends ancillary fds and returns reply fds', async () => {
  const { bus, link } = await connect_fake((incoming, reply) => {
    if (incoming.fields.member === 'Hello') return reply(incoming, { signature: 's', body: [':1.1'] })
    if (incoming.fields.member === 'TakeDevice') {
      return reply(incoming, { signature: 'ub', body: [0, true], unixFds: 1, fds: [77] })
    }
    if (incoming.fields.member === 'Echo') return reply(incoming, { signature: 'y', body: [1] })
    return null
  })
  assert.equal(bus.fds, true)
  const result = await bus.call_with_fds({
    destination: 'org.freedesktop.login1',
    path: '/org/freedesktop/login1/session/c2',
    interface: 'org.freedesktop.login1.Session',
    member: 'TakeDevice',
    signature: 'uu',
    body: [13, 64],
  })
  assert.ok(!(result instanceof Error), result?.message)
  assert.deepEqual(result.body, [0, true])
  assert.deepEqual(result.fds, [77])

  const sent = parse_message(link.sent[1])
  assert.ok(!(sent instanceof Error), sent?.message)
  assert.equal(sent.fields.member, 'TakeDevice')

  const with_fds = await bus.call_with_fds({
    destination: 'org.example',
    path: '/x',
    interface: 'a.b',
    member: 'Echo',
    signature: 'h',
    body: [0],
    fds: [9],
  })
  assert.ok(!(with_fds instanceof Error), with_fds?.message)
  assert.deepEqual(link.sentFds[2], [9])
  assert.equal(parse_message(link.sent[2]).fields.unixFds, 1)
  await bus.close()
})

await test('call drops reply fds after extracting the body', async () => {
  const { bus, link } = await connect_fake((incoming, reply) => {
    if (incoming.fields.member === 'Hello') return reply(incoming, { signature: 's', body: [':1.2'] })
    return reply(incoming, { signature: 'u', body: [5], unixFds: 1, fds: [88] })
  })
  const body = await bus.call({ destination: 'org.example', path: '/x', interface: 'a.b', member: 'Bump' })
  assert.deepEqual(body, [5])
  assert.deepEqual(link.closedFds, [88])
  await bus.close()
})

await test('signals carry received fds to matching handlers and close unclaimed fds', async () => {
  const { bus, link } = await connect_fake((incoming, reply) =>
    incoming.fields.member === 'Hello' ? reply(incoming, { signature: 's', body: [':1.3'] }) : null
  )
  const seen = []
  const off = bus.on(
    { type: 'signal', interface: 'org.freedesktop.login1.Session', member: 'ResumeDevice' },
    (info) => {
      seen.push(info)
    },
  )
  link.push(
    build_message({
      type: 'signal',
      serial: 500,
      path: '/org/freedesktop/login1/session/c2',
      interface: 'org.freedesktop.login1.Session',
      member: 'ResumeDevice',
      signature: 'uuh',
      body: [13, 64, 0],
      unixFds: 1,
    }),
    [91],
  )
  await bus.pump()
  assert.equal(seen.length, 1)
  assert.deepEqual(seen[0].fds, [91])
  assert.equal(seen[0].body[0], 13)
  assert.deepEqual(link.closedFds, [], 'a delivered fd is owned by the handler')

  link.push(
    build_message({
      type: 'signal',
      serial: 501,
      path: '/other',
      interface: 'other.iface',
      member: 'Ignored',
      unixFds: 1,
    }),
    [92],
  )
  await bus.pump()
  assert.deepEqual(link.closedFds, [92], 'an unmatched signal fd is closed')
  off()
  await bus.close()
})

await test('send_with_fds attaches fds to an outbound message', async () => {
  const { bus, link } = await connect_fake((incoming, reply) =>
    incoming.fields.member === 'Hello' ? reply(incoming, { signature: 's', body: [':1.4'] }) : null
  )
  const serial = await bus.send_with_fds({
    destination: 'org.example',
    path: '/x',
    interface: 'a.b',
    member: 'Push',
    signature: 'h',
    body: [0],
  }, [41, 42])
  assert.equal(Number.isInteger(serial), true)
  assert.deepEqual(link.sentFds.at(-1), [41, 42])
  const message = parse_message(link.sent.at(-1))
  assert.equal(message.fields.unixFds, 2)
  await bus.close()
})
