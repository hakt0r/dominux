import { test, assert } from 'test:runner'
import { create_service } from '../src/bt/service.js'
import { create_rfkill } from '../src/bt/rfkill.js'
import { create_discovery } from '../src/bt/discovery.js'
import { decode_frame, encode_frame } from '../src/bt/mgmt/codec.js'
import { MGMT_EV, SETTINGS, STATUS, parse_bdaddr } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import {
  ADAPTER_IFACE, BATTERY_IFACE, BLUEZ_NAME, DBUS_IFACE, DBUS_PATH, DEVICE_IFACE, ERROR,
  INTROSPECTABLE, MEDIA_CONTROL_IFACE, OBJECT_MANAGER, PROPERTIES,
} from '../src/bt/dbus/names.js'

const ADAPTER = 'BC:76:70:1A:2B:3C'
const HEADSET = '11:22:33:44:55:66'
const KEYBOARD = 'AA:BB:CC:DD:EE:FF'
const PHONE = '33:44:55:66:77:88'
const HEADSET_PATH = '/org/bluez/hci0/dev_11_22_33_44_55_66'
const ADAPTER_PATH = '/org/bluez/hci0'
const A2DP = '0000110b-0000-1000-8000-00805f9b34fb'
const HR = '0000180d-0000-1000-8000-00805f9b34fb'
const v = (signature, value) => ({ signature, value })
const settle = () => new Promise((resolve) => {
  setTimeout(resolve, 0)
})
const enc = new TextEncoder()
const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
const u16le = (value) => Uint8Array.of(value & 0xff, (value >> 8) & 0xff)
const u32le = (value) => Uint8Array.of(value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >> 24) & 0xff)
const addr_info = (address, type = 0) => Uint8Array.from([...parse_bdaddr(address), type])
const key_bytes = (base = 0) => Uint8Array.from({ length: 16 }, (_, index) => (base + index) & 0xff)

const ad = (type, ...data) => [data.length + 1, type, ...data]
const eir = (...parts) => Uint8Array.from(parts.flat())
const name_ad = (name) => ad(0x09, ...enc.encode(name))
const class_ad = (cod) => ad(0x0d, cod & 0xff, (cod >> 8) & 0xff, (cod >> 16) & 0xff)
const uuid16_ad = (value) => ad(0x03, value & 0xff, (value >> 8) & 0xff)
const tx_ad = (value) => ad(0x0a, value & 0xff)
const flags_ad = (value) => ad(0x01, value)

const matches = (rule, message) => {
  if (rule.type !== undefined && rule.type !== message.type) return false
  if (rule.path !== undefined && rule.path !== message.path) return false
  if (rule.interface !== undefined && rule.interface !== message.interface) return false
  if (rule.member !== undefined && rule.member !== message.member) return false
  if (rule.sender !== undefined && rule.sender !== message.sender) return false
  return true
}

const create_bus = (options = {}) => {
  const sent = []
  const calls = []
  const names = []
  const handlers = []
  let serial = 100
  let call_response = options.on_call ?? (() => [])
  const deliver = async (message) => {
    for (const entry of [...handlers]) {
      if (!matches(entry.rule, message)) continue
      await entry.handler(message)
    }
  }
  return {
    unique_name: ':1.10',
    sent,
    calls,
    names,
    set_call_response(fn) {
      call_response = fn
    },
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
      sent.push({ type: 'signal', sender: BLUEZ_NAME, ...fields })
      return sent.length
    },
    async call(request) {
      calls.push(request)
      const result = await call_response(request)
      return result instanceof Error ? result : result ?? []
    },
    async pump() {
      return 0
    },
    request_name(name, flags) {
      names.push({ name, flags })
      return options.owner_code ?? { code: 1 }
    },
    release_name(name) {
      names.push({ name, released: true })
      return { code: 1 }
    },
    async invoke(fields) {
      const my_serial = serial + 1
      serial = my_serial
      const message = {
        type: 'method_call',
        sender: fields.sender ?? ':1.50',
        path: fields.path,
        interface: fields.interface,
        member: fields.member,
        signature: fields.signature ?? '',
        body: fields.body ?? [],
        serial: my_serial,
      }
      await deliver(message)
      const reply = [...sent].reverse().find((entry) => entry.replySerial === my_serial) ?? null
      return { message, reply }
    },
    async signal(fields) {
      await deliver({
        type: 'signal',
        sender: fields.sender ?? ':1.1',
        path: fields.path,
        interface: fields.interface,
        member: fields.member,
        signature: fields.signature ?? '',
        body: fields.body ?? [],
        serial: 1,
      })
    },
  }
}

