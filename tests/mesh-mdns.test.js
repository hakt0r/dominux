// mesh-mdns — own mDNS/DNS-SD wire codec and discovery state over a fake
// multicast UDP transport (no Avahi and no real network).

import { assert, test } from 'test:runner'
import {
  create_mdns,
  decode_dns_message,
  decode_name,
  DNS_FLAGS,
  DNS_TYPE,
  encode_dns_message,
  encode_name,
  instance_name,
  MDNS_ADDRESS,
  MDNS_PORT,
  MESH_SERVICE_TYPE,
  parse_txt_entries,
  txt_entries_for,
} from '../src/mesh/mdns.js'
import { create_manager } from '../src/mesh/manager.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const wait_for = async (predicate, timeout_ms = 1000) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    if (predicate()) return true
    await sleep(2)
  }
  return false
}

class FakeSocket {
  constructor(network, address) {
    this.network = network
    this.address = address
    this.queue = []
    this.waiters = []
    this.closed = false
    this.localPort = MDNS_PORT
  }

  push(packet) {
    if (this.closed) return
    if (this.waiters.length > 0) this.waiters.shift()(packet)
    else this.queue.push(packet)
  }

  recv() {
    if (this.closed) return Promise.resolve(null)
    if (this.queue.length > 0) return Promise.resolve(this.queue.shift())
    return new Promise((resolve) => this.waiters.push(resolve))
  }

  async send(data, to) {
    if (this.closed) return 0
    this.network.deliver(this, data, to)
    return data.length
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.network.sockets.delete(this)
    while (this.waiters.length > 0) this.waiters.shift()(null)
  }
}

const create_network = () => {
  const sockets = new Set()
  const sent = []
  let next_address = 1
  const network = {
    sockets,
    sent,
    bind() {
      const octet = next_address++
      const socket = new FakeSocket(network, `192.0.2.${octet}`)
      sockets.add(socket)
      return Promise.resolve(socket)
    },
    deliver(from, data, to) {
      sent.push({ from, to, bytes: Uint8Array.from(data) })
      const packet = [Uint8Array.from(data), { host: from.address, port: 5353 }]
      for (const socket of [...sockets]) {
        if (socket === from) continue
        if (to?.host === MDNS_ADDRESS && (to?.port ?? MDNS_PORT) === MDNS_PORT) socket.push(packet)
        else socket.push(packet)
      }
    },
  }
  return network
}

await test('DNS wire codec round-trips name, pointer, SRV, TXT, PTR and A records', () => {
  const bytes = encode_dns_message({
    id: 0x1234,
    flags: DNS_FLAGS.RESPONSE,
    questions: [{ name: MESH_SERVICE_TYPE, type: DNS_TYPE.PTR }],
    answers: [
      { name: MESH_SERVICE_TYPE, type: DNS_TYPE.PTR, ttl: 120, target: instance_name('desktop-a') },
      {
        name: instance_name('desktop-a'),
        type: DNS_TYPE.SRV,
        ttl: 120,
        priority: 0,
        weight: 0,
        port: 7444,
        target: 'desktop-a.local',
      },
      {
        name: instance_name('desktop-a'),
        type: DNS_TYPE.TXT,
        ttl: 120,
        entries: txt_entries_for({ id: 'desktop-a', displays: [':1', ':2'] }),
      },
      { name: 'desktop-a.local', type: DNS_TYPE.A, ttl: 120, address: '192.0.2.10' },
    ],
  })
  const decoded = decode_dns_message(bytes)
  assert.ok(decoded.ok, decoded.errors?.join('; '))
  assert.equal(decoded.message.id, 0x1234)
  assert.equal(decoded.message.flags, DNS_FLAGS.RESPONSE)
  assert.equal(decoded.message.questions[0].name, MESH_SERVICE_TYPE)
  assert.equal(decoded.message.answers.length, 4)
  assert.equal(decoded.message.answers[0].target, instance_name('desktop-a'))
  assert.equal(decoded.message.answers[1].port, 7444)
  assert.equal(decoded.message.answers[1].target, 'desktop-a.local')
  assert.deepEqual(decoded.message.answers[2].entries, ['id=desktop-a', 'proto=1', 'displays=:1,:2'])
  assert.equal(decoded.message.answers[3].address, '192.0.2.10')
  assert.deepEqual(parse_txt_entries(decoded.message.answers[2].entries).displays_list, [':1', ':2'])

  const record = (name, type, rdata) => [
    ...encode_name(name),
    0,
    type,
    0,
    1,
    0,
    0,
    0,
    60,
    0,
    rdata.length,
    ...rdata,
  ]
  const compressed = Uint8Array.from([
    0,
    0,
    0x84,
    0x00,
    0,
    0,
    0,
    2,
    0,
    0,
    0,
    0,
    ...record('desktop-a.local', DNS_TYPE.A, [192, 0, 2, 7]),
    ...record('alias.local', DNS_TYPE.PTR, [0xc0, 0x0c]),
  ])
  const pointer = decode_dns_message(compressed)
  assert.ok(pointer.ok, pointer.errors?.join('; '))
  assert.equal(pointer.message.answers[1].target, 'desktop-a.local')
  assert.deepEqual(decode_name(compressed, 12).name, 'desktop-a.local')
  assert.equal(decode_dns_message(Uint8Array.of(1, 2, 3)).ok, false)
  assert.equal(decode_dns_message(new Uint8Array(12 + 2).fill(0)).ok, true)
})

