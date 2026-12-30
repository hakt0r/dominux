// bt — the Bluetooth provider over a fake system bus. The fake speaks the exact
// BlueZ interfaces: ObjectManager objects, Properties.Set and Agent1 callbacks.

import { assert, test } from 'test:runner'
import { error_text } from '../src/tray/bt/error.js'
import { create_bt } from '../src/tray/bt/index.js'
import {
  ADAPTER_IFACE,
  AGENT_MANAGER_IFACE,
  AGENT_PATH,
  DEVICE_IFACE,
  OBJECT_MANAGER,
  PROPERTIES,
} from '../src/tray/bt/bluez.js'
import {
  A2DP,
  by_action,
  by_more,
  create_bus,
  device_props,
  dialog_item,
  flat,
  KEYBOARD,
  KEYBOARD_PATH,
  managed,
  MOUSE,
  MOUSE_PATH,
  named,
  sets,
  settle,
  setup,
  v,
} from './tray-bt-helpers.js'

await test('trust, remove and rename address one device each', async () => {
  const { bus, provider } = await setup()
  await provider.act(`device:${KEYBOARD}:trust`)
  assert.deepEqual(sets(bus).slice(-1), [
    { iface: DEVICE_IFACE, name: 'Trusted', signature: 'b', value: false },
  ])
  await provider.act(`bt:more:${KEYBOARD}`)
  assert.equal(by_action(provider.menu(), `device:${KEYBOARD}:trust`).checked, false)
  await provider.act(`device:${KEYBOARD}:rename`)
  const rename = dialog_item(provider.menu())
  assert.equal(rename.kind, 'input')
  assert.equal(rename.name, 'alias')
  assert.equal(rename.value, 'Keyboard')
  assert.ok(by_action(provider.menu(), 'bt:rename-submit'))
  await provider.act('bt:rename-submit', { alias: '  Board  ' })
  assert.deepEqual(sets(bus).slice(-1), [
    { iface: DEVICE_IFACE, name: 'Alias', signature: 's', value: 'Board' },
  ])
  assert.equal(dialog_item(provider.menu()), undefined)
  await provider.act(`device:${KEYBOARD}:remove`)
  const removal = bus.calls.find((request) => request.member === 'RemoveDevice')
  assert.equal(removal.interface, ADAPTER_IFACE)
  assert.equal(removal.signature, 'o')
  assert.deepEqual(removal.body, [KEYBOARD_PATH])
  assert.equal(by_action(provider.menu(), `device:${KEYBOARD}:connect`), undefined)
})

await test('pair intent runs Pair, Trusted and Connect with a 25 s call timeout', async () => {
  const { bus, provider } = await setup()
  await provider.act(`device:pair:${MOUSE}`)
  const sequence = bus.calls
    .filter((request) => request.interface === DEVICE_IFACE || request.member === 'Set')
    .map((request) => `${request.interface}.${request.member}${request.member === 'Set' ? `:${request.body[1]}` : ''}`)
  assert.deepEqual(sequence, [
    `${DEVICE_IFACE}.Pair`,
    `${PROPERTIES}.Set:Trusted`,
    `${DEVICE_IFACE}.Connect`,
  ])
  assert.equal(bus.calls.find((request) => request.member === 'Pair').timeout, 25000)
  assert.equal(by_more(provider.menu(), `bt:more:${MOUSE}`).detail, 'connected')
})

await test('an already paired device connects without Pair or Trust changes', async () => {
  const { bus, provider } = await setup()
  await provider.act(`device:${KEYBOARD}:connect`)
  const device_calls = bus.calls.filter((request) => request.interface === DEVICE_IFACE)
  assert.deepEqual(device_calls.map((request) => request.member), ['Connect'])
  assert.deepEqual(sets(bus), [])
})

await test('a failed pair leaves a plain failure reason on the device row', async () => {
  const failure = { key: `${DEVICE_IFACE}.Pair`, error: named('org.bluez.Error.AuthenticationFailed') }
  const { provider } = await setup({ failures: [failure] })
  await provider.act(`device:pair:${MOUSE}`)
  const row = by_action(provider.menu(), `device:pair:${MOUSE}`)
  assert.equal(row.detail, 'failed: authentication failed')
  assert.equal(row.tone, 'bad')
})

