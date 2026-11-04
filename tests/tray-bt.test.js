// bt — the Bluetooth provider over a fake system bus. The fake speaks the exact
// BlueZ interfaces: ObjectManager objects, Properties.Set and Agent1 callbacks.

import { test, assert } from 'test:runner'
import { create_bt } from '../src/tray/bt/index.js'
import { device_type } from '../src/tray/bt/device.js'
import {
  ADAPTER_IFACE, AGENT_IFACE, AGENT_MANAGER_IFACE, AGENT_PATH, BATTERY_IFACE, BLUEZ, DEVICE_IFACE,
  MEDIA_CONTROL_IFACE, OBJECT_MANAGER, PROPERTIES, ROOT_PATH,
} from '../src/tray/bt/bluez.js'

const ADAPTER_PATH = '/org/bluez/hci0'
const HEADSET_PATH = '/org/bluez/hci0/dev_11_22_33_44_55_66'
const KEYBOARD_PATH = '/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF'
const MOUSE_PATH = '/org/bluez/hci0/dev_22_33_44_55_66_77'
const PHONE_PATH = '/org/bluez/hci0/dev_33_44_55_66_77_88'
const HEADSET = '11:22:33:44:55:66'
const KEYBOARD = 'AA:BB:CC:DD:EE:FF'
const MOUSE = '22:33:44:55:66:77'
const PHONE = '33:44:55:66:77:88'
const A2DP = ['0000110b-0000-1000-8000-00805f9b34fb']

const v = (signature, value) => ({ signature, value })
const props = (entries) => new Map(Object.entries(entries))
const settle = () => new Promise((resolve) => {
  setTimeout(resolve, 0)
})
const named = (name, detail = '') => {
  const error = new Error(detail || name)
  error.name = name
  return error
}

const adapter_props = () =>
  props({
    Address: v('s', 'BC:76:70:1A:2B:3C'),
    Alias: v('s', 'dominux'),
    Powered: v('b', true),
    Discovering: v('b', false),
    Discoverable: v('b', false),
    Pairable: v('b', true),
    UUIDs: v('as', A2DP),
  })

const device_props = (fields) =>
  props({
    Address: v('s', fields.address),
    Name: v('s', fields.name),
    Alias: v('s', fields.name),
    Icon: v('s', fields.icon),
    Class: v('u', fields.class ?? 0),
    Connected: v('b', fields.connected === true),
    Paired: v('b', fields.paired === true),
    Trusted: v('b', fields.trusted === true),
    Adapter: v('o', ADAPTER_PATH),
    ServicesResolved: v('b', fields.resolved === true),
    RSSI: v('n', fields.rssi ?? -127),
    ...(fields.uuids === undefined ? {} : { UUIDs: v('as', fields.uuids) }),
  })

const headset_props = () =>
  device_props({
    address: HEADSET, name: 'WH-1000XM4', icon: 'audio-headset', class: 0x240418, connected: true,
    paired: true, trusted: true, resolved: true, rssi: -40, uuids: A2DP,
  })
const keyboard_props = () =>
  device_props({
    address: KEYBOARD, name: 'Keyboard', icon: 'input-keyboard', class: 0x000540, paired: true, trusted: true,
  })
const mouse_props = () =>
  device_props({ address: MOUSE, name: 'Travel Mouse', icon: 'input-mouse', class: 0x000580, rssi: -55 })
const phone_props = () => device_props({ address: PHONE, name: 'Phone', icon: 'phone', rssi: -70 })
const battery_props = (percentage) => props({ Percentage: v('y', percentage) })

const managed = () =>
  new Map([
    [ADAPTER_PATH, new Map([[ADAPTER_IFACE, adapter_props()]])],
    [HEADSET_PATH, new Map([
      [DEVICE_IFACE, headset_props()],
      [BATTERY_IFACE, battery_props(90)],
      [MEDIA_CONTROL_IFACE, new Map()],
    ])],
    [KEYBOARD_PATH, new Map([[DEVICE_IFACE, keyboard_props()], [BATTERY_IFACE, battery_props(15)]])],
    [MOUSE_PATH, new Map([[DEVICE_IFACE, mouse_props()]])],
  ])

