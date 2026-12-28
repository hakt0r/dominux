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