await test('Connect retries once after ServicesResolved turns true', async () => {
  const failure = { key: `${DEVICE_IFACE}.Connect`, error: named('org.bluez.Error.Failed', 'try again') }
  const { bus, provider, advance } = await setup({ failures: [failure] })
  await provider.act(`device:${KEYBOARD}:connect`)
  assert.equal(bus.calls.filter((request) => request.member === 'Connect').length, 1)
  bus.signal('PropertiesChanged', [
    DEVICE_IFACE,
    new Map([['ServicesResolved', v('b', true)]]),
    [],
  ], KEYBOARD_PATH)
  await advance(1)
  await settle()
  assert.equal(bus.calls.filter((request) => request.member === 'Connect').length, 2)
  assert.equal(by_more(provider.menu(), `bt:more:${KEYBOARD}`).detail, 'connected')
})

await test('the agent registers as KeyboardDisplay and serves RequestPinCode', async () => {
  const { bus, provider } = await setup({ gate_pair: true })
  const register = bus.calls.find((request) => request.member === 'RegisterAgent')
  assert.equal(register.interface, AGENT_MANAGER_IFACE)
  assert.equal(register.path, '/org/bluez')
  assert.equal(register.signature, 'os')
  assert.deepEqual(register.body, [AGENT_PATH, 'KeyboardDisplay'])
  const default_agent = bus.calls.find((request) => request.member === 'RequestDefaultAgent')
  assert.equal(default_agent.signature, 'o')
  assert.deepEqual(default_agent.body, [AGENT_PATH])
  await provider.act(`device:pair:${MOUSE}`)
  assert.equal(bus.calls.filter((request) => request.member === 'Pair').length, 1)
  assert.equal(bus.agent_call('RequestPinCode', [MOUSE_PATH]), undefined)
  const model = provider.menu()
  const pin = dialog_item(model)
  assert.equal(pin.kind, 'secret')
  assert.equal(pin.name, 'pin')
  assert.equal(pin.label, 'PIN')
  assert.equal(pin.detail, 'Enter the PIN shown on the device')
  assert.equal(pin.value, '')
  assert.equal(by_action(model, 'bt:pair-submit').label, 'Pair')
  assert.equal(by_action(model, 'nav:back').label, 'Cancel')
  await provider.act('bt:pair-submit', { pin: '4321' })
  const answer = bus.sent.find((message) => message.type === 'method_return')
  assert.equal(answer.destination, ':1.9')
  assert.equal(answer.replySerial, 40)
  assert.equal(answer.signature, 's')
  assert.deepEqual(answer.body, ['4321'])
  bus.release_pair()
  await settle()
  assert.deepEqual(sets(bus).slice(-1), [
    { iface: DEVICE_IFACE, name: 'Trusted', signature: 'b', value: true },
  ])
})

await test('a passkey prompt rejects with org.bluez.Error.Rejected on cancel', async () => {
  const { bus, provider } = await setup({ gate_pair: true })
  await provider.act(`device:pair:${MOUSE}`)
  bus.agent_call('RequestPasskey', [MOUSE_PATH])
  const passkey = dialog_item(provider.menu())
  assert.equal(passkey.name, 'passkey')
  assert.equal(passkey.label, 'Passkey')
  await provider.act('nav:back')
  const rejection = bus.sent.find((message) => message.type === 'error')
  assert.equal(rejection.errorName, 'org.bluez.Error.Rejected')
  assert.equal(rejection.replySerial, 40)
  assert.deepEqual(rejection.body, ['Cancelled'])
  assert.equal(dialog_item(provider.menu()), undefined)
})

await test('DisplayPasskey replies at once and offers a close action', async () => {
  const { bus, provider } = await setup()
  bus.agent_call('DisplayPasskey', [MOUSE_PATH, 123456, 0])
  const answer = bus.sent.find((message) => message.type === 'method_return')
  assert.equal(answer.signature, '')
  assert.deepEqual(answer.body, [])
  const display = dialog_item(provider.menu())
  assert.equal(display.kind, 'secret')
  assert.equal(display.name, 'passkey')
  assert.equal(display.value, '123456')
  assert.ok(by_action(provider.menu(), 'bt:dialog-close'))
})

