import { assert, test } from 'test:runner'
import { create_fake_engine } from '../src/audio/engine.js'
import { connect_bluez_bus, create_service } from '../src/audio/service.js'
import { create_memory_transport } from '../src/audio/transport.js'
import { A2DP_SOURCE_UUID, endpoint_path, endpoint_properties } from '../src/audio/bt_policy.js'
import { create_server } from '../src/bt/dbus/server.js'
import { MEDIA_ENDPOINT_IFACE, MEDIA_IFACE, MEDIA_TRANSPORT_IFACE, PROPERTIES } from '../src/bt/dbus/names.js'
import { create_media_manager } from '../src/bt/media.js'
import { create_a2dp_acceptor, create_a2dp_host } from '../src/bt/profiles/a2dp/index.js'
import { create_memory_channel_pair } from '../src/bt/profiles/l2cap.js'

const COOKIE = Uint8Array.from({ length: 256 }, (_, index) => index)
const UID = 1000
const ADDRESS = '11:22:33:44:55:66'
const TRANSPORT = `/org/bluez/hci0/dev_11_22_33_44_55_66/fd0`
const ADAPTER = '/org/bluez/hci0'
const v = (signature, value) => ({ signature, value })

const fake_audio_bus = () => {
  const calls = []
  return {
    calls,
    async call(request) {
      calls.push(request)
      return []
    },
    async call_with_fds(request) {
      calls.push(request)
      if (request.member === 'TryAcquire') return { body: [0, 64], fds: [9] }
      if (request.member === 'Acquire') return { body: [0, 100], fds: [7] }
      return { body: [], fds: [] }
    },
  }
}

const create_bus = () => {
  const sent = []
  const handlers = []
  let serial = 100
  const deliver = async (message) => {
    for (const entry of [...handlers]) {
      if (entry.rule.type !== undefined && entry.rule.type !== message.type) continue
      await entry.handler(message)
    }
  }
  return {
    unique_name: ':1.10',
    sent,
    on(rule, handler) {
      handlers.push({ rule, handler })
      return () => {}
    },
    send(fields) {
      sent.push(fields)
      return sent.length
    },
    emit(fields) {
      sent.push({ type: 'signal', ...fields })
      return sent.length
    },
    async call() {
      return []
    },
    async invoke(fields) {
      serial += 1
      const message = {
        type: 'method_call',
        sender: ':1.50',
        path: fields.path,
        interface: fields.interface,
        member: fields.member,
        signature: fields.signature ?? '',
        body: fields.body ?? [],
        serial,
      }
      await deliver(message)
      return sent.find((entry) => entry.replySerial === serial) ?? null
    },
  }
}

const make_audio_service = async (options = {}) => {
  const engine = options.engine ?? create_fake_engine()
  const bus = options.bus === undefined ? fake_audio_bus() : options.bus
  const service = await create_service({
    config: { bt_a2dp: true, bt_prefer_default: options.prefer !== false },
    engine,
    transport: create_memory_transport({ peer_uid: UID }),
    cookie: COOKIE,
    uid: UID,
    hotplug: false,
    bt_bus: bus,
    ...(options.service ?? {}),
  })
  assert.ok(!(service instanceof Error), service?.message)
  return { service, engine, bus }
}