const info_payload = (info) => {
  const out = new Uint8Array(280)
  out.set(parse_bdaddr(info.address), 0)
  const view = new DataView(out.buffer)
  out[6] = info.version ?? 0x0b
  view.setUint16(7, info.manufacturer ?? 0x000f, true)
  view.setUint32(9, info.supported_settings ?? 0x000fffff, true)
  view.setUint32(13, info.current_settings ?? 0, true)
  const cod = info.device_class ?? 0x00010c
  out[17] = cod & 0xff
  out[18] = (cod >> 8) & 0xff
  out[19] = (cod >> 16) & 0xff
  out.set(enc.encode(info.name ?? 'dominux').slice(0, 248), 20)
  out.set(enc.encode(info.short_name ?? 'dom').slice(0, 10), 269)
  return out
}

const index_list_payload = (indexes) => concat([u16le(indexes.length), ...indexes.map(u16le)])

const create_mgmt = (options = {}) => {
  const frames = []
  const handlers = []
  const state = {
    info: {
      address: ADAPTER,
      name: 'dominux',
      version: 0x0b,
      manufacturer: 0x000f,
      device_class: 0x00010c,
      current_settings: SETTINGS.POWERED | SETTINGS.CONNECTABLE | SETTINGS.BONDABLE | SETTINGS.SSP |
        SETTINGS.SECURE_CONN | SETTINGS.LE | SETTINGS.BREDR,
      ...(options.info ?? {}),
    },
    indexes: options.indexes ?? [0],
    failures: new Map(),
    silent: new Set(),
  }
  const push_bytes = (bytes) => {
    for (const handler of [...handlers]) handler(bytes)
  }
  const push_event = (event, index, payload = new Uint8Array(0)) => {
    const frame = encode_frame({ opcode: event, index, payload })
    push_bytes(frame)
    return frame
  }
  const complete = (opcode, index, data = new Uint8Array(0), status = 0) => {
    const payload = new Uint8Array(3 + data.length)
    payload[0] = opcode & 0xff
    payload[1] = (opcode >> 8) & 0xff
    payload[2] = status
    payload.set(data, 3)
    return push_event(MGMT_EV.CMD_COMPLETE, index, payload)
  }
  const status_reply = (opcode, index, status = 0) => {
    const payload = Uint8Array.of(opcode & 0xff, (opcode >> 8) & 0xff, status)
    return push_event(MGMT_EV.CMD_STATUS, index, payload)
  }
  const respond = (frame) => {
    if (state.silent.has(frame.opcode)) return
    const failure = state.failures.get(frame.opcode)
    if (failure !== undefined) {
      if (frame.opcode === MGMT_OP.PAIR_DEVICE || frame.opcode === MGMT_OP.CANCEL_PAIR_DEVICE) {
        status_reply(frame.opcode, frame.index, failure)
      } else {
        complete(frame.opcode, frame.index, new Uint8Array(0), failure)
      }
      return
    }
    switch (frame.opcode) {
      case MGMT_OP.READ_VERSION:
        return complete(frame.opcode, frame.index, Uint8Array.of(0x0b, 0x00, 0x00))
      case MGMT_OP.READ_COMMANDS:
        return complete(frame.opcode, frame.index, new Uint8Array(8).fill(0xff))
      case MGMT_OP.READ_INDEX_LIST:
        return complete(frame.opcode, frame.index, index_list_payload(state.indexes))
      case MGMT_OP.READ_INFO:
        return complete(frame.opcode, frame.index, info_payload(state.info))
      case MGMT_OP.PAIR_DEVICE:
      case MGMT_OP.CANCEL_PAIR_DEVICE:
        return status_reply(frame.opcode, frame.index, 0)
      default:
        return complete(frame.opcode, frame.index)
    }
  }
  const transport = {
    async send(bytes) {
      const decoded = decode_frame(bytes)
      frames.push(decoded)
      respond(decoded)
      return undefined
    },
    on_data(handler) {
      handlers.push(handler)
      return () => {
        const at = handlers.indexOf(handler)
        if (at >= 0) handlers.splice(at, 1)
      }
    },
    close() {
      handlers.length = 0
    },
  }
  return { transport, frames, state, push_event, complete, status_reply, push_bytes }
}