const matches = (rule, message) =>
  (rule.type ?? 'signal') === message.type &&
  ['sender', 'interface', 'member', 'path'].every((key) => rule[key] === undefined || rule[key] === message[key])

const create_bus = (options = {}) => {
  const calls = []
  const sent = []
  const handlers = []
  const failures = [...(options.failures ?? [])]
  const objects = options.objects ?? managed()
  let pair_resolver = null
  const next_failure = (key) => {
    const at = failures.findIndex((entry) => entry.key === key)
    return at < 0 ? null : failures.splice(at, 1)[0].error
  }
  const call = async (request) => {
    calls.push(request)
    const key = `${request.interface}.${request.member}`
    const failure = next_failure(key)
    if (failure !== null) return failure
    if (key === `${OBJECT_MANAGER}.GetManagedObjects`) return [objects]
    if (options.gate_pair === true && key === `${DEVICE_IFACE}.Pair`) {
      return new Promise((resolve) => {
        pair_resolver = resolve
      })
    }
    return []
  }
  const deliver = (message) => {
    for (const entry of [...handlers]) if (matches(entry.rule, message)) entry.handler(message)
  }
  return {
    calls,
    sent,
    call,
    on(rule, handler) {
      const entry = { rule, handler }
      handlers.push(entry)
      return () => {
        const at = handlers.indexOf(entry)
        if (at >= 0) handlers.splice(at, 1)
      }
    },
    send(fields) {
      sent.push(fields)
      return sent.length
    },
    emit(fields) {
      sent.push(fields)
      return sent.length
    },
    async pump() {
      return 0
    },
    signal(member, body, path = ADAPTER_PATH, iface = PROPERTIES) {
      deliver({ type: 'signal', sender: BLUEZ, interface: iface, member, path, body })
    },
    agent_call(member, body, serial = 40) {
      const message = {
        type: 'method_call', sender: ':1.9', path: AGENT_PATH, interface: AGENT_IFACE, member, serial, body,
      }
      deliver(message)
      return sent[sent.length - 1]
    },
    release_pair() {
      const resolve = pair_resolver
      pair_resolver = null
      if (resolve !== null) resolve([])
    },
  }
}

const setup = async (options = {}) => {
  const bus = options.bus ?? create_bus(options)
  let clock = options.clock ?? 1000
  const provider = create_bt({
    bus: options.bus === null ? null : bus,
    connect: options.connect,
    interval: 1,
    prompt_wait_ms: options.prompt_wait_ms ?? 0,
    now: () => clock,
  })
  await provider.refresh(clock)
  return {
    bus,
    provider,
    advance: (ms = 1) => {
      clock += ms
      return provider.refresh(clock)
    },
  }
}

const flat = (model) => model.sections.flatMap((entry) => entry.items)
const by_action = (model, action) => flat(model).find((entry) => entry.action === action)
const by_more = (model, action) => flat(model).find((entry) => entry.more === action)
const dialog_item = (model) =>
  model.sections[0].items.find((entry) => entry.kind === 'input' || entry.kind === 'secret')
const sets = (bus) =>
  bus.calls.filter((request) => request.member === 'Set').map((request) => ({
    iface: request.body[0],
    name: request.body[1],
    signature: request.body[2].signature,
    value: request.body[2].value,
  }))

