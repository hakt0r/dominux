import { AVC_SUBUNIT_TYPE, AVCTP_CTYPE, AVRCP_EVENT, AVRCP_OPCODE, AVRCP_PLAY_STATUS_NAME } from './constants.js'
import {
  create_avctp_reassembler,
  decode_avrcp_frame,
  encode_absolute_volume_response,
  encode_notification_response,
  encode_pass_through,
  encode_play_status_response,
  encode_subunit_info_response,
  encode_unit_info_response,
  parse_pass_through,
} from './codec.js'
import { clamp_volume, frame_of } from './common.js'
import { attempt, noop } from '../../../async.js'
export const create_avrcp_target = (
  { send = null, state = {}, on_press = null, on_volume = null, now = Date.now } = {},
) => {
  const current = {
    unit_type: state.unit_type ?? 0,
    unit: state.unit ?? 0,
    company_id: state.company_id ?? 0,
    subunits: state.subunits ?? [{ subunit_type: 0x09, max_page: 0 }],
    playback_status: state.playback_status ?? 0,
    song_length: state.song_length ?? 0,
    position: state.position ?? 0,
    volume: state.volume ?? 64,
  }
  const reassembler = create_avctp_reassembler()
  let last_seen = now()
  const emit = (packets) => {
    if (typeof send === 'function') {
      for (const packet of packets) attempt(() => send(packet)).catch(noop)
    }
    return packets
  }
  const handle_command = (packet) => {
    const avc = packet.avc
    const label = packet.transaction
    const unit_frame = avc.subunit_type === AVC_SUBUNIT_TYPE.UNIT
    if (unit_frame && avc.opcode === AVRCP_OPCODE.UNIT_INFO) {
      return emit([
        encode_unit_info_response({
          transaction: label,
          unit_type: current.unit_type,
          unit: current.unit,
          company_id: current.company_id,
        }),
      ])
    }
    if (unit_frame && avc.opcode === AVRCP_OPCODE.SUBUNIT_INFO) {
      return emit([encode_subunit_info_response({ transaction: label, subunits: current.subunits })])
    }
    if (avc.opcode === AVRCP_OPCODE.PASS_THROUGH) {
      const parsed = parse_pass_through(frame_of(packet))
      if (parsed instanceof Error) return []
      if (parsed.pressed && typeof on_press === 'function') on_press(parsed.operation_id, parsed)
      const response = encode_pass_through({
        transaction: label,
        operation_id: parsed.operation_id,
        state: parsed.state,
        ctype: AVCTP_CTYPE.RESPONSE,
      })
      return emit([response])
    }
    if (avc.opcode === AVRCP_OPCODE.GET_PLAY_STATUS) {
      return emit([
        encode_play_status_response({
          transaction: label,
          song_length: current.song_length,
          position: current.position,
          status: current.playback_status,
        }),
      ])
    }
    if (avc.opcode === AVRCP_OPCODE.REGISTER_NOTIFICATION) {
      const event_id = avc.operands[0]
      const value = event_id === AVRCP_EVENT.VOLUME_CHANGED ? current.volume : current.playback_status
      return emit([encode_notification_response({ transaction: label, event_id, value })])
    }
    if (avc.opcode === AVRCP_OPCODE.SET_ABSOLUTE_VOLUME) {
      const volume = clamp_volume(avc.operands[0] ?? 0)
      current.volume = volume
      if (typeof on_volume === 'function') on_volume(volume)
      return emit([encode_absolute_volume_response({ transaction: label, volume })])
    }
    return []
  }
  const receive = (frame) => {
    last_seen = now()
    const packet = reassembler(frame)
    if (packet instanceof Error || packet === null) return []
    if (packet.ctype !== AVCTP_CTYPE.COMMAND && packet.ctype !== AVCTP_CTYPE.NOTIFY) return []
    const decoded = decode_avrcp_frame(frame_of(packet))
    if (decoded instanceof Error) return []
    return handle_command({ ...decoded, transaction: packet.transaction })
  }
  const notify = ({ event_id, value, transaction = 0 }) =>
    emit([encode_notification_response({ transaction, event_id, value })])
  const set_playback_status = (status) => {
    current.playback_status = status
    return notify({ event_id: AVRCP_EVENT.PLAYBACK_STATUS_CHANGED, value: status })
  }
  const set_volume = (volume) => {
    current.volume = clamp_volume(volume)
    return notify({ event_id: AVRCP_EVENT.VOLUME_CHANGED, value: current.volume })
  }
  return {
    receive,
    state: () => ({ ...current, status_name: AVRCP_PLAY_STATUS_NAME[current.playback_status] ?? 'unknown' }),
    notify,
    set_playback_status,
    set_volume,
    last_seen: () => last_seen,
  }
}
