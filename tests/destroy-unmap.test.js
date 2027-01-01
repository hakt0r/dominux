// destroy-unmap — destroying a mapped window reports UnmapNotify before
// DestroyNotify, as Xorg does; scrot's edge selection blocks on both events.

import { assert, test } from 'test:runner'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { i16, open_client, request, send, u16, u32 } from './wire.js'

const EVENT = Object.freeze({ DestroyNotify: 17, UnmapNotify: 18 })
const CW_EVENT_MASK = 0x800
const STRUCTURE_NOTIFY = 0x20000
const SUBSTRUCTURE_NOTIFY = 0x80000

const event_packet = (type, sequence, event, window) => {
  const bytes = new Uint8Array(32)
  const view = new DataView(bytes.buffer)
  view.setUint8(0, type)
  view.setUint16(2, sequence, true)
  view.setUint32(4, event, true)
  view.setUint32(8, window, true)
  return bytes
}

const select = (state, client, window, mask) =>
  send(state, client, request(CORE.ChangeWindowAttributes, 0, [...u32(window), ...u32(CW_EVENT_MASK), ...u32(mask)]))

const create = (state, client, id, parent) =>
  send(state, client, request(CORE.CreateWindow, 0, [
    ...u32(id), ...u32(parent), ...i16(10), ...i16(20), ...u16(40), ...u16(30), ...u16(0), ...u16(1),
    ...u32(0), ...u32(CW_EVENT_MASK), ...u32(STRUCTURE_NOTIFY),
  ]))

const bytes_of = (output) => (output === null ? [] : [...output.bytes])

await test('DestroyWindow of a mapped window sends UnmapNotify before DestroyNotify to window and parent', () => {
  const { state, client } = open_client()
  const root = state.screen.root
  const win = client.base | 1
  select(state, client, root, SUBSTRUCTURE_NOTIFY)
  create(state, client, win, root)
  send(state, client, request(CORE.MapWindow, 0, [...u32(win)]))
  const output = send(state, client, request(CORE.DestroyWindow, 0, [...u32(win)]))
  assert.deepEqual(bytes_of(output), [
    ...event_packet(EVENT.UnmapNotify, 4, win, win),
    ...event_packet(EVENT.UnmapNotify, 4, root, win),
    ...event_packet(EVENT.DestroyNotify, 4, win, win),
    ...event_packet(EVENT.DestroyNotify, 4, root, win),
  ])
})

await test('DestroyWindow of an unmapped window sends DestroyNotify only', () => {
  const { state, client } = open_client()
  const root = state.screen.root
  const win = client.base | 1
  select(state, client, root, SUBSTRUCTURE_NOTIFY)
  create(state, client, win, root)
  const output = send(state, client, request(CORE.DestroyWindow, 0, [...u32(win)]))
  assert.deepEqual(bytes_of(output), [
    ...event_packet(EVENT.DestroyNotify, 3, win, win),
    ...event_packet(EVENT.DestroyNotify, 3, root, win),
  ])
})
