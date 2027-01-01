import { assert, test } from 'test:runner'
import { readFile } from 'rt:io'
import { connect } from '../src/dbus/bus.js'
import { fake_bus, signal, sleep } from './dbus-bus-helpers.js'

const wait_for = async (predicate, timeout_ms = 300) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    if (await Promise.resolve().then(predicate).catch(() => false)) return true
    await sleep(2)
  }
  return await Promise.resolve().then(predicate).catch(() => false)
}

await test('signals dispatch on arrival without a pump call', async () => {
  const { link } = fake_bus()
  const bus = await connect({ transport: link })
  assert.ok(!(bus instanceof Error), bus?.message)
  const hits = []
  bus.on({ interface: 'a.b', member: 'Changed' }, (info) => hits.push(info))
  link.push(signal({ signature: 's', body: ['live'] }))
  assert.equal(await wait_for(() => hits.length === 1), true, 'the reader dispatched the arriving signal')
  assert.equal(hits[0].body[0], 'live')
  await bus.close()
})

await test('a pending call resolves from the reader without pumping', async () => {
  const { link } = fake_bus()
  const bus = await connect({ transport: link })
  assert.ok(!(bus instanceof Error), bus?.message)
  let pumps = 0
  const original = bus.pump
  bus.pump = (...args) => {
    pumps += 1
    return original(...args)
  }
  const reply = await bus.call({
    destination: 'org.example',
    path: '/x',
    interface: 'a.b',
    member: 'Echo',
    signature: 's',
    body: ['answer'],
  })
  assert.deepEqual(reply, ['answer'])
  assert.equal(pumps, 0, 'call did not pump the connection')
  await bus.close()
})

await test('reconnect happens on the timer/event signal without pumping', async () => {
  const links = []
  const factory = () => {
    const { link } = fake_bus({ unique_name: `:1.${30 + links.length}` })
    links.push(link)
    return link
  }
  const bus = await connect({
    transport: factory,
    reconnect: { initialMs: 5, factor: 1, maxMs: 10 },
    timeout: 200,
  })
  assert.ok(!(bus instanceof Error), bus?.message)
  const hits = []
  bus.on({ interface: 'a.b', member: 'Changed' }, (info) => hits.push(info))
  await links[0].close()
  assert.equal(await wait_for(() => bus.connected && bus.reconnect_count === 1), true)
  assert.equal(links.length, 2)
  assert.equal(bus.unique_name, ':1.31')
  links[1].push(signal({ signature: 's', body: ['after'] }))
  assert.equal(await wait_for(() => hits.length === 1), true, 'the new link reader dispatches signals')
  assert.equal(hits[0].body[0], 'after')
  await bus.close()
})

await test('D-Bus wait, reconnect and call code carry no sleep or 1 ms poll loops', async () => {
  const files = [
    '../src/dbus/socket.js',
    '../src/dbus/bus-core.js',
    '../src/dbus/auth.js',
    '../src/dbus/bus-support.js',
  ]
  for (const file of files) {
    const text = await readFile(new URL(file, import.meta.url).pathname, { encoding: 'utf8' })
    assert.ok(!text.includes('PUMP_TIMEOUT_MS'), `${file} still has the 1 ms pump timeout`)
    assert.ok(!text.includes('time.sleep'), `${file} still sleeps in the bus loop`)
    assert.ok(!text.includes('sleep_ms(1)'), `${file} still has a 1 ms sleep loop`)
  }
})
