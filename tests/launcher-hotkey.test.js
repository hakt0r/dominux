// launcher hotkey — Super+d is looked up from the X keyboard map, grabbed on
// the root window for every lock modifier combination, and translated as a
// toggle whether the launcher is hidden or holds the keyboard.

import { assert, test } from 'test:runner'
import { create_command } from '../src/launcher/command.js'
import {
  D_KEYSYMS,
  grab_key,
  hotkey_requests,
  is_toggle_key,
  keycodes_for,
  modifier_combinations,
  MOD4_MASK,
  ungrab_key,
} from '../src/launcher/hotkey.js'
import { key_event } from '../src/launcher/keys.js'
import { valid_actions, valid_objects } from '../src/launcher/model.js'

const mapping = (rows, first = 8) => ({
  first,
  per: 2,
  keysyms: rows.flat(),
})

test('the d keycode is found in either of the first two levels', () => {
  const map = mapping([
    [0x61, 0x41],
    [0x64, 0x44],
    [0x65, 0x45],
    [0, 0x64],
  ])
  assert.deepEqual(keycodes_for(map), [9, 11])
  assert.deepEqual(keycodes_for(mapping([[0x61, 0x41]])), [])
  assert.deepEqual(keycodes_for({ per: 0, keysyms: [] }), [])
  assert.deepEqual(keycodes_for(null), [])
  assert.deepEqual(D_KEYSYMS, [0x64, 0x44])
})

test('the modifier combinations cover lock and numlock', () => {
  assert.deepEqual(modifier_combinations(), [0x40, 0x42, 0x50, 0x52])
  assert.deepEqual(modifier_combinations(0x08), [0x08, 0x0a, 0x18, 0x1a])
})

test('a grab packet carries the root window, modifier mask and keycode', () => {
  const packet = grab_key({ window: 0x100, keycode: 9, modifiers: 0x42 })
  assert.equal(packet.length, 16)
  assert.equal(packet[0], 33)
  assert.equal(packet[1], 0)
  assert.equal(packet[2] | (packet[3] << 8), 4)
  const view = new DataView(packet.buffer)
  assert.equal(view.getUint32(4, true), 0x100)
  assert.equal(view.getUint16(8, true), 0x42)
  assert.equal(packet[10], 9)
  assert.equal(packet[11], 1)
  assert.equal(packet[12], 1)
})

test('an ungrab packet carries the keycode in the request header', () => {
  const packet = ungrab_key({ window: 0x100, keycode: 9, modifiers: 0x40 })
  assert.equal(packet.length, 12)
  assert.equal(packet[0], 34)
  assert.equal(packet[1], 9)
  const view = new DataView(packet.buffer)
  assert.equal(view.getUint32(4, true), 0x100)
  assert.equal(view.getUint16(8, true), 0x40)
})

test('the request list grabs every keycode and modifier combination', () => {
  const wanted = hotkey_requests(mapping([[0x61, 0x41], [0x64, 0x44]]), 0x100)
  assert.deepEqual(wanted.keycodes, [9])
  assert.equal(wanted.packets.length, 4)
  assert.ok(wanted.packets.every((packet) => packet[0] === 33 && packet[10] === 9))
  assert.deepEqual(
    wanted.packets.map((packet) => new DataView(packet.buffer).getUint16(8, true)),
    modifier_combinations(),
  )
})

test('Super+d is a toggle while a plain d stays text', () => {
  assert.equal(is_toggle_key(0x64, MOD4_MASK), true)
  assert.equal(is_toggle_key(0x64, MOD4_MASK | 0x02 | 0x10), true)
  assert.equal(is_toggle_key(0x44, MOD4_MASK), true)
  assert.equal(is_toggle_key(0x64, 0), false)
  assert.equal(is_toggle_key(0x78, MOD4_MASK), false)
  assert.deepEqual(key_event({ keyval: 0x64, state: MOD4_MASK, text: 'd' }), { type: 'toggle' })
  assert.deepEqual(key_event({ keyval: 0x64, state: 0, text: 'd' }), { type: 'append', text: 'd' })
  assert.equal(key_event({ keyval: 0x78, state: MOD4_MASK, text: 'x' }), null)
})

test('a toggle event closes the launcher even while a form is open', () => {
  const objects = valid_objects([{ id: 'f', type: 'file', label: 'notes.txt' }])
  const actions = valid_actions([
    { id: 'open', label: 'Open', types: ['file'] },
    { id: 'rename', label: 'Rename', types: ['file'], fields: [{ name: 'name', label: 'New name' }] },
  ])
  const command = create_command({ objects, actions })
  command.key({ type: 'query', text: 'notes' })
  command.key({ type: 'next' })
  command.key({ type: 'query', text: 'rename' })
  command.key({ type: 'run' })
  assert.ok(command.view().panes[1].form !== null)
  assert.deepEqual(command.key({ type: 'toggle' }), { changed: false, effect: { type: 'close' } })
})
