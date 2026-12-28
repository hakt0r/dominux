// input-query — XIQueryPointer reports coordinates relative to the whole
// ancestor chain and names the child under the pointer.

import { assert, test } from 'test:runner'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT } from 'rt:x11/server/protocol/xinput.js'
import { create_window } from 'rt:x11/server/windows.js'
import { named_body, open_client, request, send, u16, u32 } from './wire.js'

const MASTER_POINTER = 2
const SLOT = 65536

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const major_of = (state, client) =>
  send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes[9]

const add_window = (state, client, parent, id, box) => {
  const record = create_window(state, client, parent, id, {
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    borderWidth: 0,
    depth: 24,
    windowClass: 1,
    visual: state.screen.rootVisual,
    attributes: {},
  })
  record.mapped = true
  return record
}

await test('XIQueryPointer subtracts every ancestor origin and returns the child', () => {
  const { state, client } = open_client()
  const major = major_of(state, client)
  const root = state.resources.get(state.screen.root)
  const parent = add_window(state, client, root, client.base | 0x300, { x: 50, y: 40, width: 200, height: 100 })
  const child = add_window(state, client, parent, client.base | 0x301, { x: 10, y: 20, width: 80, height: 60 })
  state.input.pointer.x = 75
  state.input.pointer.y = 65

  const parentReply =
    send(state, client, request(major, XINPUT.XIQueryPointer, [...u32(parent.id), ...u16(MASTER_POINTER), ...u16(0)]))
      .bytes
  const p = view(parentReply)
  assert.equal(p.getUint32(12, true), child.id, 'the child below the parent is reported')
  assert.equal(p.getInt32(24, true), 25 * SLOT, 'window x subtracts the parent origin')
  assert.equal(p.getInt32(28, true), 25 * SLOT, 'window y subtracts the parent origin')

  const childReply =
    send(state, client, request(major, XINPUT.XIQueryPointer, [...u32(child.id), ...u16(MASTER_POINTER), ...u16(0)]))
      .bytes
  const c = view(childReply)
  assert.equal(c.getUint32(12, true), 0, 'the leaf has no child')
  assert.equal(c.getInt32(24, true), 15 * SLOT, 'window x subtracts the nested ancestor chain')
  assert.equal(c.getInt32(28, true), 5 * SLOT, 'window y subtracts the nested ancestor chain')
})
