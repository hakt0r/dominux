import { assert, test } from 'test:runner'
import { create_service } from '../src/bt/service.js'
import { create_rfkill } from '../src/bt/rfkill.js'
import { create_bt } from '../src/tray/bt/index.js'
import { decode_frame, encode_frame } from '../src/bt/mgmt/codec.js'
import { MGMT_EV, parse_bdaddr, SETTINGS } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import { AGENT_PATH } from '../src/tray/bt/bluez.js'
import { BLUEZ_NAME } from '../src/bt/dbus/names.js'

const ADAPTER = 'BC:76:70:1A:2B:3C'
const HEADSET = '11:22:33:44:55:66'
const HEADSET_PATH = '/org/bluez/hci0/dev_11_22_33_44_55_66'
const v = (signature, value) => ({ signature, value })
const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
const enc = new TextEncoder()
const addr_info = (address, type = 0) => Uint8Array.from([...parse_bdaddr(address), type])
const ad = (type, ...data) => [data.length + 1, type, ...data]
const eir = (...parts) => Uint8Array.from(parts.flat())
const name_ad = (name) => ad(0x09, ...enc.encode(name))
const class_ad = (cod) => ad(0x0d, cod & 0xff, (cod >> 8) & 0xff, (cod >> 16) & 0xff)
const uuid16_ad = (value) => ad(0x03, value & 0xff, (value >> 8) & 0xff)
const flat = (model) => model.sections.flatMap((entry) => entry.items)
const by_action = (model, action) => flat(model).find((entry) => entry.action === action)
const dialog_item = (model) =>
  model.sections.flatMap((entry) => entry.items).find((entry) => entry.kind === 'input' || entry.kind === 'secret')

const matches = (rule, message) => {
  if (rule.type !== undefined && rule.type !== message.type) return false
  if (rule.path !== undefined && rule.path !== message.path) return false
  if (rule.interface !== undefined && rule.interface !== message.interface) return false
  if (rule.member !== undefined && rule.member !== message.member) return false
  if (rule.sender !== undefined && rule.sender !== message.sender) return false
  return true
}

const reply_error = (fields) => {
  const name = fields.errorName ?? 'org.freedesktop.DBus.Error.Failed'
  const detail = Array.isArray(fields.body) && typeof fields.body[0] === 'string' ? fields.body[0] : name
  const error = new Error(`${name}: ${detail}`)
  error.name = name
  return error
}

const create_bridge_bus = () => {
  const sent = []
  const calls = []
  const names = []
  const handlers = []
  const pending = new Map()
  let serial = 100
  let closed = false
  const next_serial = () => {
    serial += 1
    return serial
  }
  const deliver = async (message, scope = 'all') => {
    for (const entry of [...handlers]) {
      if (!matches(entry.rule, message)) continue
      const catch_all = entry.rule.path === undefined && entry.rule.interface === undefined &&
        entry.rule.member === undefined && entry.rule.sender === undefined
      if (message.type === 'method_call' && scope === 'local' && catch_all) continue
      const result = entry.handler(message)
      if (result !== null && typeof result === 'object' && typeof result.then === 'function') await result
    }
  }
  return {
    unique_name: ':1.20',
    sent,
    calls,
    names,
    get closed() {
      return closed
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
      if (fields.replySerial !== undefined && (fields.type === 'method_return' || fields.type === 'error')) {
        const entry = pending.get(fields.replySerial)
        if (entry !== undefined) {
          pending.delete(fields.replySerial)
          entry.resolve(fields.type === 'error' ? reply_error(fields) : fields.body)
        }
      }
      return sent.length
    },
    emit(fields) {
      const message = {
        type: 'signal',
        sender: BLUEZ_NAME,
        path: fields.path,
        interface: fields.interface,
        member: fields.member,
        signature: fields.signature ?? '',
        body: fields.body ?? [],
        serial: next_serial(),
      }
      sent.push(message)
      void deliver(message, 'signal').catch(() => {})
      return sent.length
    },
    async call(request) {
      calls.push(request)
      const local = request.destination === ':1.20'
      const my_serial = next_serial()
      const { promise, resolve } = Promise.withResolvers()
      pending.set(my_serial, { resolve })
      const message = {
        type: 'method_call',
        sender: local ? ':1.10' : ':1.20',
        destination: local ? ':1.20' : 'org.bluez',
        path: request.path,
        interface: request.interface,
        member: request.member,
        signature: request.signature ?? '',
        body: request.body ?? [],
        serial: my_serial,
      }
      void deliver(message, local ? 'local' : 'server').catch(() => {})
      return promise
    },
    async pump() {
      return 0
    },
    request_name(name, flags) {
      names.push({ name, flags })
      return { code: 1 }
    },
    release_name(name) {
      names.push({ name, released: true })
      return { code: 1 }
    },
    async close() {
      closed = true
    },
  }
}

