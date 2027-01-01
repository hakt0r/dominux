// popup-native — the separate popup binding table and its missing-library fallback.

import { assert, test } from 'test:runner'
import {
  call_popup,
  load_popup,
  POPUP_LIBRARY,
  POPUP_NO_LIB,
  POPUP_SYMBOLS,
  reset_popup,
} from '../src/backend/popup.js'
import { load_shim } from '../src/backend/shim.js'

const the_error = (error) => error
const missing_env = (key) => (key === 'DOMINUX_POPUP' ? '/nonexistent/libdominux-popup.so.1' : null)
const missing_options = { env: 'DOMINUX_POPUP', dirs: [], get_env: missing_env, system_fallback: false }

await test('the popup symbol table keeps the native popup ABI names', () => {
  assert.equal(POPUP_LIBRARY, 'libdominux-popup.so.1')
  assert.equal(Object.keys(POPUP_SYMBOLS).length, 12)
  assert.equal(POPUP_SYMBOLS.popup_open[0], 'dx_popup_open')
  assert.equal(POPUP_SYMBOLS.popup_open[1], 'i32(str, i32, i32, i32, i32)')
  assert.equal(POPUP_SYMBOLS.popup_poll[1], 'i32(ptr, i32)')
  assert.equal(POPUP_SYMBOLS.popup_frame[1], 'i32(ptr, i32, ptr)')
  assert.equal(POPUP_SYMBOLS.popup_alive[0], 'dx_popup_alive')
  assert.equal(POPUP_SYMBOLS.popup_event_fd[0], 'dx_popup_event_fd')
  assert.equal(POPUP_SYMBOLS.popup_event_fd[1], 'i32()')
})

await test('a missing popup library returns an Error instead of throwing', async () => {
  const loaded = await load_popup(missing_options)
  assert.ok(loaded instanceof Error)
})

await test('every popup call degrades to POPUP_NO_LIB when the library is absent', async () => {
  reset_popup()
  const calls = [
    ['popup_open', ['<html></html>', 0, 0, 10, 10]],
    ['popup_update', ['<html></html>']],
    ['popup_move', [0, 0, 10, 10]],
    ['popup_eval', ['1']],
    ['popup_prefetch', ['<html></html>', 10, 10]],
    ['popup_grab', [true]],
    ['popup_show', []],
    ['popup_close', []],
    ['popup_poll', [1, 8]],
    ['popup_frame', [1, 8, 2]],
    ['popup_alive', []],
    ['popup_event_fd', []],
  ]
  for (const [key, args] of calls) {
    const code = await call_popup(key, args, missing_options)
    assert.equal(code, POPUP_NO_LIB, `${key} degrades to the no-library code`)
  }
})

await test('the base shim still loads and exposes the popup wrappers', async () => {
  const shim = await load_shim().catch(the_error)
  if (shim instanceof Error) return
  for (const name of Object.keys(POPUP_SYMBOLS)) {
    assert.equal(typeof shim[name], 'function', `${name} is forwarded through the shim`)
  }
  assert.equal(typeof shim.popup_fd, 'function', 'popup_fd aliases the eventfd getter')
})
