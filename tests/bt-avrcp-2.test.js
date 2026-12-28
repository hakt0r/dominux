import { assert, test } from 'test:runner'
import {
  AVCTP_CTYPE,
  AVCTP_PACKET_TYPE,
  AVCTP_PID_AVRCP,
  AVRCP_EVENT,
  AVRCP_OPCODE,
  AVRCP_PASS_THROUGH,
  AVRCP_PASS_THROUGH_STATE,
  AVRCP_PLAY_STATUS,
  create_avctp_reassembler,
  create_avrcp_controller,
  create_avrcp_target,
  decode_avctp,
  decode_avrcp_frame,
} from '../src/bt/profiles/avrcp/index.js'
import {
  encode_absolute_volume_response,
  encode_avctp,
  encode_avctp_fragments,
  encode_get_play_status,
  encode_notification_response,
  encode_pass_through,
  encode_play_status_response,
  encode_register_notification,
  encode_set_absolute_volume,
  encode_subunit_info_response,
  encode_unit_info_request,
  encode_unit_info_response,
  parse_absolute_volume,
  parse_notification,
  parse_pass_through,
  parse_play_status_response,
  parse_unit_info_response,
} from '../src/bt/profiles/avrcp/codec.js'
import { create_memory_channel_pair } from '../src/bt/profiles/l2cap.js'
import { create_server } from '../src/bt/dbus/server.js'
import { create_media_manager } from '../src/bt/media.js'
import {
  create_sound_endpoint,
  milli_to_volume,
  set_sound_endpoint_volume,
  volume_to_milli,
} from '../src/bt/profiles/a2dp/index.js'
import {
  ERROR,
  MEDIA_CONTROL_IFACE,
  MEDIA_IFACE,
  MEDIA_PLAYER_IFACE,
  MEDIA_TRANSPORT_IFACE,
  OBJECT_MANAGER,
  PROPERTIES,
} from '../src/bt/dbus/names.js'
import { fake_bus, settle, v } from './bt-avrcp-helpers.js'
await test('Media1/MediaTransport1/MediaControl1/MediaPlayer1 D-Bus objects expose properties, signals and Acquire fds', async () => {
  const bus = fake_bus()
  const server = create_server({ bus, now: () => 100 })
  const sound = {
    registered: [],
    async register_endpoint(record) {
      this.registered.push(record)
      return { endpoint: record.nodeName }
    },
    async unregister_endpoint() {},
    async set_volume() {},
  }
  const manager = create_media_manager({ index: 0, path: '/org/bluez/hci0', server, sound, now: () => 100 })
  server.start()
  const adapter_path = '/org/bluez/hci0'
  const endpoint_path = '/client/endpoint0'
  const endpoint_properties = new Map([
    ['UUID', v('s', '0000110a-0000-1000-8000-00805f9b34fb')],
    ['Codec', v('y', 0)],
    ['Capabilities', v('ay', Uint8Array.of(0x3f, 0xff, 0x02, 0x35))],
  ])
  const registered = await bus.invoke({
    path: adapter_path,
    interface: MEDIA_IFACE,
    member: 'RegisterEndpoint',
    signature: 'oa{sv}',
    body: [endpoint_path, endpoint_properties],
  })
  assert.equal(registered.reply.type, 'method_return')
  assert.ok(manager.endpoints().has(endpoint_path))
  assert.equal(manager.endpoints().get(endpoint_path).codec, 0)
  const duplicate = await bus.invoke({
    path: adapter_path,
    interface: MEDIA_IFACE,
    member: 'RegisterEndpoint',
    signature: 'oa{sv}',
    body: [endpoint_path, endpoint_properties],
  })
  assert.equal(duplicate.reply.errorName, ERROR.AlreadyExists)
  const invalid = await bus.invoke({
    path: adapter_path,
    interface: MEDIA_IFACE,
    member: 'RegisterEndpoint',
    signature: 'oa{sv}',
    body: ['/client/bad', new Map([['UUID', v('s', 'x')]])],
  })
  assert.equal(invalid.reply.errorName, ERROR.InvalidArguments)
  const application = await bus.invoke({
    path: adapter_path,
    interface: MEDIA_IFACE,
    member: 'RegisterApplication',
    signature: 'oa{sv}',
    body: ['/client/app', new Map()],
  })
  assert.equal(application.reply.type, 'method_return')
  assert.ok(manager.applications().has('/client/app'))
  assert.equal(
    (await bus.invoke({
      path: adapter_path,
      interface: MEDIA_IFACE,
      member: 'UnregisterApplication',
      signature: 'o',
      body: ['/client/app'],
    })).reply.type,
    'method_return',
  )
  assert.equal(
    (await bus.invoke({
      path: adapter_path,
      interface: MEDIA_IFACE,
      member: 'UnregisterEndpoint',
      signature: 'o',
      body: ['/client/missing'],
    })).reply.errorName,
    ERROR.DoesNotExist,
  )
  assert.equal(
    (await bus.invoke({
      path: adapter_path,
      interface: MEDIA_IFACE,
      member: 'UnregisterEndpoint',
      signature: 'o',
      body: [endpoint_path],
    })).reply.type,
    'method_return',
  )

  const address = '11:22:33:44:55:66'
  const device_path = `/org/bluez/hci0/dev_${address.replace(/:/g, '_')}`
  const volumes = []
  const acquired = []
  const transport = manager.create_transport({
    address,
    device_path,
    endpoint_path,
    endpoint: endpoint_path,
    uuid: '0000110a-0000-1000-8000-00805f9b34fb',
    codec: 0,
    configuration: new Map([['SamplingFrequency', v('u', 44100)]]),
    state: 'idle',
    volume: 64,
    delay: 25,
    acquire: async () => {
      acquired.push(true)
      return { fd: 17, volume: transport.volume }
    },
    release: async () => {
      acquired.push(false)
      return null
    },
    on_volume: (value) => volumes.push(value),
  })
  assert.equal(transport.path, `${device_path}/fd0`)
  server.flush()
  const state = await bus.invoke({
    path: transport.path,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [MEDIA_TRANSPORT_IFACE, 'State'],
  })
  assert.deepEqual(state.reply.body[0], v('s', 'idle'))
  const codec_get = await bus.invoke({
    path: transport.path,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [MEDIA_TRANSPORT_IFACE, 'Codec'],
  })
  assert.deepEqual(codec_get.reply.body[0], v('y', 0))
  const volume_get = await bus.invoke({
    path: transport.path,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [MEDIA_TRANSPORT_IFACE, 'Volume'],
  })
  assert.deepEqual(volume_get.reply.body[0], v('q', 64))
  const set_volume = await bus.invoke({
    path: transport.path,
    interface: PROPERTIES,
    member: 'Set',
    signature: 'ssv',
    body: [MEDIA_TRANSPORT_IFACE, 'Volume', v('q', 96)],
  })
  assert.equal(set_volume.reply.type, 'method_return')
  assert.equal(transport.volume, 96)
  assert.deepEqual(volumes, [96])
  const bad_volume = await bus.invoke({
    path: transport.path,
    interface: PROPERTIES,
    member: 'Set',
    signature: 'ssv',
    body: [MEDIA_TRANSPORT_IFACE, 'Volume', v('q', 200)],
  })
  assert.equal(bad_volume.reply.errorName, ERROR.InvalidArguments)
  server.flush()
  const volume_changed = bus.sent.filter((entry) =>
    entry.member === 'PropertiesChanged' &&
    entry.path === transport.path && entry.body?.[0] === MEDIA_TRANSPORT_IFACE
  )
  assert.ok(volume_changed.length >= 1)
  assert.deepEqual(volume_changed.at(-1).body[1].get('Volume'), v('q', 96))

  const acquire = await bus.invoke({
    path: transport.path,
    interface: MEDIA_TRANSPORT_IFACE,
    member: 'Acquire',
    signature: '',
    body: [],
  })
  assert.equal(acquire.reply.type, 'method_return')
  assert.equal(acquire.reply.signature, 'hq')
  assert.deepEqual(acquire.reply.body, [0, 96])
  assert.deepEqual(acquire.reply.fds, [17])
  assert.equal(acquire.reply.unixFds, 1)
  assert.equal(transport.state, 'active')
  const try_acquire = await bus.invoke({
    path: transport.path,
    interface: MEDIA_TRANSPORT_IFACE,
    member: 'TryAcquire',
    signature: '',
    body: [],
  })
  assert.equal(try_acquire.reply.signature, 'h')
  assert.deepEqual(try_acquire.reply.body, [0])
  assert.deepEqual(try_acquire.reply.fds, [17])
  assert.equal(
    (await bus.invoke({
      path: transport.path,
      interface: MEDIA_TRANSPORT_IFACE,
      member: 'Release',
      signature: '',
      body: [],
    })).reply.type,
    'method_return',
  )
  assert.equal(transport.state, 'idle')

  const all = await bus.invoke({
    path: transport.path,
    interface: PROPERTIES,
    member: 'GetAll',
    signature: 's',
    body: [MEDIA_TRANSPORT_IFACE],
  })
  assert.ok(all.reply.body[0] instanceof Map)
  assert.deepEqual(all.reply.body[0].get('Delay'), v('q', 25))
  assert.deepEqual(all.reply.body[0].get('Device'), v('o', device_path))
  assert.deepEqual(all.reply.body[0].get('Endpoint'), v('o', endpoint_path))

  const calls = []
  manager.attach_avrcp(address, {
    play: async () => {
      calls.push('play')
      return null
    },
    pause: async () => {
      calls.push('pause')
      return null
    },
    stop: async () => {
      calls.push('stop')
      return null
    },
    next: async () => {
      calls.push('next')
      return null
    },
    previous: async () => {
      calls.push('previous')
      return null
    },
    volume_up: async () => {
      calls.push('volume_up')
      return null
    },
    volume_down: async () => {
      calls.push('volume_down')
      return null
    },
  })
  server.add_interface(
    device_path,
    MEDIA_CONTROL_IFACE,
    manager.control_interface(address, () => ({ connected: true })),
  )
  for (const member of ['Play', 'Pause', 'Stop', 'Next', 'Previous', 'VolumeUp', 'VolumeDown']) {
    const reply = await bus.invoke({
      path: device_path,
      interface: MEDIA_CONTROL_IFACE,
      member,
      signature: '',
      body: [],
    })
    assert.equal(reply.reply.type, 'method_return', member)
  }
  assert.deepEqual(calls, ['play', 'pause', 'stop', 'next', 'previous', 'volume_up', 'volume_down'])
  const connected = await bus.invoke({
    path: device_path,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [MEDIA_CONTROL_IFACE, 'Connected'],
  })
  assert.deepEqual(connected.reply.body[0], v('b', true))

  const player = manager.create_player(address, device_path, {
    status: 'playing',
    position: 1234,
    track: new Map([['Title', v('s', 'Track')]]),
  })
  const player_status = await bus.invoke({
    path: device_path,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [MEDIA_PLAYER_IFACE, 'Status'],
  })
  assert.deepEqual(player_status.reply.body[0], v('s', 'playing'))
  const track = await bus.invoke({
    path: device_path,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [MEDIA_PLAYER_IFACE, 'Track'],
  })
  assert.deepEqual(track.reply.body[0].value.get('Title'), v('s', 'Track'))
  server.flush()
  assert.deepEqual(player.update({ status: 'paused', position: 1500 }), ['Status', 'Position'])
  server.flush()
  const player_changed = bus.sent.filter((entry) =>
    entry.member === 'PropertiesChanged' &&
    entry.path === device_path && entry.body?.[0] === MEDIA_PLAYER_IFACE
  )
  assert.ok(player_changed.length >= 1)
  assert.deepEqual(player_changed.at(-1).body[1].get('Status'), v('s', 'paused'))

  const managed = await bus.invoke({ path: '/', interface: OBJECT_MANAGER, member: 'GetManagedObjects' })
  const objects = managed.reply.body[0]
  assert.ok(objects.get(transport.path).has(MEDIA_TRANSPORT_IFACE))
  assert.ok(objects.get(device_path).has(MEDIA_PLAYER_IFACE))
  assert.ok(objects.get(device_path).has(MEDIA_CONTROL_IFACE))
  assert.equal(volume_to_milli(127), 1000)
  assert.equal(milli_to_volume(1000), 127)
  server.stop()
})
await test('audio endpoint contract scales volume 0-127 to milli', async () => {
  const seen = []
  const sound = {
    async register_endpoint(record) {
      seen.push(record)
      return { endpoint: record.nodeName }
    },
    async unregister_endpoint() {},
    async set_volume(record, milli, volume) {
      seen.push({ milli, volume })
    },
  }
  const endpoint = await create_sound_endpoint({
    sound,
    role: 'source',
    rate: 44100,
    channels: 2,
    ringFd: 9,
    ringBytes: 1024,
    device: '11:22:33:44:55:66',
  })
  assert.ok(!(endpoint instanceof Error), endpoint?.message)
  assert.equal(endpoint.record.direction, 'playback')
  assert.equal(endpoint.record.mediaClass, 'Audio/Sink')
  assert.equal(endpoint.record.format, 'S16LE')
  assert.equal(endpoint.record.ringFd, 9)
  assert.equal(endpoint.record.ringBytes, 1024)
  assert.equal(await set_sound_endpoint_volume(endpoint, 64), null)
  assert.deepEqual(seen[1], { milli: 504, volume: 64 })
  assert.equal(volume_to_milli(0), 0)
  assert.equal(volume_to_milli(64), 504)
  assert.equal(milli_to_volume(504), 64)
  assert.ok(seen[0].nodeName.includes('bluez_sink'))
})
