import { assert, test } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { key } from '../src/server/input.js'
import { key_type_levels, KEY_TYPES, KEYSYM, MODIFIER_KEYCODES, symbols_for } from 'rt:x11/server/keymap.js'
import { attach_actions, builtin_model, standard_compat } from 'rt:x11/server/ext/xkb-model.js'
import {
  changed_between,
  create_session,
  keysym_of,
  latch_lock_state,
  leds_of_snapshot,
} from 'rt:x11/server/ext/xkb-state.js'
import { keysym_utf8 } from 'rt:x11/server/ext/xkb-compose.js'
import { leds_to_evdev } from '../src/backend/evdev_events.js'
import { build_keymap } from '../src/wayland/keymap.js'
import { de_model } from './fixtures/xkb-de.js'

await test('the builtin fallback has four levels, AltGr as Mod5 and Scroll Lock on Mod3', () => {
  const model = builtin_model()
  assert.deepEqual([...MODIFIER_KEYCODES.mod1], [64])
  assert.deepEqual([...MODIFIER_KEYCODES.mod3], [78])
  assert.deepEqual([...MODIFIER_KEYCODES.mod5], [108])
  assert.equal(symbols_for(108)[0], KEYSYM.ISO_Level3_Shift)
  assert.deepEqual(symbols_for(94), [0x3c, 0x3e, 0x7c, 0xa6])
  assert.deepEqual(model.modmap.mod5, [108])
  assert.deepEqual(model.modmap.mod3, [78])
  assert.equal(key_type_levels(20), 4)
  assert.equal(model.types.length, KEY_TYPES.length)
  assert.deepEqual(Object.keys(model.modmap).sort(), [
    'control',
    'lock',
    'mod1',
    'mod2',
    'mod3',
    'mod4',
    'mod5',
    'shift',
  ])
})

await test('German fixture selects levels by Shift, Mod5 and both', () => {
  const model = de_model()
  assert.equal(keysym_of(model, 47, 0, 0), 0xf6)
  assert.equal(keysym_of(model, 47, 0x01, 0), 0xd6)
  assert.equal(keysym_of(model, 47, 0x80, 0), 0xfe57)
  assert.equal(keysym_of(model, 47, 0x81, 0), 0xfe58)
  assert.equal(keysym_of(model, 26, 0x80, 0), 0x20ac)
  assert.equal(keysym_of(model, 47, 0, 1), 0x3b)
  assert.equal(keysym_utf8(0xf6), 'ö')
  assert.equal(keysym_utf8(0xdf), 'ß')
  assert.equal(keysym_utf8(0x20ac), '€')
})

await test('the pure session locks Caps, Num and Scroll and drives the X11 LED mask', () => {
  const session = create_session(de_model())
  session.update_key(66, true)
  session.update_key(66, false)
  assert.equal(session.snapshot().lockedMods & 0x02, 0x02)
  assert.equal(leds_of_snapshot(session.snapshot()), 0x01)
  session.update_key(77, true)
  session.update_key(77, false)
  assert.equal(leds_of_snapshot(session.snapshot()), 0x03)
  session.update_key(78, true)
  session.update_key(78, false)
  assert.equal(session.snapshot().lockedMods & 0x20, 0x20)
  assert.equal(leds_of_snapshot(session.snapshot()), 0x07)
  assert.equal(leds_to_evdev(0x01), 0x02, 'Caps Lock is LED_CAPSL')
  assert.equal(leds_to_evdev(0x02), 0x01, 'Num Lock is LED_NUML')
  assert.equal(leds_to_evdev(0x04), 0x04, 'Scroll Lock keeps its bit')
  session.update_key(66, true)
  session.update_key(66, false)
  assert.equal(session.snapshot().lockedMods & 0x02, 0)
})

await test('AltGr and dead keys compose German text in the pure session', () => {
  const session = create_session(de_model())
  session.update_key(108, true)
  assert.equal(session.snapshot().baseMods & 0x80, 0x80)
  assert.equal(session.keysym(26), 0x20ac)
  assert.equal(session.text(26), '€')
  assert.equal(session.keysym(47), 0xfe57)
  session.update_key(108, false)
  assert.equal(session.snapshot().baseMods, 0)
  assert.equal(session.text(47), 'ö')
  session.update_key(21, true)
  assert.equal(session.text(21), '')
  session.update_key(21, false)
  session.update_key(38, true)
  assert.equal(session.text(38), 'á')
  session.update_key(38, false)
})

