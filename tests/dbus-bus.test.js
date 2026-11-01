import { test, assert } from 'test:runner'
import { authenticate } from '../src/dbus/auth.js'
import { connect } from '../src/dbus/bus.js'
import { build_message, parse_message } from '../src/dbus/message.js'

const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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

const create_link = (on_send) => {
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

const signal = (options) =>
  build_message({
    type: 'signal',
    serial: 900,
    sender: ':1.9',
    path: '/x',
    interface: 'a.b',
    member: 'Changed',
    ...options,
  })

const reply_for = (message, link, options) => {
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
      return build_message({ ...base, type: 'method_return', signature: 'v', body: [{ signature: 's', value: 'hello' }] })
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

const fake_bus = (options = {}) => {
  const received = []
  const link = create_link((bytes, self) => {
    const message = parse_message(bytes)
    if (message instanceof Error) return null
    received.push(message)
    return reply_for(message, self, options)
  })
  return { link, received }
}

const connect_fake = async (options = {}) => {
  const { link, received } = fake_bus(options)
  const bus = await connect({ transport: link })
  assert.ok(!(bus instanceof Error), bus?.message)
  return { bus, link, received }
}

const members = (received) => received.map((message) => message.fields.member)

await test('Hello assigns the unique name', async () => {
  const { bus, received } = await connect_fake({ unique_name: ':1.77' })
  assert.equal(bus.unique_name, ':1.77')
  assert.equal(bus.connected, true)
  assert.deepEqual(members(received), ['Hello'])
  await bus.close()
})

await test('a call resolves with the reply body correlated by serial', async () => {
  const { bus, received } = await connect_fake()
  const reply = await bus.call({
    destination: 'org.example',
    path: '/x',
    interface: 'a.b',
    member: 'Echo',
    signature: 'u',
    body: [21],
  })
  assert.ok(!(reply instanceof Error), reply?.message)
  assert.deepEqual(reply, [21])
  assert.deepEqual(members(received), ['Hello', 'Echo'])
  assert.equal(received[1].serial, 2)
  await bus.close()
})

await test('an error reply resolves as an Error carrying the D-Bus name', async () => {
  const { bus } = await connect_fake()
  const reply = await bus.call({ destination: 'org.example', path: '/x', interface: 'a.b', member: 'Boom' })
  assert.ok(reply instanceof Error)
  assert.equal(reply.name, 'org.example.Nope')
  assert.match(reply.message, /no way/)
  await bus.close()
})

await test('a call without a reply settles with NoReply at its deadline', async () => {
  const { bus } = await connect_fake()
  const started = Date.now()
  const reply = await bus.call({ destination: 'org.example', path: '/x', interface: 'a.b', member: 'Silent', timeout: 15 })
  assert.ok(reply instanceof Error)
  assert.equal(reply.name, 'org.freedesktop.DBus.Error.NoReply')
  assert.ok(Date.now() - started >= 10)
  await bus.close()
})

await test('handlers run while a call is pumping', async () => {
  const { bus } = await connect_fake()
  let seen = 0
  bus.on({ interface: 'a.b', member: 'Ping' }, (info) => {
    seen += 1
    assert.equal(info.body[0], 'during')
  })
  const reply = await bus.call({ destination: 'org.example', path: '/x', interface: 'a.b', member: 'EmitDuring' })
  assert.ok(!(reply instanceof Error), reply?.message)
  assert.equal(seen, 1)
  await bus.close()
})

await test('signals reach only matching rules', async () => {
  const { bus, link, received } = await connect_fake()
  const hits = []
  bus.on({ interface: 'a.b', member: 'Changed' }, (info) => hits.push(info))
  link.push(signal({ body: [] }))
  link.push(signal({ interface: 'other.iface', member: 'Changed', body: [] }))
  link.push(signal({ interface: 'a.b', member: 'Other', body: [] }))
  const count = await bus.pump()
  assert.equal(count, 3)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].interface, 'a.b')
  assert.equal(hits[0].member, 'Changed')
  assert.equal(hits[0].sender, ':1.9')
  assert.equal(hits[0].path, '/x')
  assert.ok(members(received).includes('AddMatch'))
  await bus.close()
})

await test('a raw match string is used for AddMatch and local filtering', async () => {
  const { bus, link, received } = await connect_fake()
  const hits = []
  const off = bus.on("type='signal',interface='x.y'", () => hits.push(1))
  link.push(signal({ interface: 'x.y', body: [] }))
  link.push(signal({ interface: 'z.z', body: [] }))
  await bus.pump()
  assert.equal(hits.length, 1)
  const add = received.find((message) => message.fields.member === 'AddMatch')
  assert.deepEqual(add.body, ["type='signal',interface='x.y'"])
  off()
  await bus.pump()
  assert.ok(members(received).includes('RemoveMatch'))
  await bus.close()
})

await test('a unique sender rule filters locally', async () => {
  const { bus, link } = await connect_fake()
  const hits = []
  bus.on({ sender: ':1.9', member: 'Changed' }, () => hits.push(1))
  link.push(signal({ sender: ':1.9', body: [] }))
  link.push(signal({ sender: ':1.8', body: [] }))
  await bus.pump()
  assert.equal(hits.length, 1)
  await bus.close()
})