const push_device_found = (mgmt, fields) => {
  const block = fields.eir ?? new Uint8Array(0)
  const payload = new Uint8Array(14 + block.length)
  payload.set(addr_info(fields.address, fields.address_type ?? 0), 0)
  const view = new DataView(payload.buffer)
  view.setInt8(7, fields.rssi ?? -50)
  view.setUint32(8, fields.flags ?? 0, true)
  view.setUint16(12, block.length, true)
  payload.set(block, 14)
  return mgmt.push_event(MGMT_EV.DEVICE_FOUND, fields.index ?? 0, payload)
}

const push_connected = (mgmt, fields) => {
  const block = fields.eir ?? new Uint8Array(0)
  const payload = new Uint8Array(13 + block.length)
  payload.set(addr_info(fields.address, fields.address_type ?? 0), 0)
  const view = new DataView(payload.buffer)
  view.setUint32(7, fields.flags ?? 0, true)
  view.setUint16(11, block.length, true)
  payload.set(block, 13)
  return mgmt.push_event(MGMT_EV.DEVICE_CONNECTED, fields.index ?? 0, payload)
}

const push_device_event = (mgmt, event, fields, extra = []) =>
  mgmt.push_event(event, fields.index ?? 0, Uint8Array.from([...addr_info(fields.address, fields.address_type ?? 0), ...extra]))

const push_new_settings = (mgmt, index, bits) =>
  mgmt.push_event(MGMT_EV.NEW_SETTINGS, index, u32le(bits))

const setup = async (options = {}) => {
  const bus = options.bus ?? create_bus(options)
  const mgmt = options.mgmt ?? create_mgmt(options)
  let clock = options.clock ?? 1000
  const now = () => clock
  const rfkill = options.rfkill ?? create_rfkill({ read: () => [], now })
  const service = create_service({
    bus,
    transport: mgmt.transport,
    store: options.store ?? null,
    now,
    rfkill,
    connect_device: options.connect_device ?? null,
  })
  const started = await service.start()
  assert.equal(started, true)
  return {
    bus,
    mgmt,
    service,
    rfkill,
    advance: async (ms = 1) => {
      clock += ms
      return service.tick()
    },
  }
}

const managed = async (bus) => {
  const reply = await bus.invoke({ path: '/', interface: OBJECT_MANAGER, member: 'GetManagedObjects' })
  assert.equal(reply.reply.type, 'method_return')
  return reply.reply.body[0]
}

const get_property = async (bus, path, iface, name) => {
  const reply = await bus.invoke({
    path, interface: PROPERTIES, member: 'Get', signature: 'ss', body: [iface, name],
  })
  return reply.reply
}

const set_property = (bus, path, iface, name, signature, value) =>
  bus.invoke({
    path, interface: PROPERTIES, member: 'Set', signature: 'ssv', body: [iface, name, v(signature, value)],
  })

const flatten = (sent, member) => sent.filter((entry) => entry.member === member)