await test('GetManagedObjects seeds the live adapter, devices, battery and glyphs', async () => {
  const { bus, provider } = await setup()
  assert.deepEqual(bus.calls[0], {
    destination: BLUEZ, path: ROOT_PATH, interface: OBJECT_MANAGER, member: 'GetManagedObjects',
    signature: '', body: [],
  })
  const element = provider.element()
  assert.equal(element.text, '󰂱')
  assert.equal(element.badge, 1)
  assert.equal(element.level, null)
  assert.equal(element.tone, 'good')
  const model = provider.menu()
  assert.equal(model.title, 'Bluetooth')
  assert.equal(model.subtitle, 'dominux')
  assert.deepEqual(model.sections[0].items.map((entry) => entry.label), ['Bluetooth', 'Scan'])
  const headset = by_more(model, `bt:more:${HEADSET}`)
  assert.equal(headset.label, 'WH-1000XM4')
  assert.equal(headset.detail, 'headset · connected')
  assert.equal(headset.icon, '󰋋')
  assert.equal(headset.trailing, '90%')
  assert.equal(headset.action, `device:${HEADSET}:disconnect`)
  assert.equal(by_action(model, `device:${KEYBOARD}:connect`), undefined, 'idle known device is folded')
  assert.equal(by_action(model, `device:pair:${MOUSE}`), undefined, 'discovery is hidden until scanning')
  assert.equal(flat(model).filter((entry) => entry.kind === 'meter').length, 0, 'battery is not a row')
})

await test('three devices plus adapter controls stay within six rows', async () => {
  const { provider } = await setup()
  const rows = flat(provider.menu())
  assert.ok(rows.length <= 6, `compact menu, got ${rows.length} rows`)
  assert.equal(rows.filter((entry) => entry.label === 'WH-1000XM4').length, 1)
  const labels = rows.map((entry) => entry.label).filter((label) => label !== '')
  assert.equal(new Set(labels).size, labels.length, 'no duplicate row labels')
  assert.ok(by_action(provider.menu(), 'bt:known') !== undefined, 'idle paired devices fold behind one row')
  await provider.act('bt:known')
  const known = flat(provider.menu())
  const keyboard = by_action(provider.menu(), `device:${KEYBOARD}:connect`)
  assert.equal(keyboard.label, 'Keyboard')
  assert.equal(keyboard.icon, '󰌌')
  assert.equal(keyboard.trailing, '15%')
  assert.equal(keyboard.tone, 'warn')
  assert.ok(known.length <= 6, `expanded known list, got ${known.length} rows`)
  assert.equal(known.filter((entry) => entry.label === 'Keyboard').length, 1)
  const known_labels = known.map((entry) => entry.label).filter((label) => label !== '')
  assert.equal(new Set(known_labels).size, known_labels.length, 'no duplicate row labels')
  await provider.act('bt:known')
  assert.equal(flat(provider.menu()).length, rows.length)
})

await test('discoverable is a third top row only while the adapter is discoverable', async () => {
  const { bus, provider } = await setup()
  assert.equal(by_action(provider.menu(), 'discoverable:on'), undefined)
  bus.signal('PropertiesChanged', [ADAPTER_IFACE, new Map([['Discoverable', v('b', true)]]), []])
  const top = provider.menu().sections[0].items
  assert.deepEqual(top.map((entry) => entry.label), ['Bluetooth', 'Scan', 'Discoverable'])
  bus.signal('PropertiesChanged', [ADAPTER_IFACE, new Map([['Discoverable', v('b', false)]]), []])
  assert.equal(by_action(provider.menu(), 'discoverable:off'), undefined)
})

await test('the ellipsis opens a five-row device context, not the primary action', async () => {
  const { provider } = await setup()
  const base = flat(provider.menu()).length
  await provider.act(`bt:more:${HEADSET}`)
  const model = provider.menu()
  const context = model.sections.find((entry) => entry.title === 'WH-1000XM4')
  assert.ok(context !== undefined, 'context names the device once, as its heading')
  assert.deepEqual(context.items.map((entry) => entry.label), ['Disconnect', 'Trusted', 'Rename', 'Remove', 'Back'])
  assert.equal(context.items.some((entry) => entry.label === 'WH-1000XM4'), false)
  assert.equal(by_more(model, `bt:more:${HEADSET}`).action, `device:${HEADSET}:disconnect`)
  assert.ok(flat(model).length <= base + 5)
  await provider.act('bt:back')
  assert.equal(flat(provider.menu()).length, base)
})

