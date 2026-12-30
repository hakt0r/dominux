// bt — the Bluetooth provider over a fake system bus. The fake speaks the exact
// BlueZ interfaces: ObjectManager objects, Properties.Set and Agent1 callbacks.

import { create_bt } from '../src/tray/bt/index.js'
import {
  ADAPTER_IFACE,
  AGENT_IFACE,
  AGENT_PATH,
  BATTERY_IFACE,
  BLUEZ,
  DEVICE_IFACE,
  MEDIA_CONTROL_IFACE,
  OBJECT_MANAGER,
  PROPERTIES,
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
const settle = () =>
  new Promise((resolve) => {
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
    address: HEADSET,
    name: 'WH-1000XM4',
    icon: 'audio-headset',
    class: 0x240418,
    connected: true,
    paired: true,
    trusted: true,
    resolved: true,
    rssi: -40,
    uuids: A2DP,
  })
const keyboard_props = () =>
  device_props({
    address: KEYBOARD,
    name: 'Keyboard',
    icon: 'input-keyboard',
    class: 0x000540,
    paired: true,
    trusted: true,
  })
const mouse_props = () =>
  device_props({ address: MOUSE, name: 'Travel Mouse', icon: 'input-mouse', class: 0x000580, rssi: -55 })
const phone_props = () => device_props({ address: PHONE, name: 'Phone', icon: 'phone', rssi: -70 })
const battery_props = (percentage) => props({ Percentage: v('y', percentage) })

const managed = () =>
  new Map([
    [ADAPTER_PATH, new Map([[ADAPTER_IFACE, adapter_props()]])],
    [
      HEADSET_PATH,
      new Map([
        [DEVICE_IFACE, headset_props()],
        [BATTERY_IFACE, battery_props(90)],
        [MEDIA_CONTROL_IFACE, new Map()],
      ]),
    ],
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
        type: 'method_call',
        sender: ':1.9',
        path: AGENT_PATH,
        interface: AGENT_IFACE,
        member,
        serial,
        body,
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
    interval: options.interval ?? 1,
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

export {
  A2DP,
  ADAPTER_PATH,
  adapter_props,
  battery_props,
  by_action,
  by_more,
  create_bus,
  device_props,
  dialog_item,
  flat,
  HEADSET,
  HEADSET_PATH,
  headset_props,
  KEYBOARD,
  KEYBOARD_PATH,
  keyboard_props,
  managed,
  matches,
  MOUSE,
  MOUSE_PATH,
  mouse_props,
  named,
  PHONE,
  PHONE_PATH,
  phone_props,
  props,
  sets,
  settle,
  setup,
  v,
}