await test('service start reads version, commands, indexes and info and publishes Adapter1 exactly', async () => {
  const { bus, mgmt, service, advance } = await setup()
  assert.deepEqual(mgmt.frames.slice(0, 4).map((frame) => frame.opcode), [
    MGMT_OP.READ_VERSION, MGMT_OP.READ_COMMANDS, MGMT_OP.READ_INDEX_LIST, MGMT_OP.READ_INFO,
  ])
  assert.equal(mgmt.frames[3].index, 0)
  assert.deepEqual(bus.names[0], { name: 'org.bluez', flags: 0 })
  await advance(1)
  const objects = await managed(bus)
  const adapter = objects.get(ADAPTER_PATH).get(ADAPTER_IFACE)
  assert.deepEqual(adapter.get('Address'), v('s', ADAPTER))
  assert.deepEqual(adapter.get('AddressType'), v('s', 'public'))
  assert.deepEqual(adapter.get('Name'), v('s', 'dominux'))
  assert.deepEqual(adapter.get('Alias'), v('s', 'dominux'))
  assert.deepEqual(adapter.get('Class'), v('u', 0x00010c))
  assert.deepEqual(adapter.get('Powered'), v('b', true))
  assert.deepEqual(adapter.get('PowerState'), v('s', 'on'))
  assert.deepEqual(adapter.get('Connectable'), v('b', true))
  assert.deepEqual(adapter.get('Pairable'), v('b', true))
  assert.deepEqual(adapter.get('Discoverable'), v('b', false))
  assert.deepEqual(adapter.get('DiscoverableTimeout'), v('u', 180))
  assert.deepEqual(adapter.get('PairableTimeout'), v('u', 0))
  assert.deepEqual(adapter.get('Discovering'), v('b', false))
  assert.ok(adapter.get('UUIDs').value.includes('00001124-0000-1000-8000-00805f9b34fb'))
  assert.equal(adapter.get('Modalias').signature, 's')
  assert.deepEqual(adapter.get('Roles'), v('as', ['central', 'peripheral']))
  assert.deepEqual(adapter.get('Manufacturer'), v('q', 0x000f))
  assert.deepEqual(adapter.get('Version'), v('y', 0x0b))

  const filters = await bus.invoke({
    path: ADAPTER_PATH, interface: ADAPTER_IFACE, member: 'GetDiscoveryFilters',
  })
  assert.equal(filters.reply.signature, 'as')
  assert.ok(filters.reply.body[0].includes('Transport'))
  assert.ok(filters.reply.body[0].includes('UUIDs'))

  const introspect = await bus.invoke({
    path: ADAPTER_PATH, interface: INTROSPECTABLE, member: 'Introspect',
  })
  assert.ok(introspect.reply.body[0].includes('<interface name="org.bluez.Adapter1">'))
  assert.ok(introspect.reply.body[0].includes('StartDiscovery'))
  service.stop()
})

await test('adapter property writes send mgmt frames and coalesce batched PropertiesChanged', async () => {
  const { bus, mgmt, service, advance } = await setup()
  await advance(1)
  bus.sent.length = 0
  mgmt.frames.length = 0
  const off = await set_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Powered', 'b', false)
  assert.equal(off.reply.type, 'method_return')
  assert.equal(mgmt.frames.at(-1).opcode, MGMT_OP.SET_POWERED)
  assert.equal(mgmt.frames.at(-1).payload[0], 0)
  const pairable = await set_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Pairable', 'b', false)
  assert.equal(pairable.reply.type, 'method_return')
  assert.equal(mgmt.frames.at(-1).opcode, MGMT_OP.SET_BONDABLE)
  assert.equal(mgmt.frames.at(-1).payload[0], 0)
  assert.equal(bus.sent.filter((entry) => entry.member === 'PropertiesChanged').length, 0)
  await advance(1)
  const changed = flatten(bus.sent, 'PropertiesChanged')
  assert.equal(changed.length, 1)
  assert.equal(changed[0].body[0], ADAPTER_IFACE)
  assert.deepEqual(changed[0].body[1].get('Powered'), v('b', false))
  assert.deepEqual(changed[0].body[1].get('PowerState'), v('s', 'off'))
  assert.deepEqual(changed[0].body[1].get('Pairable'), v('b', false))

  bus.sent.length = 0
  await set_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Powered', 'b', true)
  const discoverable = await set_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Discoverable', 'b', true)
  assert.equal(discoverable.reply.type, 'method_return')
  const set_disc = mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.SET_DISCOVERABLE).at(-1)
  assert.equal(set_disc.payload[0], 1)
  assert.equal(set_disc.payload[1] | (set_disc.payload[2] << 8), 180)
  const alias = await set_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Alias', 's', 'Lab Box')
  assert.equal(alias.reply.type, 'method_return')
  const local_name = mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.SET_LOCAL_NAME).at(-1)
  assert.ok(dec_text(local_name.payload).startsWith('Lab Box'))
  await advance(1)
  const alias_prop = await get_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Alias')
  assert.deepEqual(alias_prop.body[0], v('s', 'Lab Box'))
  const discoverable_prop = await get_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Discoverable')
  assert.deepEqual(discoverable_prop.body[0], v('b', true))

  push_new_settings(mgmt, 0, SETTINGS.CONNECTABLE | SETTINGS.BONDABLE)
  await advance(1)
  const off_prop = await get_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Powered')
  assert.deepEqual(off_prop.body[0], v('b', false))
  const power_state = await get_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'PowerState')
  assert.deepEqual(power_state.body[0], v('s', 'off'))
  service.stop()
})

const dec_text = (bytes) => new TextDecoder().decode(bytes).replace(/\0+$/, '')

