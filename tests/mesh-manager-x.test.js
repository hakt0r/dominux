// mesh-manager-x — the manager builds real X source/proxy/input adapters when
// given an X connection and reports invalid connections as errors.

import { assert, test } from 'test:runner'
import { create_manager } from '../src/mesh/manager.js'

const config = () => ({
  id: 'desktop-a',
  displays: [':1'],
  listen: '127.0.0.1:7444',
  peers: {},
})

const fake_connection = () => {
  const atoms = new Map()
  const sent = []
  const roundtrips = []
  let next_atom = 0x100
  return {
    root: 0x7b,
    id_base: 0x400000,
    id_mask: 0x1fffff,
    depth: 24,
    image_byte_order: 0,
    sent,
    roundtrips,
    async send(packet) {
      sent.push(packet)
      return packet.length
    },
    async roundtrip(packet) {
      roundtrips.push(packet)
      const reply = new Uint8Array(32)
      reply[0] = 1
      return reply
    },
    async intern_atoms(names) {
      const out = {}
      for (const name of names) {
        if (!atoms.has(name)) atoms.set(name, next_atom++)
        out[name] = atoms.get(name)
      }
      return out
    },
  }
}

await test('a connection wires the X source, proxy backend and injector into the manager', async () => {
  const connection = fake_connection()
  const manager = create_manager({ config: config(), connection, listen: false })
  assert.ok(!(manager instanceof Error), manager?.message)
  assert.equal(typeof manager.source.x_source?.list_windows, 'function')
  assert.equal(manager.source.direct_scanout_guard, true)
  assert.equal(manager.source.x_error, null)
  assert.deepEqual(await manager.source.list_windows(), [])
  assert.equal(manager.proxy.list().length, 0)

  const injected = await manager.input.inject({ kind: 'motion', window: 'desktop-a/1/0x400001', x: 4, y: 5 })
  assert.equal(injected.ok, true, JSON.stringify(injected.errors))
  assert.equal(injected.path, 'core')
  assert.equal(injected.metadata.x, 4)
  assert.equal(manager.input.injected().length, 1)
  assert.equal(connection.sent.some((packet) => packet[0] === 41), true, 'core WarpPointer reached the X connection')

  const stopped = await manager.stop()
  assert.equal(stopped.ok, true)
  assert.equal(manager.stopped, true)
})

await test('invalid X connections are reported at construction time', () => {
  const bad_source = create_manager({
    config: config(),
    connection: { send: async () => null },
    listen: false,
  })
  assert.ok(bad_source instanceof Error)
  assert.ok(bad_source.message.includes('roundtrip'))

  const bad_proxy = create_manager({
    config: config(),
    source: { list_windows: async () => [] },
    proxy_connection: { send: 5 },
    listen: false,
  })
  assert.ok(bad_proxy instanceof Error)
  assert.ok(bad_proxy.message.includes('proxy'))

  const bad_input = create_manager({
    config: config(),
    source: { list_windows: async () => [] },
    inject_connection: {},
    listen: false,
  })
  assert.ok(bad_input instanceof Error)
  assert.ok(bad_input.message.includes('inject'))
})