await test('scanning reveals only the six strongest unpaired devices, then folds them away', async () => {
  const objects = managed()
  for (const index of Array.from({ length: 8 }, (_, value) => value)) {
    const hex = index.toString(16).padStart(2, '0').toUpperCase()
    const address = `44:44:44:44:44:${hex}`
    objects.set(`/org/bluez/hci0/dev_44_44_44_44_44_${hex}`, new Map([[
      DEVICE_IFACE,
      device_props({ address, name: `Extra ${index}`, icon: 'phone', rssi: -20 - index * 5 }),
    ]]))
  }
  const { bus, provider } = await setup({ bus: create_bus({ objects }) })
  bus.signal('PropertiesChanged', [ADAPTER_IFACE, new Map([['Discovering', v('b', true)]]), []])
  const discovered = flat(provider.menu()).filter((entry) => entry.action?.startsWith('device:pair:'))
  assert.equal(discovered.length, 6)
  assert.deepEqual(discovered.map((entry) => entry.label), ['Extra 0', 'Extra 1', 'Extra 2', 'Extra 3', 'Extra 4', 'Extra 5'])
  bus.signal('PropertiesChanged', [ADAPTER_IFACE, new Map([['Discovering', v('b', false)]]), []])
  assert.equal(flat(provider.menu()).filter((entry) => entry.action?.startsWith('device:pair:')).length, 0)
})

await test('device_type derives a kind from icon, UUID or Class of Device', () => {
  assert.equal(device_type({ icon: 'input-keyboard' }), 'keyboard')
  assert.equal(device_type({ icon: 'audio-headset' }), 'headset')
  assert.equal(device_type({ uuids: ['0000110f-0000-1000-8000-00805f9b34fb'] }), 'gamepad')
  assert.equal(device_type({ class: 0x000540 }), 'keyboard')
  assert.equal(device_type({ class: 0x240404 }), 'headset')
  assert.equal(device_type({ class: 0x00020c }), 'phone')
  assert.equal(device_type({ class: 0x000580 }), 'mouse')
  assert.equal(device_type({}), 'other')
})

await test('InterfacesAdded, InterfacesRemoved and PropertiesChanged update the menu', async () => {
  const { bus, provider } = await setup()
  bus.signal('PropertiesChanged', [
    DEVICE_IFACE, new Map([['Connected', v('b', true)], ['RSSI', v('n', -30)]]), [],
  ], MOUSE_PATH)
  assert.equal(provider.element().text, '󰂱')
  assert.equal(provider.element().badge, 2)
  assert.equal(by_more(provider.menu(), `bt:more:${MOUSE}`).detail, 'mouse · connected')
  bus.signal('InterfacesAdded', [PHONE_PATH, new Map([[DEVICE_IFACE, phone_props()]])], '/', OBJECT_MANAGER)
  assert.equal(by_action(provider.menu(), `device:pair:${PHONE}`), undefined, 'a new discovery waits for scanning')
  bus.signal('PropertiesChanged', [ADAPTER_IFACE, new Map([['Discovering', v('b', true)]]), []])
  assert.equal(by_action(provider.menu(), `device:pair:${PHONE}`).icon, '󰏲')
  await provider.act('bt:known')
  assert.equal(by_action(provider.menu(), `device:${KEYBOARD}:connect`).icon, '󰌌')
  bus.signal('InterfacesRemoved', [KEYBOARD_PATH, [DEVICE_IFACE]], '/', OBJECT_MANAGER)
  assert.equal(by_action(provider.menu(), `device:${KEYBOARD}:connect`), undefined)
  assert.equal(provider.element().text, '󰂱')
  assert.equal(provider.element().badge, 2)
})

