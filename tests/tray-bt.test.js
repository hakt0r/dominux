// bt — the bluetooth provider driven entirely through a fake bluetoothctl.
// No real BlueZ, no commands spawned.

import { test, assert } from 'test:runner'
import { create_bt } from '../src/tray/bt/index.js'
import { action_argv } from '../src/tray/bt/state.js'
import { parse_battery, parse_devices, parse_info, parse_show } from '../src/tray/bt/parse.js'

const SHOW_ON = `Controller BC:76:70:1A:2B:3C (public)
	Name: dominux
	Alias: dominux
	Class: 0x006c010c
	Powered: yes
	Discovering: no
`

const SHOW_OFF = SHOW_ON.replace('Powered: yes', 'Powered: no')

const SHOW_DISCOVERING = SHOW_ON.replace('Discovering: no', 'Discovering: yes')

const DEVICES = `Device 11:22:33:44:55:66 WH-1000XM4
Device AA:BB:CC:DD:EE:FF Keyboard
`

const CONNECTED = 'Device 11:22:33:44:55:66 WH-1000XM4\n'

const INFO_HEADSET = `Device 11:22:33:44:55:66 (public)
	Name: WH-1000XM4
	Alias: WH-1000XM4
	Class: 0x00240418
	Icon: audio-headset
	Paired: yes
	Connected: yes
	Battery Percentage: 0x5a (90)
`

const INFO_KEYBOARD = `Device AA:BB:CC:DD:EE:FF (public)
	Name: Keyboard
	Alias: Keyboard
	Icon: input-keyboard
	Paired: yes
	Connected: no
	Battery Percentage: 0x0f (15)
`

const INFO_LOW = INFO_KEYBOARD.replace('Connected: no', 'Connected: yes')

const answer = (stdout) => ({ code: 0, stdout, stderr: '' })

const RUN_ON = {
  'bluetoothctl show': answer(SHOW_ON),
  'bluetoothctl devices': answer(DEVICES),
  'bluetoothctl devices Connected': answer(CONNECTED),
  'bluetoothctl info 11:22:33:44:55:66': answer(INFO_HEADSET),
  'bluetoothctl info AA:BB:CC:DD:EE:FF': answer(INFO_KEYBOARD),
}

const RUN_IDLE = {
  'bluetoothctl show': answer(SHOW_ON),
  'bluetoothctl devices': answer(DEVICES.replace(CONNECTED, '')),
  'bluetoothctl devices Connected': answer(''),
  'bluetoothctl info AA:BB:CC:DD:EE:FF': answer(INFO_KEYBOARD),
}

const RUN_OFF = {
  'bluetoothctl show': answer(SHOW_OFF),
  'bluetoothctl devices': answer(DEVICES),
  'bluetoothctl info 11:22:33:44:55:66': answer(INFO_HEADSET),
  'bluetoothctl info AA:BB:CC:DD:EE:FF': answer(INFO_KEYBOARD),
}

const RUN_LOW = {
  'bluetoothctl show': answer(SHOW_ON),
  'bluetoothctl devices': answer(DEVICES.replace(CONNECTED, '')),
  'bluetoothctl devices Connected': answer('Device AA:BB:CC:DD:EE:FF Keyboard\n'),
  'bluetoothctl info AA:BB:CC:DD:EE:FF': answer(INFO_LOW),
}

const MISSING = {
  'bluetoothctl show': { code: 127, stdout: '', stderr: 'spawn bluetoothctl ENOENT' },
}

const ACTION_ANSWERS = {
  'bluetoothctl power on': answer(''),
  'bluetoothctl power off': answer(''),
  'bluetoothctl connect AA:BB:CC:DD:EE:FF': answer(''),
  'bluetoothctl disconnect AA:BB:CC:DD:EE:FF': answer(''),
  'bluetoothctl pair AA:BB:CC:DD:EE:FF': answer(''),
  'bluetoothctl --timeout 10 scan on': answer(''),
}

const runner_of = (table) => {
  const calls = []
  const runner = async (argv) => {
    calls.push(argv)
    const key = argv.join(' ')
    return table[key] ?? { code: 1, stdout: '', stderr: `unexpected ${key}` }
  }
  return { calls, runner }
}

const bt = (table) => {
  const { calls, runner } = runner_of(table)
  return { provider: create_bt({ runner }), calls }
}

const flat_items = (model) => model.sections.flatMap((entry) => entry.items)
const by_action = (model, action) => flat_items(model).find((entry) => entry.action === action)
const section_of = (model, title) => model.sections.find((entry) => entry.title === title)