await test('discovery sessions refcount per sender, select transport by filter and clean up on disconnect', async () => {
  const { bus, mgmt, service, advance } = await setup()
  await advance(1)
  mgmt.frames.length = 0

  const filter = new Map([
    ['Transport', v('s', 'le')],
    ['DuplicateData', v('b', true)],
    ['RSSI', v('n', -60)],
    ['UUIDs', v('as', [HR])],
  ])
  const set_filter = await bus.invoke({
    sender: ':1.20', path: ADAPTER_PATH, interface: ADAPTER_IFACE, member: 'SetDiscoveryFilter',
    signature: 'a{sv}', body: [filter],
  })
  assert.equal(set_filter.reply.type, 'method_return')
  const start_a = await bus.invoke({
    sender: ':1.20', path: ADAPTER_PATH, interface: ADAPTER_IFACE, member: 'StartDiscovery',
  })
  assert.equal(start_a.reply.type, 'method_return')
  const started_le = mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.START_DISCOVERY)
  assert.equal(started_le.length, 1)
  assert.equal(started_le[0].payload[0], 6)
  const duplicate = await bus.invoke({
    sender: ':1.20', path: ADAPTER_PATH, interface: ADAPTER_IFACE, member: 'StartDiscovery',
  })
  assert.equal(duplicate.reply.type, 'error')
  assert.equal(duplicate.reply.errorName, ERROR.AlreadyExists)

  push_event_discovering(mgmt, 0, 6, true)
  await advance(1)
  const discovering = await get_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Discovering')
  assert.deepEqual(discovering.body[0], v('b', true))

  const start_b = await bus.invoke({
    sender: ':1.21', path: ADAPTER_PATH, interface: ADAPTER_IFACE, member: 'StartDiscovery',
  })
  assert.equal(start_b.reply.type, 'method_return')
  const starts = mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.START_DISCOVERY)
  const stops = mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.STOP_DISCOVERY)
  assert.equal(starts.at(-1).payload[0], 7)
  assert.equal(stops.at(-1).payload[0], 6)
  const stop_a = await bus.invoke({
    sender: ':1.20', path: ADAPTER_PATH, interface: ADAPTER_IFACE, member: 'StopDiscovery',
  })
  assert.equal(stop_a.reply.type, 'method_return')
  const stop_b = await bus.invoke({
    sender: ':1.21', path: ADAPTER_PATH, interface: ADAPTER_IFACE, member: 'StopDiscovery',
  })
  assert.equal(stop_b.reply.type, 'method_return')
  assert.equal(mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.STOP_DISCOVERY).at(-1).payload[0], 7)
  const stop_again = await bus.invoke({
    sender: ':1.21', path: ADAPTER_PATH, interface: ADAPTER_IFACE, member: 'StopDiscovery',
  })
  assert.equal(stop_again.reply.type, 'error')
  assert.equal(stop_again.reply.errorName, ERROR.Failed)

  const bad_filter = await bus.invoke({
    sender: ':1.22', path: ADAPTER_PATH, interface: ADAPTER_IFACE, member: 'SetDiscoveryFilter',
    signature: 'a{sv}', body: [new Map([['Bogus', v('b', true)]])],
  })
  assert.equal(bad_filter.reply.errorName, ERROR.InvalidArguments)
  const bad_transport = await bus.invoke({
    sender: ':1.22', path: ADAPTER_PATH, interface: ADAPTER_IFACE, member: 'SetDiscoveryFilter',
    signature: 'a{sv}', body: [new Map([['Transport', v('s', 'carrier-pigeon')]])],
  })
  assert.equal(bad_transport.reply.errorName, ERROR.InvalidArguments)

  const start_c = await bus.invoke({
    sender: ':1.23', path: ADAPTER_PATH, interface: ADAPTER_IFACE, member: 'StartDiscovery',
  })
  assert.equal(start_c.reply.type, 'method_return')
  const before_count = mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.STOP_DISCOVERY).length
  await bus.signal({
    path: DBUS_PATH, interface: DBUS_IFACE, member: 'NameOwnerChanged', signature: 'sss',
    body: [':1.23', ':', ''],
  })
  await settle()
  assert.ok(mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.STOP_DISCOVERY).length > before_count)

  await set_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Powered', 'b', false)
  await advance(1)
  const off_start = await bus.invoke({
    sender: ':1.24', path: ADAPTER_PATH, interface: ADAPTER_IFACE, member: 'StartDiscovery',
  })
  assert.equal(off_start.reply.errorName, ERROR.NotReady)
  const off_filter = await bus.invoke({
    sender: ':1.24', path: ADAPTER_PATH, interface: ADAPTER_IFACE, member: 'SetDiscoveryFilter',
    signature: 'a{sv}', body: [new Map()],
  })
  assert.equal(off_filter.reply.errorName, ERROR.NotReady)
  service.stop()
})