await test('power, discoverable and scan use Adapter1 and Properties.Set exactly', async () => {
  const { bus, provider, advance } = await setup()
  await provider.act('power:on')
  assert.deepEqual(sets(bus), [
    { iface: ADAPTER_IFACE, name: 'Powered', signature: 'b', value: true },
    { iface: ADAPTER_IFACE, name: 'Pairable', signature: 'b', value: true },
  ])
  await provider.act('power:off')
  assert.deepEqual(sets(bus).slice(-1), [
    { iface: ADAPTER_IFACE, name: 'Powered', signature: 'b', value: false },
  ])
  await provider.act('discoverable:on')
  assert.deepEqual(sets(bus).slice(-1), [
    { iface: ADAPTER_IFACE, name: 'Discoverable', signature: 'b', value: true },
  ])
  await provider.act('scan:start')
  const filter = bus.calls.find((request) => request.member === 'SetDiscoveryFilter')
  assert.equal(filter.interface, ADAPTER_IFACE)
  assert.equal(filter.signature, 'a{sv}')
  assert.equal(filter.body[0].get('Transport').value, 'auto')
  assert.equal(filter.body[0].get('DuplicateData').value, false)
  assert.ok(bus.calls.some((request) => request.member === 'StartDiscovery'))
  bus.signal('PropertiesChanged', [ADAPTER_IFACE, new Map([['Discovering', v('b', true)]]), []])
  await advance(30001)
  const stops = bus.calls.filter((request) => request.member === 'StopDiscovery')
  assert.equal(stops.length, 1)
  assert.equal(stops[0].interface, ADAPTER_IFACE)
})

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
    `${DEVICE_IFACE}.Pair`, `${PROPERTIES}.Set:Trusted`, `${DEVICE_IFACE}.Connect`,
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

await test('a failed pair leaves failed: <BlueZ error> on the device row', async () => {
  const failure = { key: `${DEVICE_IFACE}.Pair`, error: named('org.bluez.Error.AuthenticationFailed') }
  const { provider } = await setup({ failures: [failure] })
  await provider.act(`device:pair:${MOUSE}`)
  const row = by_action(provider.menu(), `device:pair:${MOUSE}`)
  assert.equal(row.detail, 'failed: org.bluez.Error.AuthenticationFailed')
  assert.equal(row.tone, 'bad')
})

await test('Connect retries once after ServicesResolved turns true', async () => {
  const failure = { key: `${DEVICE_IFACE}.Connect`, error: named('org.bluez.Error.Failed', 'try again') }
  const { bus, provider, advance } = await setup({ failures: [failure] })
  await provider.act(`device:${KEYBOARD}:connect`)
  assert.equal(bus.calls.filter((request) => request.member === 'Connect').length, 1)
  bus.signal('PropertiesChanged', [
    DEVICE_IFACE, new Map([['ServicesResolved', v('b', true)]]), [],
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

await test('create_bt exposes the tray contract', () => {
  const provider = create_bt()
  assert.deepEqual([provider.id, provider.title, provider.icon], ['bt', 'Bluetooth', '󰂯'])
  assert.equal(provider.interval, 1000)
  assert.equal(create_bt({ interval: 3000 }).interval, 3000)
})

await test('no adapter, an unreachable BlueZ and a failed connect degrade to labels', async () => {
  const provider = create_bt({ bus: create_bus({ objects: new Map() }), interval: 1 })
  await provider.refresh(1000)
  assert.equal(provider.element().tone, 'dim')
  assert.equal(provider.menu().subtitle, 'no adapter')
  assert.equal(flat(provider.menu())[0].label, 'No Bluetooth adapter')
  const failures = [{
    key: `${OBJECT_MANAGER}.GetManagedObjects`, error: named('org.freedesktop.DBus.Error.ServiceUnknown'),
  }]
  const unavailable = create_bt({ bus: create_bus({ failures }), interval: 1 })
  await unavailable.refresh(1000)
  assert.equal(unavailable.element().text, '󰂲')
  assert.equal(unavailable.menu().subtitle, 'BlueZ unavailable')
  assert.equal(flat(unavailable.menu())[0].label, 'BlueZ unavailable')
  assert.equal(flat(unavailable.menu())[0].tone, 'warn')
  const offline = create_bt({ connect: async () => new Error('no system bus'), interval: 1 })
  await offline.refresh(1000)
  assert.equal(offline.element().tone, 'dim')
  assert.ok(offline.menu().subtitle.includes('BlueZ unavailable'))
})