await test('two agents on a fake multicast transport discover each other and stop cleanly', async () => {
  const network = create_network()
  const transport = { bind: () => network.bind() }
  const a = create_mdns({
    id: 'desktop-a',
    port: 7444,
    displays: [':1'],
    address: '192.0.2.1',
    transport,
    announce_ms: 0,
  })
  const b = create_mdns({
    id: 'laptop',
    port: 7445,
    displays: [':2'],
    address: '192.0.2.2',
    transport,
    announce_ms: 0,
  })
  assert.ok(!(a instanceof Error), a?.message)
  assert.ok(!(b instanceof Error), b?.message)
  assert.equal((await a.start()).ok, true)
  assert.equal((await b.start()).ok, true)
  assert.ok(await wait_for(() => a.discovered().some((peer) => peer.id === 'laptop')))
  assert.ok(await wait_for(() => b.discovered().some((peer) => peer.id === 'desktop-a')))
  const at_a = a.discovered().find((peer) => peer.id === 'laptop')
  assert.equal(at_a.port, 7445)
  assert.deepEqual(at_a.displays, [':2'])
  assert.equal(at_a.address, '192.0.2.2')
  assert.equal(a.status().running, true)
  assert.equal(a.status().peers, 1)
  assert.equal(b.status().discovered[0].id, 'desktop-a')
  assert.equal(network.sent.some((entry) => entry.to?.host === MDNS_ADDRESS && entry.to?.port === MDNS_PORT), true)
  await a.stop()
  await b.stop()
  assert.equal(a.running, false)
  assert.equal(b.running, false)
  assert.equal(a.status().running, false)
  assert.equal(network.sockets.size, 0)
})

