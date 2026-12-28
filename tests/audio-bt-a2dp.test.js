// audio bt a2dp — endpoint registration, transport fd, nodes and route policy.

import { assert, test } from 'test:runner'
import { create_fake_engine } from '../src/audio/engine.js'
import { create_service } from '../src/audio/service.js'
import { create_memory_transport } from '../src/audio/transport.js'
import { create_bt_a2dp } from '../src/audio/bt_a2dp.js'
import {
  A2DP_SINK_UUID,
  A2DP_SOURCE_UUID,
  address_from_transport_path,
  DEFAULT_SBC_CAPABILITIES,
  endpoint_path,
  endpoint_properties,
  select_sbc_capabilities,
  should_select_default,
  sound_record_request,
} from '../src/audio/bt_policy.js'

const COOKIE = Uint8Array.from({ length: 256 }, (_, index) => index)
const UID = 1000
const ADDRESS = '11:22:33:44:55:66'
const TRANSPORT = `/org/bluez/hci0/dev_11_22_33_44_55_66/fd0`

const fake_bus = () => {
  const calls = []
  return {
    calls,
    call: async (request) => {
      calls.push(request)
      if (request.member === 'Acquire' || request.member === 'TryAcquire') return [7, 100]
      if (request.member === 'RegisterEndpoint') return []
      if (request.member === 'UnregisterEndpoint') return []
      return []
    },
    call_with_fds: async (request) => {
      calls.push(request)
      if (request.member === 'Acquire') return { body: [0, 100], fds: [7] }
      return { body: [], fds: [] }
    },
  }
}