test('media manager serves MediaEndpoint1 and forwards endpoint calls to audio handlers', async () => {
  const { service } = await make_audio_service()
  await service.control({ op: 'set_default', name: null, source: false })
  const bus = create_bus()
  const server = create_server({ bus, now: () => 100 })
  const manager = create_media_manager({ index: 0, path: ADAPTER, server, sound: service, now: () => 100 })
  server.start()
  const path = endpoint_path('source')
  const registered = await bus.invoke({
    path: ADAPTER,
    interface: MEDIA_IFACE,
    member: 'RegisterEndpoint',
    signature: 'oa{sv}',
    body: [path, endpoint_properties('source')],
  })
  assert.equal(registered.type, 'method_return')
  assert.ok(server.definition(path, MEDIA_ENDPOINT_IFACE) !== null)
  const selected = await bus.invoke({
    path,
    interface: MEDIA_ENDPOINT_IFACE,
    member: 'SelectConfiguration',
    signature: 'ay',
    body: [Uint8Array.of(0x10, 0x20, 10, 30)],
  })
  assert.equal(selected.signature, 'ay')
  assert.deepEqual([...selected.body[0]], [0x10, 0x20, 10, 30])
  const properties = await bus.invoke({
    path,
    interface: MEDIA_ENDPOINT_IFACE,
    member: 'SelectProperties',
    signature: 'a{sv}',
    body: [new Map([['Capabilities', v('ay', Uint8Array.of(0x10, 0x20, 10, 30))]])],
  })
  assert.equal(properties.signature, 'a{sv}')
  assert.equal(properties.body[0].get('UUID').value, A2DP_SOURCE_UUID)
  assert.deepEqual([...properties.body[0].get('Capabilities').value], [0x10, 0x20, 10, 30])
  const configured = await bus.invoke({
    path,
    interface: MEDIA_ENDPOINT_IFACE,
    member: 'SetConfiguration',
    signature: 'oa{sv}',
    body: [TRANSPORT, new Map()],
  })
  assert.equal(configured.type, 'method_return')
  const node = [...service.state.sinks.values()].find((entry) => entry.name.startsWith('bluez_sink.'))
  assert.ok(node !== undefined)
  assert.equal(service.state.server.default_sink, node.name)
  assert.equal(service.bt_audio.transports().get(TRANSPORT).state, 'pending')
  const cleared = await bus.invoke({
    path,
    interface: MEDIA_ENDPOINT_IFACE,
    member: 'ClearConfiguration',
    signature: 'o',
    body: [TRANSPORT],
  })
  assert.equal(cleared.type, 'method_return')
  assert.equal([...service.state.sinks.values()].some((entry) => entry.name.startsWith('bluez_sink.')), false)
  assert.equal(
    (await bus.invoke({
      path,
      interface: MEDIA_ENDPOINT_IFACE,
      member: 'Release',
    })).type,
    'method_return',
  )
  assert.equal(
    (await bus.invoke({
      path: ADAPTER,
      interface: MEDIA_IFACE,
      member: 'UnregisterEndpoint',
      signature: 'o',
      body: [path],
    })).type,
    'method_return',
  )
  assert.equal(server.definition(path, MEDIA_ENDPOINT_IFACE), null)
  assert.equal(manager.endpoints().size, 0)
  server.stop()
  await service.stop()
})

test('BT A2DP host registers PCM rings through audio service sound_bridge and routes nodes', async () => {
  const { service } = await make_audio_service()
  await service.control({ op: 'set_default', name: null, source: false })
  const [client_channel, server_channel] = create_memory_channel_pair()
  const acceptor = create_a2dp_acceptor({ send: (packet) => server_channel.send(packet) })
  server_channel.on_data((frame) => acceptor.receive(frame))
  const [client_stream] = create_memory_channel_pair()
  const host = create_a2dp_host({
    sound: service,
    now: () => 1000,
    timeout_ms: 100,
    wait: async () => {},
    channel_factory: ({ purpose }) => (purpose === 'stream' ? client_stream : client_channel),
  })
  const connection = await host.connect({ address: ADDRESS, role: 'source', ringBytes: 4096 })
  assert.ok(!(connection instanceof Error), connection?.message)
  const record = connection.endpoint.record
  const node = service.bt_audio.nodes().get(record.nodeName)
  assert.ok(node !== undefined)
  assert.equal(node.ringFd, record.ringFd)
  assert.equal(node.ringBytes, 4096)
  assert.ok([...service.state.sinks.values()].some((entry) => entry.name === record.nodeName))
  assert.equal(service.state.server.default_sink, record.nodeName)
  assert.equal(await connection.set_volume(90), null)
  assert.equal(service.bt_audio.nodes().get(record.nodeName).volume, 90)
  assert.equal(service.bt_audio.nodes().get(record.nodeName).milli, 709)
  assert.equal(await host.disconnect(ADDRESS), null)
  assert.equal(service.bt_audio.nodes().has(record.nodeName), false)
  assert.equal([...service.state.sinks.values()].some((entry) => entry.name === record.nodeName), false)
  await service.stop()
})

