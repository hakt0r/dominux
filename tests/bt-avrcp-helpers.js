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

export const v = (signature, value) => ({ signature, value })
export const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 0)
  })

export const fake_bus = () => {
  const sent = []
  const handlers = []
  let serial = 100
  const matches = (rule, message) => {
    if (rule.type !== undefined && rule.type !== message.type) return false
    if (rule.path !== undefined && rule.path !== message.path) return false
    if (rule.interface !== undefined && rule.interface !== message.interface) return false
    if (rule.member !== undefined && rule.member !== message.member) return false
    return true
  }
  const deliver = async (message) => {
    for (const entry of [...handlers]) {
      if (!matches(entry.rule, message)) continue
      await entry.handler(message)
    }
  }
  return {
    unique_name: ':1.10',
    sent,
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
      sent.push({ type: 'signal', ...fields })
      return sent.length
    },
    async call() {
      return []
    },
    async pump() {
      return 0
    },
    request_name() {
      return { code: 1 }
    },
    release_name() {
      return { code: 1 }
    },
    async invoke(fields) {
      serial += 1
      const my_serial = serial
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
  }
}
