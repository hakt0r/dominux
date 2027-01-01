import { assert, test } from 'test:runner'
import { connect } from '../src/dbus/bus.js'
import { build_message, parse_message } from '../src/dbus/message.js'
import { reconnect_delay, reconnect_options } from '../src/dbus/reconnect.js'

const join = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const make_link = (state) => {
  const inbox = []
  const sent = []
  const waiters = new Set()
  const wake = () => {
    for (const finish of [...waiters]) finish(true)
  }
  const link = {
    state,
    sent,
    dead: false,
    get closed() {
      return this.dead
    },
    async send(bytes) {
      const message = parse_message(bytes)
      sent.push(message)
      if (message instanceof Error || message.type !== 'method_call') return undefined
      const base = { serial: 100 + sent.length, replySerial: message.serial, destination: message.fields.sender }
      if (message.fields.member === 'Hello') {
        inbox.push(build_message({ ...base, type: 'method_return', signature: 's', body: [state.unique] }))
        wake()
      } else if (message.fields.member === 'RequestName') {
        inbox.push(build_message({ ...base, type: 'method_return', signature: 'u', body: [1] }))
        wake()
      } else if (message.fields.member === 'Echo') {
        inbox.push(build_message({ ...base, type: 'method_return', signature: 's', body: ['echo'] }))
        wake()
      }
      return undefined
    },
    async pump_readable() {
      return inbox.length > 0
    },
    wait_readable(timeout) {
      if (inbox.length > 0 || link.dead) return Promise.resolve(true)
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
        if (timeout !== undefined && timeout !== null) {
          timer = setTimeout(() => finish(inbox.length > 0 || link.dead), Math.min(Number(timeout), 10))
        }
      })
    },
    take() {
      return inbox.length > 0 ? join(inbox.splice(0)) : new Uint8Array(0)
    },
    unread() {},
    async close() {
      this.dead = true
      wake()
    },
  }
  return link
}

const until = async (predicate, timeout_ms = 2000) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return await predicate()
}

await test('reconnect policy uses exponential backoff and honours maxAttempts', () => {
  const policy = reconnect_options({ reconnect: { initialMs: 100, factor: 2, maxMs: 400, maxAttempts: 3 } })
  assert.deepEqual(policy, { initialMs: 100, factor: 2, maxMs: 400, maxAttempts: 3 })
  assert.equal(reconnect_delay(policy, 1), 100)
  assert.equal(reconnect_delay(policy, 2), 200)
  assert.equal(reconnect_delay(policy, 3), 400)
  assert.equal(reconnect_delay(policy, 4), 400)
  assert.equal(reconnect_options({ reconnect: false }), null)
  assert.equal(reconnect_options({}), null)
})

await test('a dropped bus reconnects with backoff, re-Hellos, restores matches and names', async () => {
  const links = []
  const factory = () => {
    const link = make_link({ unique: `:1.${links.length + 10}` })
    links.push(link)
    return link
  }
  const bus = await connect({
    transport: factory,
    reconnect: { initialMs: 10, factor: 2, maxMs: 40 },
    timeout: 500,
  })
  assert.ok(!(bus instanceof Error), bus?.message)
  assert.equal(bus.unique_name, ':1.10')
  await bus.request_name('org.example.Reconnect')
  const hits = []
  bus.on({ interface: 'org.example', member: 'Changed' }, (info) => hits.push(info))
  assert.deepEqual(links[0].sent.map((message) => message.fields.member), ['Hello', 'RequestName', 'AddMatch'])

  links[0].dead = true
  const reconnected = await until(async () => {
    await bus.pump({ timeout: 20 })
    return bus.connected && bus.reconnect_count === 1
  })
  assert.equal(reconnected, true, JSON.stringify({ connected: bus.connected, count: bus.reconnect_count }))
  assert.equal(bus.unique_name, ':1.11')
  assert.equal(bus.reconnect_attempts, 0)
  const restored = links[1].sent.map((message) => message.fields.member)
  assert.ok(restored.includes('Hello'))
  assert.ok(restored.includes('AddMatch'))
  assert.ok(restored.includes('RequestName'))
  const reply = await bus.call({
    destination: 'org.example',
    path: '/x',
    interface: 'a.b',
    member: 'Echo',
    signature: 's',
    body: ['x'],
  })
  assert.deepEqual(reply, ['echo'])
  assert.deepEqual(hits, [])
  await bus.close()
  assert.equal(bus.connected, false)
  links[1].dead = true
  await bus.pump({ timeout: 50 })
  assert.equal(bus.reconnect_count, 1, 'close stops automatic reconnects')
})

await test('a failed reconnect attempt is retried with backoff until the bus returns', async () => {
  const links = []
  let attempts = 0
  const factory = () => {
    attempts += 1
    if (attempts === 2) return new Error('no bus yet')
    const link = make_link({ unique: `:1.${20 + links.length}` })
    links.push(link)
    return link
  }
  const bus = await connect({
    transport: factory,
    reconnect: { initialMs: 5, factor: 2, maxMs: 10 },
    timeout: 500,
  })
  assert.ok(!(bus instanceof Error), bus?.message)
  links[0].dead = true
  const recovered = await until(async () => {
    await bus.pump({ timeout: 20 })
    return bus.connected && bus.reconnect_count === 1
  })
  assert.equal(recovered, true, JSON.stringify({ attempts, connected: bus.connected, count: bus.reconnect_count }))
  assert.ok(attempts >= 3, `expected a failed attempt before success, got ${attempts}`)
  await bus.close()
})

await test('reconnect gives up after maxAttempts and returns an Error value', async () => {
  const links = []
  let attempts = 0
  const factory = () => {
    attempts += 1
    if (attempts === 1) {
      const link = make_link({ unique: ':1.90' })
      links.push(link)
      return link
    }
    return new Error('still down')
  }
  const bus = await connect({
    transport: factory,
    reconnect: { initialMs: 5, factor: 1, maxMs: 5, maxAttempts: 2 },
    timeout: 100,
  })
  assert.ok(!(bus instanceof Error), bus?.message)
  links[0].dead = true
  const failed = await bus.call({ destination: 'org.example', path: '/x', interface: 'a.b', member: 'Echo' })
  assert.ok(failed instanceof Error)
  assert.equal(bus.connected, false)
  assert.ok(bus.reconnect_attempts >= 2)
  await bus.close()
})