const create_mgmt = () => {
  const frames = []
  const handlers = []
  const info = new Uint8Array(280)
  info.set(parse_bdaddr(ADAPTER), 0)
  const view = new DataView(info.buffer)
  info[6] = 0x0b
  view.setUint16(7, 0x000f, true)
  view.setUint32(9, 0x000fffff, true)
  view.setUint32(
    13,
    SETTINGS.POWERED | SETTINGS.CONNECTABLE | SETTINGS.BONDABLE | SETTINGS.SSP |
      SETTINGS.SECURE_CONN | SETTINGS.LE | SETTINGS.BREDR,
    true,
  )
  info.set(enc.encode('dominux'), 20)
  const push = (event, index, payload) => {
    const frame = encode_frame({ opcode: event, index, payload })
    for (const handler of [...handlers]) handler(frame)
    return frame
  }
  const complete = (opcode, index, data = new Uint8Array(0)) => {
    const payload = new Uint8Array(3 + data.length)
    payload[0] = opcode & 0xff
    payload[1] = (opcode >> 8) & 0xff
    payload.set(data, 3)
    push(MGMT_EV.CMD_COMPLETE, index, payload)
  }
  const status_reply = (opcode, index) =>
    push(MGMT_EV.CMD_STATUS, index, Uint8Array.of(opcode & 0xff, (opcode >> 8) & 0xff, 0))
  const transport = {
    async send(bytes) {
      const frame = decode_frame(bytes)
      frames.push(frame)
      if (frame.opcode === MGMT_OP.READ_VERSION) return complete(frame.opcode, frame.index, Uint8Array.of(0x0b, 0, 0))
      if (frame.opcode === MGMT_OP.READ_COMMANDS) return complete(frame.opcode, frame.index, new Uint8Array(8))
      if (frame.opcode === MGMT_OP.READ_INDEX_LIST) {
        return complete(frame.opcode, frame.index, Uint8Array.of(1, 0, 0, 0))
      }
      if (frame.opcode === MGMT_OP.READ_INFO) return complete(frame.opcode, frame.index, info)
      if (frame.opcode === MGMT_OP.PAIR_DEVICE || frame.opcode === MGMT_OP.CANCEL_PAIR_DEVICE) {
        return status_reply(frame.opcode, frame.index)
      }
      return complete(frame.opcode, frame.index)
    },
    on_data(handler) {
      handlers.push(handler)
      return () => {}
    },
  }
  return { transport, frames, push_event: push }
}

const push_device_found = (mgmt) => {
  const block = eir(name_ad('WH-1000XM4'), class_ad(0x240404), uuid16_ad(0x110b))
  const payload = new Uint8Array(14 + block.length)
  payload.set(addr_info(HEADSET, 0), 0)
  const view = new DataView(payload.buffer)
  view.setInt8(7, -40)
  view.setUint16(12, block.length, true)
  payload.set(block, 14)
  return mgmt.push_event(MGMT_EV.DEVICE_FOUND, 0, payload)
}

const push_confirm = (mgmt, value) => {
  const payload = new Uint8Array(12)
  payload.set(addr_info(HEADSET, 0), 0)
  payload[7] = 1
  new DataView(payload.buffer).setUint32(8, value, true)
  return mgmt.push_event(MGMT_EV.USER_CONFIRM_REQUEST, 0, payload)
}

const push_new_link_key = (mgmt) => {
  const key = Uint8Array.from({ length: 16 }, (_, index) => index)
  return mgmt.push_event(
    MGMT_EV.NEW_LINK_KEY,
    0,
    Uint8Array.from([
      1,
      ...addr_info(HEADSET, 0),
      5,
      ...key,
      0,
    ]),
  )
}

