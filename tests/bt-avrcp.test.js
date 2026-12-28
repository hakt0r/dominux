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
await test('AVCTP/AVRCP codec fixtures cover unit info, pass-through, status, notifications and volume', () => {
  const framed = encode_avctp({
    transaction: 3,
    ctype: AVCTP_CTYPE.COMMAND,
    payload: Uint8Array.of(0xaa, 0xbb),
  })
  assert.deepEqual([...framed], [0x30, 0x11, 0x0e, 0xaa, 0xbb])
  const decoded = decode_avctp(framed)
  assert.equal(decoded.transaction, 3)
  assert.equal(decoded.packet_type, AVCTP_PACKET_TYPE.SINGLE)
  assert.equal(decoded.ctype, AVCTP_CTYPE.COMMAND)
  assert.equal(decoded.pid, AVCTP_PID_AVRCP)
  assert.deepEqual([...decoded.payload], [0xaa, 0xbb])
  assert.ok(decode_avctp(Uint8Array.of(0x00, 0x11)) instanceof Error)

  const payload = Uint8Array.from({ length: 20 }, (_, index) => index + 1)
  const fragments = encode_avctp_fragments({ transaction: 4, payload, max_bytes: 10 })
  assert.ok(fragments.length > 1)
  assert.equal(decode_avctp(fragments[0]).packet_type, AVCTP_PACKET_TYPE.START)
  assert.equal(decode_avctp(fragments.at(-1)).packet_type, AVCTP_PACKET_TYPE.END)
  const reassemble = create_avctp_reassembler()
  let complete = null
  for (const fragment of fragments) {
    const packet = reassemble(fragment)
    if (packet instanceof Error) assert.fail(packet.message)
    if (packet !== null) complete = packet
  }
  assert.deepEqual([...complete.payload], [...payload])
  assert.ok(
    reassemble(encode_avctp({
      transaction: 4,
      packet_type: AVCTP_PACKET_TYPE.CONTINUE,
      payload: Uint8Array.of(1),
    })) instanceof Error,
  )

  const unit_request = encode_unit_info_request({ transaction: 0 })
  assert.deepEqual([...unit_request], [0x00, 0x11, 0x0e, 0xff, 0x30, 0x07])
  const unit_response = encode_unit_info_response({
    transaction: 7,
    unit_type: 1,
    unit: 2,
    company_id: 0x000046,
  })
  const parsed_unit = parse_unit_info_response(unit_response)
  assert.ok(!(parsed_unit instanceof Error), parsed_unit?.message)
  assert.equal(parsed_unit.transaction, 7)
  assert.equal(parsed_unit.unit_type, 1)
  assert.equal(parsed_unit.unit, 2)
  assert.equal(parsed_unit.company_id, 0x46)
  assert.equal(decode_avrcp_frame(unit_response).avc.opcode, AVRCP_OPCODE.UNIT_INFO)
  const subunit = encode_subunit_info_response({ transaction: 1, subunits: [{ subunit_type: 0x09, max_page: 0 }] })
  assert.equal(decode_avrcp_frame(subunit).avc.opcode, AVRCP_OPCODE.SUBUNIT_INFO)

  const press = encode_pass_through({
    transaction: 2,
    operation_id: AVRCP_PASS_THROUGH.PLAY,
    state: AVRCP_PASS_THROUGH_STATE.PRESSED,
  })
  assert.deepEqual([...press], [0x20, 0x11, 0x0e, 0x48, 0x7c, 0x44, 0x00])
  const release = encode_pass_through({
    transaction: 2,
    operation_id: AVRCP_PASS_THROUGH.PLAY,
    state: AVRCP_PASS_THROUGH_STATE.RELEASED,
  })
  assert.equal(parse_pass_through(press).pressed, true)
  assert.equal(parse_pass_through(release).pressed, false)
  assert.equal(parse_pass_through(press).operation_id, 0x44)
  const swapped = encode_avctp({
    transaction: 1,
    payload: Uint8Array.of(0x48, 0x7c, 0x01, 0x46),
  })
  const swapped_parsed = parse_pass_through(swapped)
  assert.equal(swapped_parsed.operation_id, 0x46)
  assert.equal(swapped_parsed.state, 1)

  const status_frame = encode_play_status_response({
    transaction: 9,
    song_length: 1000,
    position: 250,
    status: AVRCP_PLAY_STATUS.PLAYING,
  })
  const status = parse_play_status_response(status_frame)
  assert.ok(!(status instanceof Error), status?.message)
  assert.deepEqual({
    transaction: status.transaction,
    song_length: status.song_length,
    position: status.position,
    status: status.status,
    status_name: status.status_name,
  }, { transaction: 9, song_length: 1000, position: 250, status: 1, status_name: 'playing' })
  const request = encode_get_play_status({ transaction: 5 })
  assert.equal(decode_avrcp_frame(request).avc.opcode, AVRCP_OPCODE.GET_PLAY_STATUS)

  const register = encode_register_notification({
    transaction: 11,
    event_id: AVRCP_EVENT.PLAYBACK_STATUS_CHANGED,
    playback_interval: 1000,
  })
  assert.deepEqual([...decode_avrcp_frame(register).avc.operands], [0x02, 0, 0, 3, 0xe8])
  const notification = encode_notification_response({
    transaction: 11,
    event_id: AVRCP_EVENT.PLAYBACK_STATUS_CHANGED,
    value: AVRCP_PLAY_STATUS.PAUSED,
  })
  const parsed_notification = parse_notification(notification)
  assert.equal(parsed_notification.event_id, AVRCP_EVENT.PLAYBACK_STATUS_CHANGED)
  assert.equal(parsed_notification.playback_status, AVRCP_PLAY_STATUS.PAUSED)
  const volume_notification = parse_notification(encode_notification_response({
    transaction: 12,
    event_id: AVRCP_EVENT.VOLUME_CHANGED,
    value: 80,
  }))
  assert.equal(volume_notification.volume, 80)
  assert.equal(parse_absolute_volume(encode_absolute_volume_response({ volume: 127 })).volume, 127)
  assert.equal(parse_absolute_volume(encode_absolute_volume_response({ volume: 200 })).volume, 127)
  assert.deepEqual([...decode_avrcp_frame(encode_set_absolute_volume({ volume: 64 })).avc.operands], [64])
  assert.equal(
    decode_avctp(encode_avctp({
      transaction: 1,
      ctype: AVCTP_CTYPE.RESPONSE,
      payload: Uint8Array.of(0x48, 0x7c, 0x44, 0x00),
    })).ctype,
    AVCTP_CTYPE.RESPONSE,
  )
})
await test('AVRCP controller and target exchange unit info, pass-through, notifications and volume', async () => {
  const [controller_channel, target_channel] = create_memory_channel_pair()
  const pressed = []
  const on_status = []
  const on_volume = []
  const on_event = []
  const target = create_avrcp_target({
    state: { unit_type: 1, unit: 0, company_id: 0x00004c, playback_status: AVRCP_PLAY_STATUS.PLAYING, volume: 64 },
    on_press: (operation_id, info) => pressed.push({ operation_id, state: info.state }),
    on_volume: (volume) => on_volume.push(volume),
    send: (frame) => target_channel.send(frame),
  })
  target_channel.on_data((frame) => target.receive(frame))
  const controller = create_avrcp_controller({
    channel: controller_channel,
    on_status: (status) => on_status.push(status),
    on_volume: (volume) => on_volume.push(volume),
    on_event: (event_id) => on_event.push(event_id),
  })
  const unit = await controller.unit_info()
  assert.ok(!(unit instanceof Error), unit?.message)
  assert.equal(unit.company_id, 0x4c)
  assert.equal(controller.state().unit_info.unit_type, 1)

  assert.equal(await controller.play(), null)
  assert.equal(await controller.pause(), null)
  assert.equal(await controller.stop(), null)
  assert.equal(await controller.next(), null)
  assert.equal(await controller.previous(), null)
  assert.equal(await controller.volume_up(), null)
  assert.equal(await controller.volume_down(), null)
  assert.deepEqual(pressed.map((entry) => entry.operation_id), [
    AVRCP_PASS_THROUGH.PLAY,
    AVRCP_PASS_THROUGH.PAUSE,
    AVRCP_PASS_THROUGH.STOP,
    AVRCP_PASS_THROUGH.NEXT,
    AVRCP_PASS_THROUGH.PREVIOUS,
    AVRCP_PASS_THROUGH.VOLUME_UP,
    AVRCP_PASS_THROUGH.VOLUME_DOWN,
  ])
  assert.ok(pressed.every((entry) => entry.state === AVRCP_PASS_THROUGH_STATE.PRESSED))

  const status = await controller.get_play_status()
  assert.ok(!(status instanceof Error), status?.message)
  assert.equal(status.status, AVRCP_PLAY_STATUS.PLAYING)
  assert.equal(controller.state().playback_status, AVRCP_PLAY_STATUS.PLAYING)

  const initial = await controller.register_notification(AVRCP_EVENT.PLAYBACK_STATUS_CHANGED)
  assert.ok(!(initial instanceof Error), initial?.message)
  assert.equal(initial.playback_status, AVRCP_PLAY_STATUS.PLAYING)
  target.set_playback_status(AVRCP_PLAY_STATUS.PAUSED)
  await settle()
  assert.equal(controller.state().playback_status, AVRCP_PLAY_STATUS.PAUSED)
  assert.ok(on_status.includes(AVRCP_PLAY_STATUS.PAUSED))
  assert.ok(on_event.includes(AVRCP_EVENT.PLAYBACK_STATUS_CHANGED))

  const volume_initial = await controller.register_notification(AVRCP_EVENT.VOLUME_CHANGED)
  assert.equal(volume_initial.volume, 64)
  const volume_set = await controller.set_absolute_volume(100)
  assert.ok(!(volume_set instanceof Error), volume_set?.message)
  assert.equal(volume_set.volume, 100)
  assert.equal(controller.state().volume, 100)
  assert.equal(target.state().volume, 100)
  target.set_volume(33)
  await settle()
  assert.equal(controller.state().volume, 33)
  assert.ok(on_volume.includes(33))
  const absolute = await controller.set_absolute_volume(300)
  assert.equal(absolute.volume, 127)
  assert.equal(target.state().volume, 127)

  await controller.close()
  await target_channel.close()
})
await test('AVRCP controller expires pending requests on timeout', async () => {
  const [client_channel, server_channel] = create_memory_channel_pair()
  let clock = 100
  const sent = []
  server_channel.on_data((frame) => sent.push(frame))
  const controller = create_avrcp_controller({ channel: client_channel, now: () => clock, timeout_ms: 50 })
  const pending = controller.unit_info()
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(sent.length, 1)
  const none = await controller.tick(120)
  assert.equal(none, 0)
  clock = 160
  assert.equal(await controller.tick(clock), 1)
  const result = await pending
  assert.ok(result instanceof Error)
  assert.equal(result.name, 'Timeout')
  await controller.close()
  await server_channel.close()
})
