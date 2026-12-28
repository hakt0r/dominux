import { assert, test } from 'test:runner'
import { remove } from 'rt:io'
import { run_bluetooth } from '../src/subsystems/bluetooth/index.js'
import { load_config } from '../src/bt/config.js'
import { open_mgmt_transport } from '../src/bt/backend.js'
import { create_store, default_settings } from '../src/bt/store.js'
import { decode_frame, encode_frame } from '../src/bt/mgmt/codec.js'
import { MGMT_EV, parse_bdaddr, SETTINGS } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import { ADAPTER_IFACE, BLUEZ_NAME, OBJECT_MANAGER, PROPERTIES } from '../src/bt/dbus/names.js'

const ADAPTER = 'BC:76:70:1A:2B:3C'
const v = (signature, value) => ({ signature, value })
const settle = () =>
  new Promise((resolve) => {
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
let counter = 0
const temp_dir = () => `/tmp/dominux-bt-service-${Date.now()}-${counter++}`
const ignore = () => {}
const cleanup = (path) => remove(path, { recursive: true }).catch(ignore)

const matches = (rule, message) => {
  if (rule.type !== undefined && rule.type !== message.type) return false
  if (rule.path !== undefined && rule.path !== message.path) return false
  if (rule.interface !== undefined && rule.interface !== message.interface) return false
  if (rule.member !== undefined && rule.member !== message.member) return false
  return true
}

const create_bus = () => {
  const sent = []
  const names = []
  const handlers = []
  let serial = 100
  let closed = false
  const deliver = async (message) => {
    for (const entry of [...handlers]) {
      if (!matches(entry.rule, message)) continue
      await entry.handler(message)
    }
  }
  return {
    unique_name: ':1.10',
    sent,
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
      return sent.length
    },
    emit(fields) {
      sent.push({ type: 'signal', sender: BLUEZ_NAME, ...fields })
      return sent.length
    },
    async call() {
      return []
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
    handler_count: () => handlers.length,
  }
}

const create_mgmt = (indexes = [0]) => {
  const frames = []
  const handlers = []
  const info = new Uint8Array(280)
  info.set(parse_bdaddr(ADAPTER), 0)
  const view = new DataView(info.buffer)
  info[6] = 0x0b
  view.setUint16(7, 0x000f, true)
  view.setUint32(9, 0x000fffff, true)
  view.setUint32(13, SETTINGS.POWERED | SETTINGS.CONNECTABLE | SETTINGS.BONDABLE, true)
  info.set(enc.encode('dominux'), 20)
  const push = (event, index, payload) => {
    const frame = encode_frame({ opcode: event, index, payload })
    for (const handler of [...handlers]) handler(frame)
  }
  const complete = (opcode, index, data = new Uint8Array(0)) => {
    const payload = new Uint8Array(3 + data.length)
    payload[0] = opcode & 0xff
    payload[1] = (opcode >> 8) & 0xff
    payload.set(data, 3)
    push(MGMT_EV.CMD_COMPLETE, index, payload)
  }
  const transport = {
    async send(bytes) {
      const frame = decode_frame(bytes)
      frames.push(frame)
      if (frame.opcode === MGMT_OP.READ_VERSION) return complete(frame.opcode, frame.index, Uint8Array.of(0x0b, 0, 0))
      if (frame.opcode === MGMT_OP.READ_COMMANDS) return complete(frame.opcode, frame.index, new Uint8Array(8))
      if (frame.opcode === MGMT_OP.READ_INDEX_LIST) {
        return complete(frame.opcode, frame.index, concat([u16le(indexes.length), ...indexes.map(u16le)]))
      }
      if (frame.opcode === MGMT_OP.READ_INFO) return complete(frame.opcode, frame.index, info)
      complete(frame.opcode, frame.index)
    },
    on_data(handler) {
      handlers.push(handler)
      return () => {
        const at = handlers.indexOf(handler)
        if (at >= 0) handlers.splice(at, 1)
      }
    },
  }
  return { transport, frames }
}

await test('config picks scope, state and bus addresses from env and overrides', () => {
  const system = load_config({
    env: {
      DOMINUX_SCOPE: 'system',
      DOMINUX_RUNTIME_DIR: '/run/dominus',
      DOMINUX_SERVICE_STATE_DIR: '/var/lib/dominus/bt',
    },
  })
  assert.equal(system.scope, 'system')
  assert.equal(system.bus_address, 'unix:path=/var/run/dbus/system_bus_socket')
  assert.equal(system.ready_path, '/run/dominus/bluetooth/ready')
  assert.equal(system.state_dir, '/var/lib/dominus/bt')
  const session = load_config({
    env: { DOMINUX_SCOPE: 'session', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/tmp/session-bus' },
    scope: 'system',
  })
  assert.equal(session.scope, 'system')
  const override = load_config({
    env: { DOMINUX_BT_BUS: 'unix:path=/tmp/bt-bus', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/tmp/session-bus' },
  })
  assert.equal(override.bus_address, 'unix:path=/tmp/bt-bus')
  const named = load_config({ env: { DOMINUX_BT_BUS_ADDRESS: 'session', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/s' } })
  assert.equal(named.bus_address, 'unix:path=/s')
})

await test('open_mgmt_transport wraps a native backend and degrades cleanly when missing or failing', async () => {
  assert.equal(await open_mgmt_transport({ open_backend: async () => null }), null)
  const mismatch = await open_mgmt_transport({ open_backend: async () => new Error('ABI mismatch') })
  assert.ok(mismatch instanceof Error)
  assert.match(mismatch.message, /ABI mismatch/)

  const sent = []
  const stopped = []
  let unloaded = 0
  let pump_once = true
  const backend = {
    async start() {
      return null
    },
    async stop() {
      stopped.push(true)
      return null
    },
    async unload() {
      unloaded += 1
      return undefined
    },
    async mgmt_open() {
      return null
    },
    async mgmt_send(frame) {
      sent.push(frame)
      return frame.length
    },
    async mgmt_recv() {
      if (!pump_once) return new Uint8Array(0)
      pump_once = false
      return Uint8Array.of(1, 2, 3)
    },
  }
  const opened = await open_mgmt_transport({ open_backend: async () => backend })
  assert.ok(opened !== null && !(opened instanceof Error))
  const chunks = []
  const off = opened.transport.on_data((chunk) => chunks.push(chunk))
  assert.equal(await opened.transport.send(Uint8Array.of(9, 8)), undefined)
  assert.deepEqual(sent, [Uint8Array.of(9, 8)])
  assert.equal(await opened.transport.pump(), 3)
  assert.deepEqual(chunks, [Uint8Array.of(1, 2, 3)])
  off()
  await opened.transport.pump()
  assert.equal(chunks.length, 1)
  await opened.transport.close()
  assert.equal(stopped.length, 1)
  assert.equal(unloaded, 1)

  const failed_open = await open_mgmt_transport({
    open_backend: async () => ({
      ...backend,
      async mgmt_open() {
        return new Error('denied')
      },
    }),
  })
  assert.ok(failed_open instanceof Error)
  assert.match(failed_open.message, /denied/)
})

await test('run_bluetooth owns org.bluez, reports ready with zero adapters and cleans up on abort', async () => {
  const dir = temp_dir()
  const store = create_store({ dir })
  await store.save_settings({ ...default_settings() })
  const bus = create_bus()
  const mgmt = create_mgmt([])
  const status = []
  let ready = 0
  const controller = new AbortController()
  const task = run_bluetooth({
    bus,
    mgmt_transport: mgmt.transport,
    state: dir,
    signal: controller.signal,
    tick_ms: 1,
    ready: () => {
      ready += 1
      controller.abort()
    },
    status: (text) => status.push(text),
  })
  await task
  assert.equal(ready, 1)
  assert.deepEqual(bus.names[0], { name: 'org.bluez', flags: 0 })
  assert.ok(bus.names.some((entry) => entry.name === 'org.bluez' && entry.released === true))
  assert.ok(status.includes('adapters: 0'))
  assert.equal(bus.handler_count(), 0)
  assert.deepEqual(mgmt.frames.slice(0, 3).map((frame) => frame.opcode), [
    MGMT_OP.READ_VERSION,
    MGMT_OP.READ_COMMANDS,
    MGMT_OP.READ_INDEX_LIST,
  ])
  await cleanup(dir)
})

await test('run_bluetooth publishes adapter objects before ready and degrades offline without native mgmt', async () => {
  const bus = create_bus()
  const mgmt = create_mgmt([0])
  let ready = 0
  const controller = new AbortController()
  let object_count = -1
  const task = run_bluetooth({
    bus,
    mgmt_transport: mgmt.transport,
    native: false,
    signal: controller.signal,
    tick_ms: 1,
    ready: async () => {
      ready += 1
      const reply = await bus.invoke({ path: '/', interface: OBJECT_MANAGER, member: 'GetManagedObjects' })
      object_count = reply.reply.body[0].size
      controller.abort()
    },
  })
  await task
  assert.equal(ready, 1)
  assert.equal(object_count, 1)

  const offline_bus = create_bus()
  const offline_controller = new AbortController()
  let offline_ready = 0
  let offline_objects = -1
  const offline = run_bluetooth({
    bus: offline_bus,
    open_backend: async () => null,
    signal: offline_controller.signal,
    tick_ms: 1,
    ready: async () => {
      offline_ready += 1
      const managed = await offline_bus.invoke({ path: '/', interface: OBJECT_MANAGER, member: 'GetManagedObjects' })
      offline_objects = managed.reply.body[0].size
      offline_controller.abort()
    },
  })
  await offline
  assert.equal(offline_ready, 1)
  assert.equal(offline_objects, 0)
  assert.ok(offline_bus.names.some((entry) => entry.name === 'org.bluez'))
  assert.ok(offline_bus.names.some((entry) => entry.released === true))
})

await test('run_bluetooth connects a bus through the injected connector and manages it on stop', async () => {
  const bus = create_bus()
  const mgmt = create_mgmt([])
  const connect_calls = []
  let ready = 0
  const controller = new AbortController()
  const task = run_bluetooth({
    env: { DOMINUX_SCOPE: 'session', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/tmp/bt-test-bus' },
    connect: async (options) => {
      connect_calls.push(options)
      return bus
    },
    mgmt_transport: mgmt.transport,
    signal: controller.signal,
    tick_ms: 1,
    ready: () => {
      ready += 1
      controller.abort()
    },
  })
  await task
  assert.equal(ready, 1)
  assert.deepEqual(connect_calls, [{ address: 'unix:path=/tmp/bt-test-bus', transport: null }])
  assert.equal(bus.closed, true)
  assert.ok(bus.names.some((entry) => entry.released === true))
})