await test('queries get an announcement, malformed packets are recorded and TTL expiry prunes peers', async () => {
  const network = create_network()
  let now = 1000
  const a = create_mdns({
    id: 'desktop-a',
    port: 7444,
    displays: [':1'],
    address: '192.0.2.1',
    transport: { bind: () => network.bind() },
    now: () => now,
    announce_ms: 0,
  })
  assert.equal((await a.start()).ok, true)
  const before = network.sent.length
  const query = encode_dns_message({
    id: 0,
    flags: DNS_FLAGS.QUERY,
    questions: [{ name: MESH_SERVICE_TYPE, type: DNS_TYPE.PTR }],
  })
  const handled = a.handle_packet(query, { host: '192.0.2.9', port: MDNS_PORT })
  assert.equal(handled.ok, true)
  assert.equal(handled.responded, true)
  await sleep(5)
  assert.ok(network.sent.length > before, 'a query is answered with an announcement')
  const response = decode_dns_message(network.sent.at(-1).bytes)
  assert.ok(response.ok)
  assert.equal(response.message.flags, DNS_FLAGS.RESPONSE)

  const bad = a.handle_packet(Uint8Array.of(1, 2, 3), null)
  assert.equal(bad.ok, false)
  assert.ok(a.status().last_error.includes('dns'))

  const notice = encode_dns_message({
    id: 0,
    flags: DNS_FLAGS.RESPONSE,
    answers: [
      { name: MESH_SERVICE_TYPE, type: DNS_TYPE.PTR, ttl: 1, target: instance_name('tablet') },
      { name: instance_name('tablet'), type: DNS_TYPE.SRV, ttl: 1, port: 7000, target: 'tablet.local' },
      { name: instance_name('tablet'), type: DNS_TYPE.TXT, ttl: 1, entries: ['id=tablet', 'displays=:3'] },
      { name: 'tablet.local', type: DNS_TYPE.A, ttl: 1, address: '192.0.2.44' },
    ],
  })
  const seen = []
  a.on('peer', (peer) => seen.push(peer))
  assert.equal(a.handle_packet(notice, { host: '192.0.2.44', port: 5353 }).ok, true)
  assert.equal(a.discovered()[0].id, 'tablet')
  assert.equal(a.discovered()[0].port, 7000)
  assert.equal(seen.length, 1)
  now = 3000
  assert.deepEqual(a.prune(), ['tablet'])
  assert.equal(a.discovered().length, 0)
  await a.stop()
})

await test('manager starts optional mdns, reports discovered peers and stops cleanly', async () => {
  const network = create_network()
  const manager = create_manager({
    config: { id: 'desktop-a', listen: '127.0.0.1:7444', peers: {}, mdns: true },
    listen: false,
    mdns_port: 7444,
    mdns_transport: { bind: () => network.bind() },
    mdns_options: { announce_ms: 0, address: '192.0.2.1' },
  })
  assert.ok(!(manager instanceof Error), manager?.message)
  const started = await manager.start()
  assert.ok(started.ok, JSON.stringify(started.errors ?? started.message))
  assert.equal(manager.status().mdns.enabled, true)
  assert.equal(manager.status().mdns.running, true)
  assert.ok(manager.mdns !== null)
  const response = encode_dns_message({
    id: 0,
    flags: DNS_FLAGS.RESPONSE,
    answers: [
      { name: MESH_SERVICE_TYPE, type: DNS_TYPE.PTR, ttl: 120, target: instance_name('laptop') },
      { name: instance_name('laptop'), type: DNS_TYPE.SRV, ttl: 120, port: 7445, target: 'laptop.local' },
      { name: instance_name('laptop'), type: DNS_TYPE.TXT, ttl: 120, entries: ['id=laptop', 'displays=:2'] },
    ],
  })
  manager.mdns.handle_packet(response, { host: '192.0.2.9', port: 5353 })
  const status = manager.status()
  assert.equal(status.mdns.peers, 1)
  assert.equal(status.mdns.discovered[0].id, 'laptop')
  assert.equal(status.mdns.discovered[0].address, '192.0.2.9')
  await manager.stop()
  assert.equal(manager.stopped, true)
  assert.equal(manager.mdns.running, false)
  assert.equal(network.sockets.size, 0)
})

await test('mdns start failures degrade to status error instead of failing the service', async () => {
  const manager = create_manager({
    config: { id: 'desktop-a', listen: '127.0.0.1:7444', peers: {}, mdns: true },
    listen: false,
    mdns_port: 7444,
    mdns_transport: { bind: () => new Error('no multicast') },
  })
  assert.ok(!(manager instanceof Error), manager?.message)
  const started = await manager.start()
  assert.equal(started.ok, true)
  const status = manager.status()
  assert.equal(status.mdns.enabled, true)
  assert.ok(status.mdns.error.includes('no multicast'))
  await manager.stop()
})

await test('mdns validates configuration and reports bind failures', async () => {
  assert.ok(create_mdns({ id: '' }) instanceof Error)
  assert.ok(create_mdns({ id: 'desktop-a', port: 0 }) instanceof Error)
  const failing = create_mdns({
    id: 'desktop-a',
    port: 7444,
    transport: { bind: () => new Error('bind refused') },
  })
  const started = await failing.start()
  assert.equal(started.ok, false)
  assert.ok(started.errors[0].includes('bind refused'))
  assert.equal(failing.running, false)
})