test('audio transport TryAcquire/Release transfers fds into routed bluez nodes', async () => {
  const bus = fake_audio_bus()
  const { service } = await make_audio_service({ bus })
  await service.control({ op: 'set_default', name: null, source: false })
  const handlers = service.bt_audio.endpoint_handlers('source')
  const configured = await handlers.set_configuration(TRANSPORT, new Map())
  assert.ok(!(configured instanceof Error), configured?.message)
  assert.equal(service.state.server.default_sink, configured.node)
  const acquired = await service.bt_audio.acquire_transport(TRANSPORT, { try_acquire: true })
  assert.ok(!(acquired instanceof Error), acquired?.message)
  assert.equal(acquired.fd, 9)
  assert.equal(acquired.volume, 64)
  assert.ok(bus.calls.some((entry) => entry.member === 'TryAcquire'))
  assert.equal(service.bt_audio.nodes().get(configured.node).volume, 64)
  assert.equal(service.bt_audio.transports().get(TRANSPORT).state, 'active')
  assert.equal(await service.bt_audio.release_transport(TRANSPORT), null)
  assert.equal(service.bt_audio.transports().get(TRANSPORT).fd, null)
  assert.equal(service.bt_audio.transports().get(TRANSPORT).state, 'idle')
  await handlers.clear_configuration(TRANSPORT)
  assert.equal(service.bt_audio.nodes().size, 0)
  await service.stop()

  const sink_bus = fake_audio_bus()
  const sink_service = (await make_audio_service({ bus: sink_bus })).service
  await sink_service.control({ op: 'set_default', name: null, source: true })
  const sink_configured = await sink_service.bt_audio.endpoint_handlers('sink').set_configuration(TRANSPORT)
  assert.ok(!(sink_configured instanceof Error), sink_configured?.message)
  assert.equal(sink_service.state.server.default_source, sink_configured.node)
  assert.ok(sink_configured.node.startsWith('bluez_source.a2dp_sink.'))
  await sink_service.stop()
})

test('connect_bluez_bus injects connectors and options.bt_bus attaches endpoints', async () => {
  const bus = fake_audio_bus()
  assert.equal(await connect_bluez_bus({ bus }), bus)
  const calls = []
  const injected = await connect_bluez_bus({
    address: 'unix:path=/tmp/dominux-bt-audio-test',
    unix_fd: false,
    connect: async (options) => {
      calls.push(options)
      return bus
    },
  })
  assert.equal(injected, bus)
  assert.equal(calls[0].address, 'unix:path=/tmp/dominux-bt-audio-test')
  assert.equal(calls[0].unix_fd, true)
  const failed = await connect_bluez_bus({
    connect: async () => {
      throw new Error('bus down')
    },
  })
  assert.ok(failed instanceof Error)
  assert.match(failed.message, /bus down/)

  const service = await create_service({
    config: { bt_a2dp: true },
    engine: create_fake_engine(),
    transport: create_memory_transport({ peer_uid: UID }),
    cookie: COOKIE,
    uid: UID,
    hotplug: false,
    bt_bus: true,
    connect_bluez_bus: async () => bus,
  })
  assert.ok(!(service instanceof Error), service?.message)
  assert.equal(service.bt_audio.endpoints().size, 2)
  assert.equal(bus.calls.filter((entry) => entry.member === 'RegisterEndpoint').length, 2)
  await service.stop()
})

test('media transport interface Acquire/TryAcquire/Release exposes fds and state changes', async () => {
  const bus = create_bus()
  const server = create_server({ bus, now: () => 100 })
  const manager = create_media_manager({ index: 0, path: ADAPTER, server, sound: null, now: () => 100 })
  server.start()
  let acquires = 0
  const transport = manager.create_transport({
    address: ADDRESS,
    device_path: `${ADAPTER}/dev_11_22_33_44_55_66`,
    endpoint_path: endpoint_path('source'),
    acquire: async () => {
      acquires += 1
      return { fd: 17, volume: transport.volume }
    },
    release: async () => null,
    volume: 64,
  })
  assert.equal(transport.path, TRANSPORT)
  const acquired = await bus.invoke({
    path: transport.path,
    interface: MEDIA_TRANSPORT_IFACE,
    member: 'Acquire',
  })
  assert.equal(acquired.signature, 'hq')
  assert.deepEqual(acquired.fds, [17])
  assert.deepEqual(acquired.body, [0, 64])
  const tried = await bus.invoke({
    path: transport.path,
    interface: MEDIA_TRANSPORT_IFACE,
    member: 'TryAcquire',
  })
  assert.equal(tried.signature, 'h')
  assert.deepEqual(tried.fds, [17])
  assert.equal(acquires, 2)
  const state = await bus.invoke({
    path: transport.path,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [MEDIA_TRANSPORT_IFACE, 'State'],
  })
  assert.equal(state.body[0].value, 'active')
  assert.equal(
    (await bus.invoke({
      path: transport.path,
      interface: MEDIA_TRANSPORT_IFACE,
      member: 'Release',
    })).type,
    'method_return',
  )
  const idle = await bus.invoke({
    path: transport.path,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [MEDIA_TRANSPORT_IFACE, 'State'],
  })
  assert.equal(idle.body[0].value, 'idle')
  manager.stop()
  server.stop()
})
