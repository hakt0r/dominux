// launcher keymap — core X keycodes to the keysyms the reducer understands.

import { assert, test } from 'test:runner'
import { create_key_translator, key_message, keysym_for, keysym_text } from '../src/launcher/keymap.js'

const mapping = {
  first: 8,
  per: 2,
  keysyms: [
    0x61,
    0x41, // keycode 8: a A
    0xff09,
    0xfe20, // keycode 9: Tab, Shift+Tab
    0xff0d,
    0xff0d, // keycode 10: Return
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

test('an empty shifted level falls back to the base level', () => {
  const sparse = { first: 8, per: 4, keysyms: [0xff09, 0, 0, 0] }
  assert.equal(keysym_for(sparse, 8, 0x01), 0xff09)
  assert.equal(keysym_for(sparse, 8, 0x81), 0xff09)
  const shift_tab = { first: 8, per: 2, keysyms: [0xff09, 0] }
  assert.equal(keysym_for(shift_tab, 8, 0), 0xff09)
  assert.equal(keysym_for(shift_tab, 8, 0x01), 0xff09)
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

const fourLevel = {
  first: 8,
  per: 4,
  keysyms: [
    0x61,
    0x41,
    0xe6,
    0xc6, // a A æ Æ
    0xf6,
    0xd6,
    0xfe57,
    0xfe58, // ö Ö dead_diaeresis dead_abovering
    0x65,
    0x45,
    0x20ac,
    0, // e E €
    0xfe51,
    0,
    0,
    0, // dead_acute
  ],
}

test('four-level mappings select the level from Shift and Mod5', () => {
  assert.equal(keysym_for(fourLevel, 8, 0), 0x61)
  assert.equal(keysym_for(fourLevel, 8, 0x01), 0x41)
  assert.equal(keysym_for(fourLevel, 8, 0x80), 0xe6)
  assert.equal(keysym_for(fourLevel, 8, 0x81), 0xc6)
  assert.equal(keysym_for(fourLevel, 10, 0x80), 0x20ac)
  assert.equal(keysym_text(keysym_for(fourLevel, 10, 0x80)), '€')
})

test('the translator composes dead keys for internal text fields', () => {
  const translator = create_key_translator()
  assert.deepEqual(translator.key(fourLevel, { keycode: 8, state: 0x80 }), {
    type: 'key',
    keyval: 0xe6,
    state: 0x80,
    text: 'æ',
  })
  assert.equal(translator.key(fourLevel, { keycode: 10, state: 0x80 }).text, '€')
  const dead = translator.key(fourLevel, { keycode: 11, state: 0 })
  assert.equal(dead.keyval, 0xfe51)
  assert.equal(dead.text, '')
  const composed = translator.key(fourLevel, { keycode: 8, state: 0 })
  assert.equal(composed.text, 'á')
  assert.equal(translator.key(fourLevel, { keycode: 9, state: 0x80 }).text, '')
  assert.equal(translator.key(fourLevel, { keycode: 8, state: 0 }).text, 'ä')
})
