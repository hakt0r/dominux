import { assert, test } from 'test:runner'
import { authenticate } from '../src/dbus/auth.js'
import { connect } from '../src/dbus/bus.js'
import { build_message, parse_message } from '../src/dbus/message.js'
import {
  connect_fake,
  create_link,
  DECODER,
  ENCODER,
  fake_bus,
  join,
  members,
  reply_for,
  scripted_link,
  signal,
  sleep,
} from './dbus-bus-helpers.js'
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
  const reply = await bus.call({
    destination: 'org.example',
    path: '/x',
    interface: 'a.b',
    member: 'Silent',
    timeout: 15,
  })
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
