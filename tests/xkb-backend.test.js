import { assert, test } from 'test:runner'
import { create_keyboard, install_keyboard, native_available } from '../src/backend/xkb.js'
import { create_state } from '../src/server/state.js'
import { key } from '../src/server/input.js'
import { KEYSYM } from 'rt:x11/server/keymap.js'

await test('an unsupported layout falls back to the builtin US model', async () => {
  const kb = await create_keyboard({
    rules: 'evdev',
    model: 'pc105',
    layout: 'zz-no-such-layout',
    variant: '',
    options: '',
  })
  assert.equal(kb.native, false)
  assert.equal(typeof kb.reason, 'string')
  assert.equal(kb.model.groups, 1)
  assert.equal(kb.keysym(108), KEYSYM.ISO_Level3_Shift)
  const state = create_state()
  install_keyboard(state, kb)
  key(state, 108, true)
  assert.equal(state.input.keyboard.mod5, true, 'fallback AltGr sets Mod5')
  assert.equal(state.input.keyboard.lockedMods, 0, 'AltGr does not lock')
  key(state, 108, false)
  assert.equal(state.input.keyboard.mod5, false)
  await kb.dispose()
})

await test('libxkbcommon extracts the German layout when the native stack is available', async () => {
  if (!(await native_available())) return
  const kb = await create_keyboard({ rules: 'evdev', model: 'pc105', layout: 'de', variant: 'deadacute', options: '' })
  assert.equal(kb.native, true)
  assert.equal(kb.model.layout, 'de')
  assert.equal(kb.model.variant, 'deadacute')
  assert.equal(kb.model.groups, 1)
  assert.equal(kb.model.keys.get(47).groups[0][0], 0xf6)
  assert.equal(kb.keysym(47), 0xf6)
  kb.update_key(108, true)
  assert.equal(kb.keysym(26), 0x20ac)
  assert.equal(kb.text(26), '€')
  kb.update_key(108, false)
  const dead = [...kb.model.keys.entries()].find(([, record]) => record.groups[0]?.includes(0xfe51))
  assert.ok(dead !== undefined, 'dead acute symbol present')
  kb.update_key(dead[0], true)
  assert.equal(kb.text(dead[0]), '')
  kb.update_key(dead[0], false)
  kb.update_key(38, true)
  assert.equal(kb.text(38), 'á')
  kb.update_key(38, false)
  kb.update_key(66, true)
  kb.update_key(66, false)
  assert.equal(kb.keysym(47), 0xd6, 'Caps Lock upper-cases ö')
  kb.update_key(66, true)
  kb.update_key(66, false)
  await kb.native_update_key(108, true)
  assert.equal(await kb.native_keysym(26), 0x20ac, 'native xkb_state agrees on AltGr')
  assert.equal(await kb.native_text(26), '€')
  await kb.native_update_key(108, false)
  await kb.dispose()
})