await test('parse_show reads the controller, power and discovery flags', () => {
  const controller = parse_show(SHOW_ON)
  assert.equal(controller.address, 'BC:76:70:1A:2B:3C')
  assert.equal(controller.alias, 'dominux')
  assert.equal(controller.powered, true)
  assert.equal(controller.discovering, false)
  assert.equal(parse_show(SHOW_OFF).powered, false)
  assert.equal(parse_show(SHOW_DISCOVERING).discovering, true)
  assert.equal(parse_show('No default controller available'), null)
  assert.equal(parse_show('garbage without fields'), null)
})

await test('parse_devices keeps well-formed device lines only', () => {
  const devices = parse_devices(`${DEVICES}\nDevice nope Broken\n\nDevice 0a:0b:0c:0d:0e:0f  Mouse`)
  assert.equal(devices.length, 3)
  assert.equal(devices[2].address, '0A:0B:0C:0D:0E:0F')
  assert.equal(devices[2].name, 'Mouse')
  assert.deepEqual(parse_devices('Ping failed\n'), [])
})

await test('parse_info reads class, battery and connection state', () => {
  const info = parse_info(INFO_HEADSET)
  assert.equal(info.address, '11:22:33:44:55:66')
  assert.equal(info.name, 'WH-1000XM4')
  assert.equal(info.icon, 'audio-headset')
  assert.equal(info.battery, 90)
  assert.equal(info.connected, true)
  assert.equal(info.paired, true)
  assert.equal(parse_battery('0x0a (10)'), 10)
  assert.equal(parse_battery('45%'), 45)
  assert.equal(parse_battery('0x64 (100)'), 100)
  assert.equal(parse_battery('nonsense'), null)
  assert.equal(parse_info('not a device').address, null)
})

await test('a powered adapter with a connected device renders good and lists both sections', async () => {
  const { provider, calls } = bt(RUN_ON)
  await provider.refresh(0)

  const state = provider.element()
  assert.equal(state.text, 'bt 1')
  assert.equal(state.tone, 'good')
  assert.ok(state.title.includes('dominux'))

  const model = provider.menu()
  assert.equal(model.title, 'Bluetooth')
  assert.ok(model.subtitle.includes('dominux'))
  assert.ok(model.subtitle.includes('BC:76:70:1A:2B:3C'))
  assert.equal(by_action(model, 'power:off').checked, true)
  assert.equal(by_action(model, 'scan:start').detail, '10 seconds')

  const row = by_action(model, 'device:11:22:33:44:55:66:disconnect')
  assert.equal(row.label, 'WH-1000XM4')
  assert.equal(row.detail, 'audio-headset')
  assert.equal(row.trailing, '90%')
  assert.equal(row.tone, 'text')

  const meter = section_of(model, 'Connected').items.find((entry) => entry.kind === 'meter')
  assert.equal(meter.value, 0.9)
  assert.equal(meter.tone, 'text')
  assert.equal(by_action(model, 'device:AA:BB:CC:DD:EE:FF:connect').label, 'Keyboard')

  assert.deepEqual(calls, [
    ['bluetoothctl', 'show'],
    ['bluetoothctl', 'devices'],
    ['bluetoothctl', 'devices', 'Connected'],
    ['bluetoothctl', 'info', '11:22:33:44:55:66'],
    ['bluetoothctl', 'info', 'AA:BB:CC:DD:EE:FF'],
  ])
})

await test('a low battery device is warned in its row, trailing and meter', async () => {
  const { provider } = bt(RUN_LOW)
  await provider.refresh(0)

  const model = provider.menu()
  const row = by_action(model, 'device:AA:BB:CC:DD:EE:FF:disconnect')
  assert.equal(row.trailing, '15%')
  assert.equal(row.tone, 'warn')
  const meter = section_of(model, 'Connected').items.find((entry) => entry.kind === 'meter')
  assert.equal(meter.value, 0.15)
  assert.equal(meter.tone, 'warn')
  assert.equal(provider.element().text, 'bt 1')
})

await test('a powered adapter with nothing connected warns and offers paired devices', async () => {
  const { provider } = bt(RUN_IDLE)
  await provider.refresh(0)

  assert.equal(provider.element().text, 'bt on')
  assert.equal(provider.element().tone, 'warn')

  const model = provider.menu()
  assert.equal(section_of(model, 'Connected'), undefined)
  assert.equal(by_action(model, 'power:off').checked, true)
  assert.equal(by_action(model, 'device:AA:BB:CC:DD:EE:FF:connect').label, 'Keyboard')
  assert.equal(by_action(model, 'scan:start').disabled, false)
})