const push_event_discovering = (mgmt, index, type, discovering) =>
  mgmt.push_event(MGMT_EV.DISCOVERING, index, Uint8Array.of(type, discovering ? 1 : 0))

await test('discovery filters and duplicate-data suppression work on records', async () => {
  const frames = []
  const discovery = create_discovery({
    index: 0,
    request: async (frame) => {
      frames.push(decode_frame(frame))
      return { event: MGMT_EV.CMD_COMPLETE, index: 0, opcode: 0, status: 0, data: new Uint8Array(0) }
    },
    now: () => 1000,
  })
  assert.equal(await discovery.set_filter(':1.1', new Map([
    ['Transport', v('s', 'le')],
    ['RSSI', v('n', -70)],
    ['UUIDs', v('as', [HR])],
  ])), null)
  assert.equal(await discovery.start(':1.1'), null)
  assert.equal(frames.at(-1).opcode, MGMT_OP.START_DISCOVERY)
  assert.equal(frames.at(-1).payload[0], 6)
  const parsed = { name: 'Band', flags: 0x06, uuids16: [HR], uuids32: [], uuids128: [], tx_power: -4, device_class: 0 }
  const event = { address: HEADSET, address_type: 1, rssi: -50 }
  assert.equal(discovery.accepts(event, parsed), true)
  assert.equal(discovery.accepts(event, parsed), false)
  assert.equal(discovery.accepts({ ...event, rssi: -80 }, parsed), false)
  assert.equal(discovery.accepts({ ...event, address_type: 0 }, parsed), false)
  assert.equal(discovery.accepts(event, { ...parsed, uuids16: [] }), false)
  assert.equal(await discovery.set_filter(':1.1', new Map([['DuplicateData', v('b', true)]])), null)
  assert.equal(discovery.accepts({ ...event, rssi: -50 }, parsed), true)
  assert.equal(discovery.accepts({ ...event, rssi: -50 }, parsed), true)
  assert.equal(await discovery.stop(':1.1'), null)
  assert.equal(frames.at(-1).opcode, MGMT_OP.STOP_DISCOVERY)
})

