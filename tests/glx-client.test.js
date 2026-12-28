// glx-client — the ES profile ANGLE needs and the drawable a pbuffer promises.

import { assert, test } from 'test:runner'
import { GLX, GLX_STRING } from 'rt:x11/server/protocol/glx.js'
import { CORE, ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { open_client, request, send, u32 } from './wire.js'

const PBUFFER_WIDTH = 0x8041
const PBUFFER_HEIGHT = 0x8040

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const u32_at = (bytes, at) => view(bytes).getUint32(at, true)
const u16_at = (bytes, at) => view(bytes).getUint16(at, true)

const major = (state) => state.byName.get('GLX').major

const server_string = (state, client, name) =>
  send(state, client, request(major(state), GLX.QueryServerString, [...u32(0), ...u32(name)])).bytes

const string_of = (bytes) => {
  const length = u32_at(bytes, 12) - 1
  return new TextDecoder().decode(bytes.subarray(32, 32 + length))
}

const pbuffer_body = (pbuffer, config, width, height) => [
  ...u32(0),
  ...u32(config),
  ...u32(pbuffer),
  ...u32(2),
  ...u32(PBUFFER_WIDTH),
  ...u32(width),
  ...u32(PBUFFER_HEIGHT),
  ...u32(height),
]

await test('GLX advertises the ES profile extensions ANGLE requires', () => {
  const { state, client } = open_client()
  const extensions = string_of(server_string(state, client, GLX_STRING.Extensions))
  assert.ok(extensions.split(' ').includes('GLX_EXT_create_context_es_profile'))
  assert.ok(extensions.split(' ').includes('GLX_EXT_create_context_es2_profile'))
  assert.ok(extensions.split(' ').includes('GLX_ARB_create_context'))
})

await test('a pbuffer is a resource GetGeometry can measure', () => {
  const { state, client } = open_client()
  const pbuffer = client.base | 0x200
  const config = state.screen.rootVisual
  assert.equal(
    send(state, client, request(major(state), GLX.CreatePbuffer, pbuffer_body(pbuffer, config, 64, 32))),
    null,
  )

  const record = state.resources.get(pbuffer)
  assert.ok(record !== undefined, 'the pbuffer is an X resource')
  assert.equal(record.type, 'pixmap')
  assert.equal(record.width, 64)
  assert.equal(record.height, 32)

  const bytes = send(state, client, request(CORE.GetGeometry, 0, [...u32(pbuffer)])).bytes
  assert.equal(bytes[0], 1, 'GetGeometry replies')
  assert.equal(u16_at(bytes, 16), 64, 'pbuffer width')
  assert.equal(u16_at(bytes, 18), 32, 'pbuffer height')
})

await test('DestroyPbuffer frees the drawable resource', () => {
  const { state, client } = open_client()
  const pbuffer = client.base | 0x201
  send(state, client, request(major(state), GLX.CreatePbuffer, pbuffer_body(pbuffer, state.screen.rootVisual, 8, 8)))
  assert.equal(send(state, client, request(major(state), GLX.DestroyPbuffer, [...u32(pbuffer)])), null)
  assert.equal(state.resources.has(pbuffer), false)
  const bytes = send(state, client, request(CORE.GetGeometry, 0, [...u32(pbuffer)])).bytes
  assert.equal(bytes[0], 0, 'GetGeometry on a freed pbuffer is an error')
  assert.equal(bytes[1], ERROR.Drawable)
})
