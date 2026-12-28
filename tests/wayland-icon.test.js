// wayland-icon — xdg_toplevel_icon_v1 pixel buffers become _NET_WM_ICON.

import { assert, test } from 'test:runner'
import { get_property } from 'rt:x11/server/properties.js'
import { root_window } from 'rt:x11/server/windows.js'
import { create_state } from '../src/server/state.js'
import {
  apply_icon_buffer_event,
  apply_icon_buffers,
  apply_icon_name,
  apply_icon_name_event,
  icon_property_bytes,
} from '../src/wayland/icon.js'

const setup = () => {
  const state = create_state({ width: 800, height: 600 })
  const window = {
    type: 'window',
    id: 700,
    parent: root_window(state).id,
    children: [],
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    borderWidth: 0,
    mapped: true,
    owner: 1,
    properties: new Map(),
    attributes: { overrideRedirect: false, eventMasks: new Map() },
  }
  state.resources.set(window.id, window)
  const entry = { id: 7, window }
  return { state, window, entry }
}

const pixels = (width, height, fill) => {
  const bytes = new Uint8Array(width * 4 * height)
  for (let index = 0; index < bytes.length; index += 4) {
    bytes[index] = fill[0]
    bytes[index + 1] = fill[1]
    bytes[index + 2] = fill[2]
    bytes[index + 3] = fill[3]
  }
  return bytes
}

await test('icon_property_bytes prefixes each ARGB image with its dimensions and drops stride padding', () => {
  const padded = new Uint8Array(24)
  padded.set([0x10, 0x20, 0x30, 0xff, 0x11, 0x21, 0x31, 0xfe], 0)
  padded.set([0xaa, 0xbb, 0xcc, 0xdd], 8)
  padded.set([0x40, 0x50, 0x60, 0x80, 0x41, 0x51, 0x61, 0x7f], 12)
  const property = icon_property_bytes([{
    width: 2,
    height: 2,
    stride: 12,
    bytes: padded,
  }])
  const view = new DataView(property.buffer)
  assert.equal(view.getUint32(0, true), 2)
  assert.equal(view.getUint32(4, true), 2)
  assert.equal(view.getUint32(8, true), 0xff302010)
  assert.equal(view.getUint32(12, true), 0xfe312111)
  assert.equal(view.getUint32(16, true), 0x80605040)
  assert.equal(view.getUint32(20, true), 0x7f615141)
})

await test('icon pixel buffers set _NET_WM_ICON as CARDINAL 32 data', () => {
  const { state, window } = setup()
  const bytes = pixels(2, 2, [0x11, 0x22, 0x33, 0xff])
  apply_icon_buffers(state, window, [{ width: 2, height: 2, stride: 8, bytes }])
  const property = get_property(window, state.atoms.intern('_NET_WM_ICON'))
  assert.ok(property !== null)
  assert.equal(property.type, state.atoms.intern('CARDINAL'))
  assert.equal(property.format, 32)
  const view = new DataView(property.data.buffer, property.data.byteOffset, property.data.byteLength)
  assert.equal(view.getUint32(0, true), 2)
  assert.equal(view.getUint32(4, true), 2)
  assert.equal(view.getUint32(8, true), 0xff332211)
  apply_icon_buffers(state, window, [])
  assert.equal(get_property(window, state.atoms.intern('_NET_WM_ICON')), null, 'clearing removes the property')
})

await test('icon events accumulate buffers by size/scale and clear the window icon', () => {
  const { state, entry, window } = setup()
  const first = pixels(2, 2, [1, 2, 3, 255])
  apply_icon_buffer_event(state, entry, { b: 5, width: 2, height: 2, stride: 8, format: 0, c: 1 }, first)
  const property = get_property(window, state.atoms.intern('_NET_WM_ICON'))
  assert.equal(new DataView(property.data.buffer, property.data.byteOffset, 8).getUint32(0, true), 2)
  apply_icon_buffer_event(state, entry, { b: -1, width: 0, height: 0, stride: 0, format: 0, c: 0 }, null)
  assert.equal(get_property(window, state.atoms.intern('_NET_WM_ICON')), null)
  assert.equal(entry.icon.buffers.size, 0)
})

await test('icon names become _NET_WM_ICON_NAME and clear when empty', () => {
  const { state, entry, window } = setup()
  apply_icon_name(state, window, 'org.example.App')
  const property = get_property(window, state.atoms.intern('_NET_WM_ICON_NAME'))
  assert.equal(property.type, state.atoms.intern('UTF8_STRING'))
  assert.equal(new TextDecoder().decode(property.data), 'org.example.App')
  apply_icon_name_event(state, entry, { text: '' })
  assert.equal(get_property(window, state.atoms.intern('_NET_WM_ICON_NAME')), null)
})
