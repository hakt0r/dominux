// Integration: the connection core runs without a socket. A hand-built setup
// packet opens a client, then requests drive setup, core, BIG-REQUESTS framing
// and the error path.

import { test, assert } from 'test:runner'
import { ROOT_WINDOW } from '../src/server/state.js'
import { CORE, ERROR } from '../src/protocol/opcodes.js'
import {
  big_request,
  named_body,
  open_client,
  request,
  send,
  truncated_big_request,
  u16,
  u32,
  i16,
} from './wire.js'

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const assert_reply = (output, { error = false } = {}) => {
  assert.ok(output !== null, 'expected a reply packet')
  const bytes = output.bytes
  assert.equal(bytes[0], error ? 0 : 1, 'reply type byte')
  assert.equal(bytes.length % 4, 0, 'reply length is word aligned')
  return bytes
}

await test('setup succeeds with the negotiated id space', () => {
  const { client, setup } = open_client()

  assert.ok(setup !== null, 'setup produced output')
  const bytes = setup.bytes
  const view = view_of(bytes)
  assert.equal(bytes[0], 1, 'setup success byte')
  assert.equal(view.getUint16(2, true), 11, 'protocol major')
  assert.equal(view.getUint32(12, true), 0x200000, 'advertised idBase')
  assert.equal(client.base, 0x200000, 'client id base')
  assert.equal(bytes.length % 4, 0, 'setup length is word aligned')
})

await test('core requests answer with well-formed replies', () => {
  const { state, client } = open_client()

  assert.equal(send(state, client, request(CORE.MapWindow, 0, u32(ROOT_WINDOW))), null)

  const geometry = assert_reply(send(state, client, request(CORE.GetGeometry, 0, u32(ROOT_WINDOW))))
  assert.equal(view_of(geometry).getUint32(36, true), ROOT_WINDOW, 'geometry root')

  const intern = assert_reply(send(state, client, request(CORE.InternAtom, 0, named_body('WM_NAME'))))
  const atom = view_of(intern).getUint32(32, true)
  assert.ok(atom !== 0, 'InternAtom returns a nonzero atom')

  const name = assert_reply(send(state, client, request(CORE.GetAtomName, 0, u32(atom))))
  const name_length = view_of(name).getUint16(32, true)
  const name_text = new TextDecoder().decode(name.subarray(56, 56 + name_length))
  assert.equal(name_text, 'WM_NAME', 'GetAtomName round-trips the atom')

  const big = assert_reply(send(state, client, request(CORE.QueryExtension, 0, named_body('BIG-REQUESTS'))))
  assert.equal(big[32], 1, 'BIG-REQUESTS is present')
  assert.ok(big[33] >= 128, 'BIG-REQUESTS has an extension major opcode')

  const xfixes = assert_reply(send(state, client, request(CORE.QueryExtension, 0, named_body('XFIXES'))))
  assert.equal(xfixes[32], 1, 'XFIXES is present')
  assert.ok(xfixes[33] >= 128, 'XFIXES has an extension major opcode')
  assert.equal(xfixes[34], 87, 'XFIXES firstEvent')
  assert.equal(xfixes[35], 151, 'XFIXES firstError')

  const enabled = assert_reply(send(state, client, request(big[33], 0, u32(0))))
  assert.ok(view_of(enabled).getUint32(32, true) > 0, 'BIG-REQUESTS enables a larger ceiling')

  assert_reply(send(state, client, request(CORE.GetWindowAttributes, 0, u32(ROOT_WINDOW))))
})

await test('a client window reports its geometry and disappears on destroy', () => {
  const { state, client } = open_client()
  const id = client.base | 1

  const created = send(state, client, request(CORE.CreateWindow, 0, [
    ...u32(id),
    ...u32(ROOT_WINDOW),
    ...i16(0),
    ...i16(0),
    ...u16(100),
    ...u16(50),
    ...u16(0),
    ...u16(1),
    ...u32(0),
    ...u32(0),
  ]))
  assert.equal(created, null, 'CreateWindow is bodiless')

  const geometry = assert_reply(send(state, client, request(CORE.GetGeometry, 0, u32(id))))
  assert.equal(view_of(geometry).getUint16(44, true), 100, 'window width')
  assert.equal(view_of(geometry).getUint16(46, true), 50, 'window height')

  assert.equal(send(state, client, request(CORE.DestroyWindow, 0, u32(id))), null)

  const gone = assert_reply(send(state, client, request(CORE.GetGeometry, 0, u32(id))), { error: true })
  assert.equal(gone[1], ERROR.Drawable, 'destroyed window is no longer a drawable')
})

await test('a BIG-REQUESTS frame is consumed without closing the connection', () => {
  const { state, client } = open_client()
  const packet = big_request(CORE.NoOperation, 0, new Array(40).fill(0))

  assert.equal(packet.length, 48, 'twelve words including the big length')
  assert.equal(send(state, client, packet), null, 'NoOperation has no reply')
  assert.equal(client.closed, false, 'the client survives a big frame')

  const reply = assert_reply(send(state, client, request(CORE.GetGeometry, 0, u32(ROOT_WINDOW))))
  assert.equal(reply[0], 1, 'the connection still answers requests')
})

await test('a zero length request with a short big length closes the client', () => {
  const { state, client } = open_client()
  const output = send(state, client, truncated_big_request(CORE.NoOperation, 0, 1))

  const error = assert_reply(output, { error: true })
  assert.equal(error[1], ERROR.Length, 'BadLength is reported')
  assert.equal(client.closed, true, 'the client is terminated')
})