await test('Device1 upserts from DEVICE_FOUND/EIR, updates properties, battery, connection and removal', async () => {
  const { bus, mgmt, service, advance } = await setup()
  await advance(1)
  bus.sent.length = 0
  const block = eir(flags_ad(0x06), name_ad('WH-1000XM4'), class_ad(0x240404), uuid16_ad(0x110b), tx_ad(-4))
  push_device_found(mgmt, { address: HEADSET, address_type: 0, rssi: -40, eir: block })
  await advance(1)
  const added = flatten(bus.sent, 'InterfacesAdded')
  assert.equal(added.length, 1)
  assert.equal(added[0].signature, 'oa{sa{sv}}')
  assert.equal(added[0].body[0], HEADSET_PATH)
  const interfaces = added[0].body[1]
  const device = interfaces.get(DEVICE_IFACE)
  assert.deepEqual(device.get('Address'), v('s', HEADSET))
  assert.deepEqual(device.get('AddressType'), v('s', 'public'))
  assert.deepEqual(device.get('Name'), v('s', 'WH-1000XM4'))
  assert.deepEqual(device.get('Alias'), v('s', 'WH-1000XM4'))
  assert.deepEqual(device.get('Icon'), v('s', 'audio-headset'))
  assert.deepEqual(device.get('Class'), v('u', 0x240404))
  assert.deepEqual(device.get('UUIDs'), v('as', [A2DP]))
  assert.deepEqual(device.get('RSSI'), v('n', -40))
  assert.deepEqual(device.get('TxPower'), v('n', -4))
  assert.deepEqual(device.get('Paired'), v('b', false))
  assert.deepEqual(device.get('Bonded'), v('b', false))
  assert.deepEqual(device.get('Connected'), v('b', false))
  assert.deepEqual(device.get('Trusted'), v('b', false))
  assert.deepEqual(device.get('Blocked'), v('b', false))
  assert.deepEqual(device.get('WakeAllowed'), v('b', false))
  assert.deepEqual(device.get('Adapter'), v('o', ADAPTER_PATH))
  assert.deepEqual(device.get('LegacyPairing'), v('b', false))
  assert.deepEqual(device.get('ServicesResolved'), v('b', false))
  assert.ok(interfaces.has(MEDIA_CONTROL_IFACE))
  assert.equal(interfaces.has(BATTERY_IFACE), false)

  bus.sent.length = 0
  await set_property(bus, HEADSET_PATH, DEVICE_IFACE, 'Trusted', 'b', true)
  await set_property(bus, HEADSET_PATH, DEVICE_IFACE, 'Alias', 's', 'Headphones')
  await set_property(bus, HEADSET_PATH, DEVICE_IFACE, 'WakeAllowed', 'b', true)
  await advance(1)
  const changes = flatten(bus.sent, 'PropertiesChanged')
  assert.equal(changes.length, 1)
  assert.equal(changes[0].path, HEADSET_PATH)
  assert.equal(changes[0].body[0], DEVICE_IFACE)
  assert.deepEqual(changes[0].body[1].get('Trusted'), v('b', true))
  assert.deepEqual(changes[0].body[1].get('Alias'), v('s', 'Headphones'))
  assert.deepEqual(changes[0].body[1].get('WakeAllowed'), v('b', true))
  const alias_prop = await get_property(bus, HEADSET_PATH, DEVICE_IFACE, 'Name')
  assert.deepEqual(alias_prop.body[0], v('s', 'WH-1000XM4'))

  const blocked = await set_property(bus, HEADSET_PATH, DEVICE_IFACE, 'Blocked', 'b', true)
  assert.equal(blocked.reply.type, 'method_return')
  const block_frame = mgmt.frames.filter((frame) => frame.opcode === MGMT_OP.BLOCK_DEVICE).at(-1)
  assert.equal(block_frame.index, 0)
  assert.equal(block_frame.payload[6], 0)
  await advance(1)
  const blocked_prop = await get_property(bus, HEADSET_PATH, DEVICE_IFACE, 'Blocked')
  assert.deepEqual(blocked_prop.body[0], v('b', true))

  bus.sent.length = 0
  push_connected(mgmt, { address: HEADSET, address_type: 0 })
  await advance(1)
  const connected = await get_property(bus, HEADSET_PATH, DEVICE_IFACE, 'Connected')
  assert.deepEqual(connected.body[0], v('b', true))

  bus.sent.length = 0
  service.host(0).set_battery(HEADSET, 87)
  await advance(1)
  const battery_added = flatten(bus.sent, 'InterfacesAdded')
  assert.equal(battery_added.length, 1)
  assert.equal(battery_added[0].body[0], HEADSET_PATH)
  assert.deepEqual(battery_added[0].body[1].get(BATTERY_IFACE).get('Percentage'), v('y', 87))

  bus.sent.length = 0
  service.host(0).set_battery(HEADSET, 90)
  await advance(1)
  const battery_changed = flatten(bus.sent, 'PropertiesChanged')
  assert.equal(battery_changed.length, 1)
  assert.equal(battery_changed[0].body[0], BATTERY_IFACE)
  assert.deepEqual(battery_changed[0].body[1].get('Percentage'), v('y', 90))

  bus.sent.length = 0
  push_device_event(mgmt, MGMT_EV.DEVICE_DISCONNECTED, { address: HEADSET }, [0x13])
  await advance(1)
  const disconnected = await get_property(bus, HEADSET_PATH, DEVICE_IFACE, 'Connected')
  assert.deepEqual(disconnected.body[0], v('b', false))
  const signal = bus.sent.find((entry) => entry.interface === DEVICE_IFACE && entry.member === 'Disconnected')
  assert.ok(signal !== undefined)
  assert.equal(signal.signature, 'ss')
  assert.equal(signal.body[0], 'org.bluez.Reason.Remote')
  assert.equal(signal.body[1], '19')

  bus.sent.length = 0
  push_device_event(mgmt, MGMT_EV.CONNECT_FAILED, { address: HEADSET }, [STATUS.AUTH_FAILED])
  await advance(1)
  const failed_signal = bus.sent.find((entry) => entry.interface === DEVICE_IFACE && entry.member === 'Disconnected')
  assert.equal(failed_signal.body[0], 'org.bluez.Reason.Authentication')

  bus.sent.length = 0
  const remove = await bus.invoke({
    path: ADAPTER_PATH, interface: ADAPTER_IFACE, member: 'RemoveDevice', signature: 'o', body: [HEADSET_PATH],
  })
  assert.equal(remove.reply.type, 'method_return')
  assert.ok(mgmt.frames.some((frame) => frame.opcode === MGMT_OP.UNPAIR_DEVICE))
  assert.ok(mgmt.frames.some((frame) => frame.opcode === MGMT_OP.REMOVE_DEVICE))
  await advance(1)
  const removed = flatten(bus.sent, 'InterfacesRemoved')
  assert.equal(removed.length, 1)
  assert.equal(removed[0].signature, 'oas')
  assert.equal(removed[0].body[0], HEADSET_PATH)
  assert.ok(removed[0].body[1].includes(DEVICE_IFACE))
  assert.ok(removed[0].body[1].includes(BATTERY_IFACE))
  const objects = await managed(bus)
  assert.equal(objects.has(HEADSET_PATH), false)
  const missing = await bus.invoke({
    path: ADAPTER_PATH, interface: ADAPTER_IFACE, member: 'RemoveDevice', signature: 'o', body: [HEADSET_PATH],
  })
  assert.equal(missing.reply.errorName, ERROR.DoesNotExist)
  service.stop()
})