await test('a powered-off adapter renders dim and toggles back on', async () => {
  const { provider, calls } = bt(RUN_OFF)
  await provider.refresh(0)

  assert.equal(provider.element().text, 'bt off')
  assert.equal(provider.element().tone, 'dim')

  const model = provider.menu()
  assert.equal(by_action(model, 'power:on').checked, false)
  assert.equal(section_of(model, 'Connected'), undefined)
  assert.equal(by_action(model, 'device:AA:BB:CC:DD:EE:FF:connect').action, 'device:AA:BB:CC:DD:EE:FF:connect')
  assert.ok(!calls.some((argv) => argv.join(' ') === 'bluetoothctl devices Connected'))
})

await test('no adapter degrades to a dim element and an explanatory menu', async () => {
  const { provider, calls } = bt({ 'bluetoothctl show': answer('No default controller available\n') })
  await provider.refresh(0)

  assert.equal(provider.element().text, 'bt --')
  assert.equal(provider.element().tone, 'dim')
  assert.equal(provider.menu().subtitle, 'no adapter')

  const label = flat_items(provider.menu()).find((entry) => entry.kind === 'label')
  assert.equal(label.label, 'No Bluetooth adapter')
  assert.equal(label.tone, 'dim')
  assert.equal(by_action(provider.menu(), 'power:on'), undefined)
  assert.equal(calls.length, 1)
})

await test('a missing bluetoothctl binary never throws', async () => {
  const { provider } = bt(MISSING)
  await provider.refresh(0)

  assert.equal(provider.element().text, 'bt --')
  assert.equal(provider.element().tone, 'dim')
  const label = flat_items(provider.menu()).find((entry) => entry.kind === 'label')
  assert.equal(label.label, 'bluetoothctl not found')
  assert.equal(label.tone, 'warn')
})

await test('every action maps to an exact bluetoothctl argv and re-reads state', async () => {
  const cases = [
    ['power:on', ['bluetoothctl', 'power', 'on']],
    ['power:off', ['bluetoothctl', 'power', 'off']],
    ['device:AA:BB:CC:DD:EE:FF:connect', ['bluetoothctl', 'connect', 'AA:BB:CC:DD:EE:FF']],
    ['device:aa:bb:cc:dd:ee:ff:disconnect', ['bluetoothctl', 'disconnect', 'AA:BB:CC:DD:EE:FF']],
    ['device:AA:BB:CC:DD:EE:FF:pair', ['bluetoothctl', 'pair', 'AA:BB:CC:DD:EE:FF']],
    ['scan:start', ['bluetoothctl', '--timeout', '10', 'scan', 'on']],
  ]

  for (const [action, argv] of cases) {
    const { provider, calls } = bt({ ...RUN_OFF, ...ACTION_ANSWERS })
    await provider.refresh(0)
    calls.length = 0
    assert.equal(await provider.act(action), true)
    assert.deepEqual(calls[0], argv)
    assert.ok(calls.length > 1)
  }

  assert.deepEqual(action_argv('device:AA:BB:CC:DD:EE:FF:pair'), action_argv('device:aa:bb:cc:dd:ee:ff:pair'))
  assert.equal(action_argv('device:bad:connect'), null)
  assert.equal(action_argv('nonsense'), null)
})

await test('an unknown action is ignored without touching bluetoothctl', async () => {
  const { provider, calls } = bt({ ...RUN_OFF, ...ACTION_ANSWERS })
  await provider.refresh(0)
  calls.length = 0

  await provider.act('device:bad:connect')
  await provider.act('nonsense')
  assert.deepEqual(calls, [])
})

await test('a failed action becomes a bad label row and keeps the element honest', async () => {
  const failed = { code: 1, stdout: '', stderr: 'Failed to set power\nmore detail' }
  const { provider } = bt({ ...RUN_OFF, 'bluetoothctl power on': failed })
  await provider.refresh(0)
  await provider.act('power:on')

  const label = flat_items(provider.menu()).find((entry) => entry.kind === 'label')
  assert.equal(label.label, 'Failed to set power')
  assert.equal(label.tone, 'bad')
  assert.equal(provider.element().text, 'bt off')
})

await test('a runner that throws is a missing tool, not an exception', async () => {
  const provider = create_bt({
    runner: () => {
      throw new Error('ENOENT')
    },
  })
  await provider.refresh(0)

  assert.equal(provider.element().text, 'bt --')
  assert.equal(provider.element().tone, 'dim')
  assert.equal(flat_items(provider.menu())[0].label, 'bluetoothctl not found')
})

await test('create_bt exposes the tray contract', () => {
  const provider = create_bt()
  assert.equal(provider.id, 'bt')
  assert.equal(provider.title, 'Bluetooth')
  assert.equal(provider.icon, '󰂯')
  assert.equal(provider.interval, 8000)
  assert.equal(create_bt({ interval: 3000 }).interval, 3000)
})
