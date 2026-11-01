// launcher keys — the popup's key messages as the launcher's events.

import { test, assert } from 'test:runner'
import { KEYVAL, key_event } from '../src/launcher/keys.js'

const key = (keyval, state = 0, text = '') => key_event({ keyval, state, text })

test('enter runs, tab advances and shift+tab retreats', () => {
  assert.deepEqual(key(KEYVAL.RETURN), { type: 'run' })
  assert.deepEqual(key(KEYVAL.KP_ENTER), { type: 'run' })
  assert.deepEqual(key(KEYVAL.TAB), { type: 'next' })
  assert.deepEqual(key(KEYVAL.TAB, 1), { type: 'next' })
  assert.deepEqual(key(KEYVAL.LEFT_TAB), { type: 'prev' })
})

test('editing and dismissal map onto their commands', () => {
  assert.deepEqual(key(KEYVAL.BACKSPACE), { type: 'backspace' })
  assert.deepEqual(key(KEYVAL.ESCAPE), { type: 'dismiss' })
  assert.deepEqual(key(KEYVAL.LEFT), { type: 'prev' })
  assert.deepEqual(key(KEYVAL.RIGHT), { type: 'next' })
})

test('arrows and paging step the cursor', () => {
  assert.deepEqual(key(KEYVAL.UP), { type: 'step', delta: -1 })
  assert.deepEqual(key(KEYVAL.DOWN), { type: 'step', delta: 1 })
  assert.deepEqual(key(KEYVAL.PAGE_UP), { type: 'step', delta: -5 })
  assert.deepEqual(key(KEYVAL.PAGE_DOWN), { type: 'step', delta: 5 })
  assert.deepEqual(key(KEYVAL.HOME), { type: 'select', index: 0 })
  assert.equal(key(KEYVAL.END).type, 'select')
})

test('a printable character appends to the current query', () => {
  assert.deepEqual(key(0x74, 0, 't'), { type: 'append', text: 't' })
  assert.deepEqual(key(0xdf, 0, 'ß'), { type: 'append', text: 'ß' })
  assert.deepEqual(key(0, 0, 'term'), { type: 'append', text: 'term' })
})

test('control and alt combos are not text', () => {
  assert.equal(key(0x63, 4, 'c'), null)
  assert.equal(key(0x63, 8, 'c'), null)
  assert.equal(key(0, 0, ''), null)
  assert.equal(key(KEYVAL.UP, 4, '').type, 'step')
  assert.equal(key_event({}), null)
})