const make_service = async (options = {}) => {
  const engine = options.engine ?? create_fake_engine()
  const bus = options.bus === undefined ? fake_bus() : options.bus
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

test('a2dp policy helpers select SBC caps and default routing', () => {
  assert.equal(endpoint_path('source'), '/org/dominux/audio/a2dp/source')
  assert.equal(endpoint_path('sink'), '/org/dominux/audio/a2dp/sink')
  assert.equal(address_from_transport_path(TRANSPORT), ADDRESS)
  assert.equal(address_from_transport_path('/org/bluez/hci0'), '')
  const props = endpoint_properties('source')
  assert.equal(props.get('UUID').value, A2DP_SOURCE_UUID)
  assert.equal(endpoint_properties('sink').get('UUID').value, A2DP_SINK_UUID)
  assert.deepEqual([...props.get('Capabilities').value], [...DEFAULT_SBC_CAPABILITIES])
  assert.deepEqual([...select_sbc_capabilities([0x10, 0x20, 10, 30])], [0x10, 0x20, 10, 30])
  assert.deepEqual([...select_sbc_capabilities([0xff, 0xff, 1, 250])], [...DEFAULT_SBC_CAPABILITIES])
  assert.deepEqual([...select_sbc_capabilities(null)], [...DEFAULT_SBC_CAPABILITIES])
  assert.equal(should_select_default({ policy: 'prefer', current: '', candidate: 'bluez_sink.a' }), true)
  assert.equal(should_select_default({ policy: 'prefer', current: 'alsa_output.x', candidate: 'bluez_sink.a' }), false)
  assert.equal(should_select_default({ policy: 'always', current: 'alsa_output.x', candidate: 'bluez_sink.a' }), true)
  assert.equal(should_select_default({ policy: 'none', current: '', candidate: 'bluez_sink.a' }), false)
  const request = sound_record_request({
    direction: 'capture',
    rate: 44100,
    channels: 2,
    nodeName: 'bluez_source.test',
    properties: { 'bluetooth.device': ADDRESS },
  })
  assert.equal(request.kind, 'source')
  assert.equal(request.request.name, 'bluez_source.test')
  assert.equal(request.request.driver, 'bluez-a2dp')
})

test('service registers A2DP endpoints, acquires transport fd and exposes BT nodes with routing', async () => {
  const { service, bus } = await make_service()
  const bt = service.bt_audio
  assert.equal(bt.endpoints().size, 2)
  const registers = bus.calls.filter((entry) => entry.member === 'RegisterEndpoint')
  assert.equal(registers.length, 2)
  assert.deepEqual(registers.map((entry) => entry.body[0]), [
    '/org/dominux/audio/a2dp/source',
    '/org/dominux/audio/a2dp/sink',
  ])
  assert.equal(registers[0].destination, 'org.bluez')
  assert.equal(registers[0].interface, 'org.bluez.Media1')
  assert.equal(registers[1].body[1].get('UUID').value, A2DP_SINK_UUID)

  const acquired = await bt.acquire_transport(TRANSPORT)
  assert.ok(!(acquired instanceof Error), acquired?.message)
  assert.equal(acquired.fd, 7)
  assert.equal(acquired.volume, 100)
  const acquire_call = bus.calls.find((entry) => entry.member === 'Acquire')
  assert.equal(acquire_call.interface, 'org.bluez.MediaTransport1')
  assert.equal(acquire_call.path, TRANSPORT)

  await service.control({ op: 'set_default', name: null, source: false })
  assert.equal(service.state.server.default_sink, null)

  const record = {
    direction: 'playback',
    mediaClass: 'Audio/Sink',
    format: 'S16LE',
    rate: 44100,
    channels: 2,
    ringFd: 21,
    ringBytes: 4096,
    nodeName: `bluez_sink.a2dp_source.11_22_33_44_55_66`,
    properties: { 'bluetooth.codec': 'SBC', 'bluetooth.device': ADDRESS },
  }
  const registered = await bt.register_endpoint(record)
  assert.ok(!(registered instanceof Error), registered?.message)
  assert.equal(registered.ringFd, 21)
  assert.equal(service.state.sinks.get(0).name, 'alsa_output.dummy.analog-stereo')
  const bt_sink = [...service.state.sinks.values()].find((entry) => entry.name === record.nodeName)
  assert.ok(bt_sink !== undefined)
  assert.equal(service.state.server.default_sink, record.nodeName)
  assert.equal(bt.nodes().get(record.nodeName).engine_id, registered.id)

  const configured = await bt.set_configuration('sink', TRANSPORT)
  assert.ok(!(configured instanceof Error), configured?.message)
  assert.equal(configured.address, ADDRESS)
  assert.ok([...service.state.sources.values()].some((entry) => entry.name === configured.node))
  assert.equal(bt.transports().get(TRANSPORT).state, 'pending')
  const acquired_again = await bt.acquire_transport(TRANSPORT)
  assert.equal(acquired_again.fd, 7)
  assert.equal(bt.transports().get(TRANSPORT).state, 'active')
  assert.equal(await bt.release_transport(TRANSPORT), null)
  assert.equal(bt.transports().get(TRANSPORT).fd, null)
  assert.equal((await bt.clear_configuration(TRANSPORT)) !== null, true)

  assert.equal(await bt.unregister_endpoint(record), null)
  assert.equal([...service.state.sinks.values()].some((entry) => entry.name === record.nodeName), false)
  assert.equal((await bt.snapshot()).endpoints.length, 2)
  assert.equal(await bt.stop(), null)
  assert.equal(bt.endpoints().size, 0)
  await service.stop()
})

test('A2DP registration degrades as an error without a bus and honours prefer policy only', async () => {
  const no_bus = await make_service({ bus: null })
  assert.equal(no_bus.service.bt_audio.endpoints().size, 0)
  assert.equal(no_bus.service.bt_audio.start() instanceof Promise, true)
  assert.equal(await no_bus.service.bt_audio.start(), null)
  assert.ok((await no_bus.service.bt_audio.acquire_transport(TRANSPORT)) instanceof Error)
  await no_bus.service.stop()

  const { service } = await make_service()
  const before = service.state.server.default_sink
  assert.equal(before, 'alsa_output.dummy.analog-stereo')
  const record = {
    direction: 'playback',
    rate: 44100,
    channels: 2,
    nodeName: 'bluez_sink.a2dp_source.11_22_33_44_55_66',
    properties: { 'bluetooth.device': ADDRESS },
  }
  await service.bt_audio.register_endpoint(record)
  assert.equal(service.state.server.default_sink, before)
  const again = await service.bt_audio.register_endpoint(record)
  assert.ok(!(again instanceof Error))
  assert.equal(service.bt_audio.nodes().size, 1)
  await service.stop()

  const standalone = create_bt_a2dp({ bus: fake_bus(), policy: 'always', service: null })
  assert.equal(standalone.policy(), 'always')
  assert.equal(await standalone.register_endpoints(), null)
  assert.equal(standalone.endpoints().size, 2)
  const selected = standalone.select_configuration('source', [0x10, 0x20, 2, 20])
  assert.equal(selected.signature, 'ay')
  assert.equal(selected.body[0].length, 4)
})