await test('rfkill drives PowerState and blocks Set Powered with NotReady', async () => {
  let blocked = true
  const bus = create_bus()
  const mgmt = create_mgmt({ info: { current_settings: SETTINGS.CONNECTABLE | SETTINGS.BONDABLE } })
  let clock = 1000
  const rfkill = create_rfkill({ read: () => [{ type: 'bluetooth', soft: blocked, hard: false }], now: () => clock })
  const service = create_service({ bus, transport: mgmt.transport, store: null, now: () => clock, rfkill })
  assert.equal(await service.start(), true)
  await service.tick()
  const power_state = await get_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'PowerState')
  assert.deepEqual(power_state.body[0], v('s', 'off-blocked'))
  mgmt.frames.length = 0
  const set_power = await set_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Powered', 'b', true)
  assert.equal(set_power.reply.type, 'error')
  assert.equal(set_power.reply.errorName, ERROR.NotReady)
  assert.equal(mgmt.frames.some((frame) => frame.opcode === MGMT_OP.SET_POWERED), false)

  blocked = false
  clock += 1001
  bus.sent.length = 0
  await service.tick()
  const unblocked = await get_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'PowerState')
  assert.deepEqual(unblocked.body[0], v('s', 'off'))
  assert.ok(flatten(bus.sent, 'PropertiesChanged').some((entry) => entry.body[1].has('PowerState')))
  service.stop()
})

await test('NEW_SETTINGS power off disconnects devices and INDEX_ADDED/REMOVED manages adapters', async () => {
  const { bus, mgmt, service, advance } = await setup({ indexes: [0] })
  await advance(1)
  push_device_found(mgmt, { address: HEADSET, address_type: 0, rssi: -40, eir: eir(name_ad('Phone')) })
  await advance(1)
  push_connected(mgmt, { address: HEADSET, address_type: 0 })
  await advance(1)
  assert.deepEqual((await get_property(bus, HEADSET_PATH, DEVICE_IFACE, 'Connected')).body[0], v('b', true))
  bus.sent.length = 0
  push_new_settings(mgmt, 0, SETTINGS.CONNECTABLE | SETTINGS.BONDABLE)
  await advance(1)
  assert.deepEqual((await get_property(bus, HEADSET_PATH, DEVICE_IFACE, 'Connected')).body[0], v('b', false))
  assert.deepEqual((await get_property(bus, ADAPTER_PATH, ADAPTER_IFACE, 'Powered')).body[0], v('b', false))

  mgmt.state.indexes = [0, 1]
  mgmt.push_event(MGMT_EV.INDEX_ADDED, 1)
  await settle()
  await advance(1)
  const objects = await managed(bus)
  assert.ok(objects.has('/org/bluez/hci1'))
  assert.ok(mgmt.frames.some((frame) => frame.opcode === MGMT_OP.READ_INFO && frame.index === 1))
  mgmt.push_event(MGMT_EV.INDEX_REMOVED, 1)
  await advance(1)
  const after = await managed(bus)
  assert.equal(after.has('/org/bluez/hci1'), false)
  service.stop()
})