await test('RequestConfirmation and AuthorizeService answer with an empty body', async () => {
  const { bus, provider } = await setup({ gate_pair: true })
  await provider.act(`device:pair:${MOUSE}`)
  bus.agent_call('RequestConfirmation', [MOUSE_PATH, 314159])
  assert.equal(dialog_item(provider.menu()).detail, 'Does 314159 match the device?')
  await provider.act('bt:pair-submit', { confirm: '314159' })
  let answer = bus.sent.filter((message) => message.type === 'method_return').pop()
  assert.equal(answer.signature, '')
  assert.deepEqual(answer.body, [])
  bus.agent_call('AuthorizeService', [MOUSE_PATH, A2DP[0]], 41)
  assert.equal(dialog_item(provider.menu()).label, 'Authorize service')
  await provider.act('bt:pair-submit', { confirm: 'yes' })
  answer = bus.sent.filter((message) => message.type === 'method_return').pop()
  assert.equal(answer.replySerial, 41)
  assert.equal(answer.signature, '')
  assert.deepEqual(answer.body, [])
})

await test('error text hides the D-Bus service name', () => {
  const failed = Object.assign(new Error('org.bluez.Error.Failed: adapter busy'), {
    name: 'org.bluez.Error.Failed',
  })
  assert.equal(error_text(failed), 'adapter busy')
  assert.equal(error_text('org.bluez.Error.Unknown: nope'), 'nope')
  assert.equal(error_text('org.bluez.Error.Unknown'), 'Bluetooth error')
  assert.equal(error_text(failed).toLowerCase().includes('bluez'), false)
})

await test('a long device name widens the menu within its cap', async () => {
  const address = '44:44:44:44:44:99'
  const name = 'A very long Bluetooth headset name that cannot fit'
  const objects = managed()
  objects.set(`/org/bluez/hci0/dev_44_44_44_44_44_99`, new Map([[
    DEVICE_IFACE,
    device_props({ address, name, icon: 'audio-headset', connected: true, paired: true }),
  ]]))
  const { provider } = await setup({ bus: create_bus({ objects }) })
  const model = provider.menu()
  const row = by_more(model, `bt:more:${address}`)
  assert.equal(row.label, name)
  assert.ok(model.width > 320, `menu widens for long names, got ${model.width}`)
  assert.ok(model.width <= 420, `menu stays within the width cap, got ${model.width}`)
  assert.equal(JSON.stringify(model).toLowerCase().includes('bluez'), false)
})

await test('create_bt exposes the tray contract', () => {
  const provider = create_bt()
  assert.deepEqual([provider.id, provider.title, provider.icon], ['bt', 'Bluetooth', '󰂯'])
  assert.equal(provider.interval, 1000)
  assert.equal(create_bt({ interval: 3000 }).interval, 3000)
})

await test('no adapter, an unreachable service and a failed connect degrade to labels', async () => {
  const provider = create_bt({ bus: create_bus({ objects: new Map() }), interval: 1 })
  await provider.refresh(1000)
  assert.equal(provider.element().tone, 'dim')
  assert.equal(provider.menu().subtitle, 'no adapter')
  assert.equal(flat(provider.menu())[0].label, 'No Bluetooth adapter')
  const failures = [{
    key: `${OBJECT_MANAGER}.GetManagedObjects`,
    error: named('org.freedesktop.DBus.Error.ServiceUnknown'),
  }]
  const unavailable = create_bt({ bus: create_bus({ failures }), interval: 1 })
  await unavailable.refresh(1000)
  assert.equal(unavailable.element().text, '󰂲')
  assert.equal(unavailable.menu().subtitle, 'service unavailable')
  const section = flat(unavailable.menu())[0]
  assert.equal(section.label, 'Bluetooth service unavailable')
  assert.equal(section.detail, 'run: dominux subsystem start bluetooth')
  assert.equal(section.tone, 'warn')
  assert.equal(JSON.stringify(unavailable.menu()).toLowerCase().includes('bluez'), false)
  const offline = create_bt({ connect: async () => new Error('no system bus'), interval: 1 })
  await offline.refresh(1000)
  assert.equal(offline.element().tone, 'dim')
  assert.equal(offline.menu().subtitle, 'service unavailable')
  assert.equal(flat(offline.menu())[0].detail, 'no system bus · run: dominux subsystem start bluetooth')
})

await test('an unpaired device context offers Pair, not Connect', async () => {
  const { provider } = await setup()
  await provider.act(`bt:more:${MOUSE}`)
  const context = provider.menu().sections.find((entry) => entry.title === 'Travel Mouse')
  assert.equal(context.items[0].action, `device:${MOUSE}:pair`)
  assert.equal(context.items[0].label, 'Pair')
  assert.equal(context.items.some((entry) => entry.label === 'Trusted'), true)
  assert.equal(context.items.at(-2).label, 'Remove')
})
