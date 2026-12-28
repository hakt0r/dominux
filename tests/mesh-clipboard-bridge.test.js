// mesh-clipboard-bridge — X selection window adapter and peer/session relay
// bridging for opt-in text clipboard.

import { assert, test } from 'test:runner'
import { u32_at } from 'rt:x11/wire.js'
import { create_clipboard_bridge, create_x_clipboard_adapter } from '../src/mesh/clipboard-bridge.js'
import { CAP_CLIPBOARD } from '../src/mesh/protocol.js'

const WINDOW = 0x401000
const ROOT = 0x7b
const CREATE_WINDOW = 1
const DESTROY_WINDOW = 4
const SELECT_INPUT = 2
const CHANGE_PROPERTY = 18
const SET_SELECTION_OWNER = 22
const GET_SELECTION_OWNER = 23
const GET_PROPERTY = 20

const property_reply = (bytes) => {
  const padded = bytes.length + ((4 - (bytes.length & 3)) & 3)
  const out = new Uint8Array(32 + padded)
  out[0] = 1
  out[1] = 8
  const view = new DataView(out.buffer)
  view.setUint32(8, 0x111, true)
  view.setUint32(16, bytes.length, true)
  out.set(bytes, 32)
  return out
}

const fake_connection = () => {
  const atoms = new Map()
  let next_atom = 0x100
  const sent = []
  const connection = {
    root: ROOT,
    id_base: 0x400000,
    sent,
    atom_of(name) {
      if (!atoms.has(name)) atoms.set(name, next_atom++)
      return atoms.get(name)
    },
    async intern_atoms(names) {
      const out = {}
      for (const name of names) out[name] = connection.atom_of(name)
      return out
    },
    async send(packet) {
      sent.push(packet)
      return packet.length
    },
    async roundtrip(packet) {
      if (packet[0] === GET_PROPERTY) return property_reply(new TextEncoder().encode('x'))
      if (packet[0] === GET_SELECTION_OWNER) {
        const reply = new Uint8Array(32)
        reply[0] = 1
        return reply
      }
      const reply = new Uint8Array(32)
      reply[0] = 1
      return reply
    },
  }
  return connection
}

const fake_session = (id) => {
  const calls = []
  return {
    peer: { id, allowClipboard: true },
    caps: [CAP_CLIPBOARD],
    phase: 'ready',
    calls,
    send_clipboard_offer: (request) => {
      calls.push(['offer', request])
      return { ok: true }
    },
    send_clipboard_request: (request) => {
      calls.push(['request', request])
      return { ok: true }
    },
  }
}

await test('the X clipboard adapter creates its selection window and closes it', async () => {
  const connection = fake_connection()
  const adapter = await create_x_clipboard_adapter(connection, { window: WINDOW, max_bytes: 64 })
  assert.ok(!(adapter instanceof Error), adapter?.message)
  assert.equal(adapter.window(), WINDOW)
  const created = connection.sent.find((packet) => packet[0] === CREATE_WINDOW)
  assert.ok(created !== undefined)
  assert.equal(u32_at(created, 4), WINDOW)
  assert.equal(u32_at(created, 8), ROOT)
  assert.equal(connection.sent.some((packet) => packet[0] === SELECT_INPUT), true)
  const published = await adapter.publish({ text: 'hello' })
  assert.equal(published.ok, true)
  assert.equal(connection.sent.some((packet) => packet[0] === SET_SELECTION_OWNER), true)
  await adapter.close()
  assert.equal(connection.sent.some((packet) => packet[0] === DESTROY_WINDOW), true)
  const owner = await adapter.owner('CLIPBOARD')
  assert.equal(owner.ok, true)
  assert.equal(owner.owner, 0)
  assert.ok(await create_x_clipboard_adapter({}) instanceof Error)
})

await test('peer offers trigger requests and data claims the local X selection', async () => {
  const connection = fake_connection()
  const adapter = await create_x_clipboard_adapter(connection, { window: WINDOW })
  const session = fake_session('laptop')
  const bridge = create_clipboard_bridge({
    x_clipboard: adapter,
    sessions: () => [session],
  })
  assert.equal(bridge.allow_peer('laptop', true).ok, true)
  const offer = await bridge.on_offer({ peer: 'laptop', selection: 'CLIPBOARD', mimes: ['UTF8_STRING'] })
  assert.equal(offer.ok, true)
  assert.equal(offer.requested, true)
  assert.deepEqual(session.calls[0], ['request', { selection: 'CLIPBOARD', mime: 'UTF8_STRING' }])
  const data = await bridge.on_data({
    peer: 'laptop',
    selection: 'CLIPBOARD',
    mime: 'UTF8_STRING',
    data: 'from-remote',
  })
  assert.equal(data.ok, true)
  assert.equal(data.published, true)
  assert.equal(bridge.text('CLIPBOARD'), 'from-remote')
  assert.equal(adapter.local('CLIPBOARD').text, 'from-remote')
  assert.equal(connection.sent.some((packet) => packet[0] === SET_SELECTION_OWNER), true)
  const request = bridge.on_request({ peer: 'laptop', selection: 'CLIPBOARD', mime: 'UTF8_STRING' })
  assert.equal(request.ok, true)
  assert.equal(request.data, 'from-remote')
  const refused = await bridge.on_offer({ peer: 'ghost', selection: 'CLIPBOARD', mimes: ['UTF8_STRING'] })
  assert.equal(refused.ok, false)
  await bridge.close()
  assert.equal(connection.sent.some((packet) => packet[0] === DESTROY_WINDOW), true)
})

await test('local text publishes to X and is offered to allowed ready peers', async () => {
  const connection = fake_connection()
  const adapter = await create_x_clipboard_adapter(connection, { window: WINDOW })
  const peer = fake_session('laptop')
  const disallowed = fake_session('phone')
  disallowed.peer.allowClipboard = false
  const bridge = create_clipboard_bridge({
    x_clipboard: adapter,
    sessions: () => [peer, disallowed],
  })
  bridge.allow_peer('laptop', true)
  bridge.allow_peer('phone', true)
  const set = await bridge.set_local_text({ selection: 'CLIPBOARD', mime: 'UTF8_STRING', text: 'local copy' })
  assert.equal(set.ok, true, JSON.stringify(set.errors))
  assert.equal(set.published, true)
  assert.equal(set.broadcast.sent.length, 1)
  assert.equal(set.broadcast.sent[0], 'laptop')
  assert.deepEqual(peer.calls.at(-1), ['offer', { selection: 'CLIPBOARD', mimes: ['UTF8_STRING'] }])
  assert.equal(disallowed.calls.length, 0)
  assert.equal(adapter.local('CLIPBOARD').text, 'local copy')
  const local = await bridge.on_local_data({ selection: 'PRIMARY', mime: 'UTF8_STRING', text: 'selected' })
  assert.equal(local.ok, true)
  assert.equal(bridge.text('PRIMARY'), 'selected')
  assert.deepEqual(peer.calls.at(-1), ['offer', { selection: 'PRIMARY', mimes: ['UTF8_STRING'] }])
  const changed = await bridge.refresh({ force: true })
  assert.equal(changed.ok, true)
  assert.equal(changed.requested, false)
  await bridge.close()
})
