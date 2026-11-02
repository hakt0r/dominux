// hosts — ChangeHosts, ListHosts and SetAccessControl over the wire.

import { test, assert } from 'test:runner'
import { CORE, ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { open_client, request, send, u16 } from './wire.js'

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const change_hosts = (state, client, mode, family, bytes) =>
  send(state, client, request(CORE.ChangeHosts, mode, [family, 0, ...u16(bytes.length), ...bytes]))

const list_hosts = (state, client) =>
  send(state, client, request(CORE.ListHosts, 0)).bytes

const read_entries = (reply, count) => {
  const entries = []
  let offset = 32
  for (let i = 0; i < count; i++) {
    const length = view_of(reply).getUint16(offset + 2, true)
    entries.push({
      family: reply[offset],
      address: [...reply.subarray(offset + 4, offset + 4 + length)].join('.'),
    })
    offset += 4 + ((length + 3) & ~3)
  }
  return entries
}

await test('ListHosts starts empty with access control enabled', () => {
  const { state, client } = open_client()
  const reply = list_hosts(state, client)
  assert.equal(reply[0], 1, 'reply type')
  assert.equal(reply[1], 1, 'access control enabled')
  assert.equal(view_of(reply).getUint16(8, true), 0, 'no hosts')
})

await test('an inserted internet host is listed and then removed', () => {
  const { state, client } = open_client()
  const inserted = change_hosts(state, client, 0, 0, [192, 0, 2, 7])
  assert.equal(inserted, null, 'insert has no reply')
  let reply = list_hosts(state, client)
  assert.equal(view_of(reply).getUint16(8, true), 1, 'one host')
  assert.deepEqual(read_entries(reply, 1), [{ family: 0, address: '192.0.2.7' }])

  change_hosts(state, client, 1, 0, [192, 0, 2, 7])
  reply = list_hosts(state, client)
  assert.equal(view_of(reply).getUint16(8, true), 0, 'the host is gone')
})

await test('SetAccessControl toggles the reported mode', () => {
  const { state, client } = open_client()
  send(state, client, request(CORE.SetAccessControl, 0))
  assert.equal(state.access.enabled, false)
  assert.equal(list_hosts(state, client)[1], 0, 'disabled mode is reported')
  send(state, client, request(CORE.SetAccessControl, 1))
  assert.equal(state.access.enabled, true)
  assert.equal(list_hosts(state, client)[1], 1, 'enabled mode is reported')
})

await test('an unknown family and a bad SetAccessControl mode are BadValue', () => {
  const { state, client } = open_client()
  const family = change_hosts(state, client, 0, 9, [1, 2, 3, 4]).bytes
  assert.equal(family[0], 0, 'error packet')
  assert.equal(family[1], ERROR.Value, 'BadValue for the family')
  const mode = send(state, client, request(CORE.SetAccessControl, 2)).bytes
  assert.equal(mode[1], ERROR.Value, 'BadValue for the mode')
})
