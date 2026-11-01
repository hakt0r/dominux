// launcher keymap — core X keycodes to the keysyms the reducer understands.

import { test, assert } from 'test:runner'
import { key_message, keysym_for, keysym_text } from '../src/launcher/keymap.js'

const mapping = {
  first: 8,
  per: 2,
  keysyms: [
    0x61, 0x41, // keycode 8: a A
    0xff09, 0xfe20, // keycode 9: Tab, Shift+Tab
    0xff0d, 0xff0d, // keycode 10: Return
  ],
}

test('the keysym follows the keycode and the shift bit', () => {
  assert.equal(keysym_for(mapping, 8, 0), 0x61)
  assert.equal(keysym_for(mapping, 8, 1), 0x41)
  assert.equal(keysym_for(mapping, 9, 0), 0xff09)
  assert.equal(keysym_for(mapping, 9, 1), 0xfe20)
  assert.equal(keysym_for(mapping, 99, 0), 0)
  assert.equal(keysym_for({ first: 8, per: 0, keysyms: [] }, 8, 0), 0)
})

test('a one-column map ignores shift instead of reading past the end', () => {
  const single = { first: 8, per: 1, keysyms: [0x62] }
  assert.equal(keysym_for(single, 8, 0), 0x62)
  assert.equal(keysym_for(single, 8, 1), 0x62)
})

test('text covers ASCII, Latin-1 and the 0x01000000 Unicode keysyms', () => {
  assert.equal(keysym_text(0x74), 't')
  assert.equal(keysym_text(0x20), ' ')
  assert.equal(keysym_text(0xe9), 'é')
  assert.equal(keysym_text(0x010003b1), 'α')
  assert.equal(keysym_text(0xff0d), '')
  assert.equal(keysym_text(0), '')
})

test('a key event becomes the message the reducer already consumes', () => {
  assert.deepEqual(key_message(mapping, { keycode: 8, state: 0 }), { type: 'key', keyval: 0x61, state: 0, text: 'a' })
  assert.deepEqual(key_message(mapping, { keycode: 10, state: 0 }), { type: 'key', keyval: 0xff0d, state: 0, text: '' })
})
