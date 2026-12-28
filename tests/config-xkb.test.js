import { assert, test } from 'test:runner'
import { merge_config, parse_default_keyboard, resolve_xkb } from '../src/config.js'

const KEYBOARD_FILE = [
  '# /etc/default/keyboard',
  'XKBMODEL="pc105"',
  'XKBLAYOUT="de"',
  'XKBVARIANT="deadacute"',
  'XKBRULES="evdev"',
  'XKBOPTIONS="grp:caps_toggle"',
  '',
].join('\n')

await test('the keyboard file parser strips quotes and maps XKB keys', () => {
  assert.deepEqual(parse_default_keyboard(KEYBOARD_FILE), {
    model: 'pc105',
    layout: 'de',
    variant: 'deadacute',
    rules: 'evdev',
    options: 'grp:caps_toggle',
  })
  assert.deepEqual(parse_default_keyboard('XKBLAYOUT=us\n# XKBMODEL=ignored\n'), { layout: 'us' })
})

await test('resolve_xkb follows CLI/file > env > keyboard file > defaults', () => {
  const env = {
    XKB_DEFAULT_RULES: 'xorg',
    XKB_DEFAULT_MODEL: 'pc104',
    XKB_DEFAULT_LAYOUT: 'fr',
    XKB_DEFAULT_VARIANT: 'azerty',
    XKB_DEFAULT_OPTIONS: 'ctrl:nocaps',
  }
  assert.deepEqual(resolve_xkb({}, {}, ''), {
    rules: 'evdev',
    model: 'pc105',
    layout: 'us',
    variant: '',
    options: '',
  })
  assert.deepEqual(resolve_xkb({}, env, KEYBOARD_FILE), {
    rules: 'xorg',
    model: 'pc104',
    layout: 'fr',
    variant: 'azerty',
    options: 'ctrl:nocaps',
  })
  assert.deepEqual(resolve_xkb({}, {}, KEYBOARD_FILE), {
    rules: 'evdev',
    model: 'pc105',
    layout: 'de',
    variant: 'deadacute',
    options: 'grp:caps_toggle',
  })
  assert.deepEqual(resolve_xkb({ xkbLayout: 'gb' }, env, KEYBOARD_FILE).layout, 'gb')
  assert.deepEqual(resolve_xkb({ xkb: { layout: 'es', variant: 'winkeys' } }, env, KEYBOARD_FILE), {
    rules: 'xorg',
    model: 'pc104',
    layout: 'es',
    variant: 'winkeys',
    options: 'ctrl:nocaps',
  })
})

await test('merge_config accepts xkb flags and a config file xkb block', () => {
  const fromFile = merge_config({ xkb: { layout: 'de', variant: 'deadacute', model: 'pc105' } }, [])
  assert.equal(fromFile.xkbLayout, 'de')
  assert.equal(fromFile.xkbVariant, 'deadacute')
  assert.equal(fromFile.xkb.layout, 'de')
  const flags = merge_config(
    { xkb: { layout: 'de' } },
    [
      '-xkb-layout',
      'fr',
      '-xkb-variant',
      'azerty',
      '-xkb-model',
      'pc104',
      '-xkb-rules',
      'xorg',
      '-xkb-options',
      'ctrl:nocaps',
    ],
  )
  assert.deepEqual(resolve_xkb(flags, {}, ''), {
    rules: 'xorg',
    model: 'pc104',
    layout: 'fr',
    variant: 'azerty',
    options: 'ctrl:nocaps',
  })
})