await test('ISO_Next_Group switches the effective group and reports group state changes', () => {
  const model = de_model()
  const session = create_session(model)
  assert.equal(session.snapshot().group, 0)
  assert.equal(session.keysym(47), 0xf6)
  const first = session.update_key(109, true)
  session.update_key(109, false)
  assert.equal(first.after.group, 1)
  assert.equal(first.after.lockedGroup, 1)
  const changed = changed_between(first.before, first.after)
  assert.equal((changed & 0x10) !== 0, true, 'GroupState bit')
  assert.equal((changed & 0x80) !== 0, true, 'GroupLock bit')
  assert.equal(session.keysym(47), 0x3b)
  session.update_key(109, true)
  session.update_key(109, false)
  assert.equal(session.snapshot().group, 0)
  assert.equal(session.keysym(47), 0xf6)
})

await test('attach_actions synthesizes modifier and group actions from compat', () => {
  const model = de_model()
  model.compat = standard_compat(model.groups)
  attach_actions(model)
  const altgr = model.keys.get(108).actions
  assert.equal(altgr[0][0], 1, 'SetMods')
  assert.equal(altgr[0][3], 0x80, 'Mod5')
  const caps = model.keys.get(66).actions
  assert.equal(caps[0][0], 3, 'LockMods')
  const next = model.keys.get(109).actions
  assert.equal(next[0][0], 6, 'LockGroup')
  assert.equal(next[0][2], 1, 'next group')
})

await test('LatchLockState respects affect masks and keeps unrelated locks, LEDs and groups', () => {
  const state = create_state()
  state.keymapModel = de_model()
  state.input.keyboard.lockedMods = 0x02 | 0x10
  state.input.keyboard.lockedGroup = 0
  const changed = latch_lock_state(state, {
    affectModLocks: 0x02,
    modLocks: 0,
    lockGroup: true,
    groupLock: 1,
    affectModLatches: 0x01,
    modLatches: 0x01,
    latchGroup: false,
    groupLatch: 0,
  })
  assert.equal(state.input.keyboard.lockedMods, 0x10, 'Num Lock survives while Lock clears')
  assert.equal(state.input.keyboard.latchedMods, 0x01)
  assert.equal(state.input.keyboard.lockedGroup, 1)
  assert.equal((changed & 0x08) !== 0, true, 'ModifierLock changed')
  assert.equal((changed & 0x04) !== 0, true, 'ModifierLatch changed')
  assert.equal((changed & 0x80) !== 0, true, 'GroupLock changed')
  assert.equal(leds_of_snapshot({ lockedMods: state.input.keyboard.lockedMods }), 0x02)
})

await test('the Wayland keymap emits multi-group symbols and real Mod5/Mod3 actions', () => {
  const text = build_keymap({ keymapModel: de_model() })
  assert.ok(text.includes('symbols[Group1]= [ 0xf6, 0xd6, 0xfe57, 0xfe58 ]'))
  assert.ok(text.includes('symbols[Group2]= [ 0x3b, 0x3a ]'))
  assert.ok(text.includes('interpret ISO_Level3_Shift+AnyOfOrNone(all) { action = SetMods(modifiers=Mod5); };'))
  assert.ok(text.includes('interpret Scroll_Lock+AnyOfOrNone(all) { action = LockMods(modifiers=Mod3); };'))
  assert.ok(!text.includes('Scroll_Lock+AnyOfOrNone(all) { action = LockMods(modifiers=Mod5)'))
})

await test('input key updates keyboard LEDs from the live key model', () => {
  const state = create_state()
  state.keymapModel = de_model()
  key(state, 66, true)
  key(state, 66, false)
  assert.equal(state.input.keyboard.leds, 0x01)
  assert.equal(leds_to_evdev(state.input.keyboard.leds), 0x02)
  key(state, 77, true)
  key(state, 77, false)
  assert.equal(state.input.keyboard.leds, 0x03)
  key(state, 66, true)
  key(state, 66, false)
  assert.equal(state.input.keyboard.leds, 0x02)
})