const setup = async () => {
  const bus = create_bridge_bus()
  const mgmt = create_mgmt()
  let clock = 1000
  const now = () => clock
  const rfkill = create_rfkill({ read: () => [], now })
  const service = create_service({ bus, transport: mgmt.transport, store: null, now, rfkill })
  assert.equal(await service.start(), true)
  await service.tick()
  return {
    bus,
    mgmt,
    service,
    now,
    advance: async (ms = 1) => {
      clock += ms
      return service.tick()
    },
    clock: () => clock,
    bump: (ms = 2) => {
      clock += ms
      return clock
    },
  }
}

await test('tray provider seeds, scans and powers off through the object layer', async () => {
  const ctx = await setup()
  const provider = create_bt({ bus: ctx.bus, interval: 1, prompt_wait_ms: 0, now: ctx.now })
  await provider.refresh(ctx.clock())
  assert.equal(provider.menu().subtitle, 'dominux')
  assert.deepEqual(provider.menu().sections[0].items.map((entry) => entry.label), [
    'Bluetooth',
    'Scan',
    'Discoverable',
  ])
  assert.equal(provider.menu().footer, undefined)
  const registered = ctx.service.bridge.get(':1.20')
  assert.equal(registered.path, AGENT_PATH)
  assert.equal(registered.capability, 'KeyboardDisplay')

  await provider.act('scan:start')
  await settle()
  assert.ok(ctx.mgmt.frames.some((frame) => frame.opcode === MGMT_OP.START_DISCOVERY))
  assert.ok(ctx.service.host(0).discovery.active().includes(':1.20'))
  await provider.refresh(ctx.bump(2))
  assert.ok(flat(provider.menu()).some((entry) => entry.action === 'scan:stop'))

  push_device_found(ctx.mgmt)
  await ctx.service.tick()
  await provider.refresh(ctx.bump(2))
  const discovered = flat(provider.menu()).find((entry) => entry.action === `device:pair:${HEADSET}`)
  assert.ok(discovered !== undefined)
  assert.equal(discovered.label, 'WH-1000XM4')
  assert.equal(discovered.icon, '󰋋')

  ctx.mgmt.frames.length = 0
  await provider.act('power:off')
  await settle()
  const set_power = ctx.mgmt.frames.find((frame) => frame.opcode === MGMT_OP.SET_POWERED)
  assert.equal(set_power.payload[0], 0)
  await ctx.service.tick()
  await provider.refresh(ctx.bump(2))
  assert.equal(provider.element().text, '󰂲')
  assert.ok(provider.menu().subtitle.includes('off'))
  ctx.service.stop()
})

await test('tray agent confirmation completes Device1.Pair, Trust and Connect end to end', async () => {
  const ctx = await setup()
  push_device_found(ctx.mgmt)
  await ctx.service.tick()
  const provider = create_bt({ bus: ctx.bus, interval: 1, prompt_wait_ms: 0, now: ctx.now })
  await provider.refresh(ctx.clock())
  ctx.mgmt.frames.length = 0

  await provider.act(`device:pair:${HEADSET}`)
  await settle()
  assert.ok(ctx.mgmt.frames.some((frame) => frame.opcode === MGMT_OP.PAIR_DEVICE))
  push_confirm(ctx.mgmt, 123456)
  await settle()
  await settle()
  const dialog = dialog_item(provider.menu())
  assert.ok(dialog !== undefined)
  assert.equal(dialog.detail, 'Does 123456 match the device?')
  assert.equal(dialog.value, '123456')
  await provider.act('bt:pair-submit', { confirm: '123456' })
  await settle()
  assert.ok(ctx.mgmt.frames.some((frame) => frame.opcode === MGMT_OP.USER_CONFIRM_REPLY))

  push_new_link_key(ctx.mgmt)
  await settle()
  let row = null
  for (let attempt = 0; attempt < 40 && row === null; attempt++) {
    await settle()
    await ctx.service.tick()
    await provider.refresh(ctx.bump(2))
    row = by_action(provider.menu(), `device:${HEADSET}:disconnect`)
  }
  assert.ok(row !== null, 'device did not connect through pair intent')
  assert.equal(row.detail, 'connected')
  assert.equal(dialog_item(provider.menu()), undefined)
  const record = ctx.service.host(0).devices.get(HEADSET)
  assert.equal(record.paired, true)
  assert.equal(record.trusted, true)
  ctx.service.stop()
})