await test('path_namespace matches a path and its children only', async () => {
  const { bus, link } = await connect_fake()
  const paths = []
  bus.on({ path_namespace: '/org/example' }, (info) => paths.push(info.path))
  link.push(signal({ path: '/org/example', body: [] }))
  link.push(signal({ path: '/org/example/Thing', body: [] }))
  link.push(signal({ path: '/org/exampleX', body: [] }))
  link.push(signal({ path: '/org/other', body: [] }))
  await bus.pump()
  assert.deepEqual(paths, ['/org/example', '/org/example/Thing'])
  await bus.close()
})

await test('pump returns the number of messages it dispatched', async () => {
  const { bus, link } = await connect_fake()
  assert.equal(await bus.pump(), 0)
  link.push(signal({ body: [] }))
  link.push(signal({ body: [] }))
  link.push(signal({ body: [] }))
  assert.equal(await bus.pump(), 3)
  assert.equal(await bus.pump(), 0)
  await bus.close()
})

await test('pump with a timeout waits for a late message', async () => {
  const { bus, link } = await connect_fake()
  setTimeout(() => link.push(signal({ body: [] })), 5)
  const count = await bus.pump({ timeout: 100 })
  assert.equal(count, 1)
  await bus.close()
})

await test('request_name and release_name return the reply code', async () => {
  for (const code of [1, 2, 3, 4]) {
    const { bus } = await connect_fake({ request_code: code, release_code: code })
    assert.deepEqual(await bus.request_name('org.example.Name'), { code })
    assert.deepEqual(await bus.release_name('org.example.Name'), { code })
    await bus.close()
  }
})

await test('properties helpers unwrap variants and dicts', async () => {
  const { bus } = await connect_fake()
  const target = { destination: 'org.example', path: '/x', interface: 'a.b' }
  assert.equal(await bus.get_property({ ...target, name: 'Colour' }), 'hello')
  const all = await bus.get_all_properties(target)
  assert.ok(all instanceof Map)
  assert.equal(all.get('colour'), 'blue')
  const set = await bus.set_property({ ...target, name: 'Colour', signature: 's', value: 'blue' })
  assert.ok(!(set instanceof Error), set?.message)
  await bus.close()
})

await test('emit sends a signal message with the next serial', async () => {
  const { bus, received } = await connect_fake()
  const serial = await bus.emit({ path: '/x', interface: 'a.b', member: 'Ping', signature: 's', body: ['hi'] })
  assert.equal(serial, 2)
  assert.equal(received[1].type, 'signal')
  assert.equal(received[1].fields.member, 'Ping')
  assert.deepEqual(received[1].body, ['hi'])
  await bus.close()
})

await test('close rejects pending calls with an Error', async () => {
  const { bus } = await connect_fake()
  const pending = bus
    .call({ destination: 'org.example', path: '/x', interface: 'a.b', member: 'Silent', timeout: 2000 })
    .then((value) => value, (error) => error)
  await sleep(5)
  await bus.close()
  assert.equal(bus.connected, false)
  const error = await pending
  assert.ok(error instanceof Error)
  assert.match(error.message, /closed/)
  assert.ok((await bus.call({ path: '/x', member: 'Nope' })) instanceof Error)
})

await test('connect returns an Error for an unsupported address', async () => {
  const bus = await connect({ address: 'tcp:host=localhost,port=1234' })
  assert.ok(bus instanceof Error)
})

const scripted_link = (lines) => {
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

await test('EXTERNAL authentication sends NUL, the hex uid, then BEGIN', async () => {
  const link = scripted_link(['OK 1234abcd\r\n'])
  const result = await authenticate(link, { uid: 1000 })
  assert.ok(!(result instanceof Error), result?.message)
  assert.equal(result.guid, '1234abcd')
  assert.equal(DECODER.decode(link.sent[0]), '\0AUTH EXTERNAL 31303030\r\n')
  assert.equal(DECODER.decode(link.sent[1]), 'BEGIN\r\n')
})

await test('authentication answers DATA with the hex uid', async () => {
  const link = scripted_link(['DATA\r\n', 'OK cafebabe\r\n'])
  const result = await authenticate(link, { uid: 42 })
  assert.equal(result.guid, 'cafebabe')
  assert.equal(DECODER.decode(link.sent[1]), 'DATA 3432\r\n')
})

await test('a REJECTED EXTERNAL retries with an empty response', async () => {
  const link = scripted_link(['REJECTED EXTERNAL\r\n', 'OK feedface\r\n'])
  const result = await authenticate(link, { uid: 1000 })
  assert.equal(result.guid, 'feedface')
  assert.equal(DECODER.decode(link.sent[1]), 'AUTH EXTERNAL\r\n')
})

await test('unknown uid falls back to an empty initial response', async () => {
  const link = scripted_link(['OK deadbeef\r\n'])
  const result = await authenticate(link, { uid: null })
  assert.equal(result.guid, 'deadbeef')
  assert.equal(DECODER.decode(link.sent[0]), '\0AUTH EXTERNAL\r\n')
})

await test('a repeated rejection is an Error value', async () => {
  const link = scripted_link(['REJECTED EXTERNAL\r\n', 'REJECTED EXTERNAL\r\n'])
  const result = await authenticate(link, { uid: 1000 })
  assert.ok(result instanceof Error)
})

await test('authentication keeps bytes read past the OK line', async () => {
  const link = scripted_link(['OK abcd\r\nleftover'])
  const result = await authenticate(link, { uid: 1 })
  assert.equal(result.guid, 'abcd')
  assert.equal(DECODER.decode(link.take()), 'leftover')
})

await test('a closed transport during authentication is an Error value', async () => {
  const link = scripted_link([])
  await link.close()
  const result = await authenticate(link, { uid: 1 })
  assert.ok(result instanceof Error)
})
