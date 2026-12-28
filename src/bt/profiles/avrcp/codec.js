import {
  AVC_SUBUNIT_ID,
  AVC_SUBUNIT_TYPE,
  AVCTP_CTYPE,
  AVCTP_PID_AVRCP,
  AVRCP_EVENT,
  AVRCP_OPCODE,
  AVRCP_PASS_THROUGH_STATE,
  AVRCP_PLAY_STATUS_NAME,
  AVRCP_VOLUME_MAX,
} from './constants.js'
import { as_bytes, concat_bytes, decode_avctp, encode_avctp, read_u32be, u32be } from './avctp.js'
import { EMPTY } from '../../bytes.js'
export * from './avctp.js'
export const encode_avc = (
  { subunit_type = AVC_SUBUNIT_TYPE.PANEL, subunit_id = AVC_SUBUNIT_ID.PANEL, opcode, operands = EMPTY },
) =>
  concat_bytes([
    Uint8Array.of(((subunit_type & 0x1f) << 3) | (subunit_id & 0x07), Number(opcode) & 0xff),
    as_bytes(operands) ?? EMPTY,
  ])
export const decode_avc = (payload) => {
  const bytes = as_bytes(payload)
  if (bytes === null) return new Error('avrcp: payload must be bytes')
  if (bytes.length < 2) return new Error('avrcp: AV/C frame is too short')
  const first = bytes[0]
  return { subunit_type: (first >> 3) & 0x1f, subunit_id: first & 0x07, opcode: bytes[1], operands: bytes.slice(2) }
}
export const encode_avrcp_frame = (
  {
    transaction = 0,
    ctype = AVCTP_CTYPE.COMMAND,
    subunit_type = AVC_SUBUNIT_TYPE.PANEL,
    subunit_id = AVC_SUBUNIT_ID.PANEL,
    opcode,
    operands = EMPTY,
    pid = AVCTP_PID_AVRCP,
  },
) => encode_avctp({ transaction, ctype, pid, payload: encode_avc({ subunit_type, subunit_id, opcode, operands }) })
export const decode_avrcp_frame = (frame) => {
  const packet = decode_avctp(frame)
  if (packet instanceof Error) return packet
  const avc = decode_avc(packet.payload)
  if (avc instanceof Error) return avc
  return { ...packet, avc }
}
const panel_avrcp = ({ transaction, ctype, opcode, operands = EMPTY, subunit_id = AVC_SUBUNIT_ID.PANEL }) =>
  encode_avrcp_frame({ transaction, ctype, subunit_type: AVC_SUBUNIT_TYPE.PANEL, subunit_id, opcode, operands })
export const encode_unit_info_request = ({ transaction = 0 } = {}) =>
  encode_avrcp_frame({
    transaction,
    ctype: AVCTP_CTYPE.COMMAND,
    subunit_type: AVC_SUBUNIT_TYPE.UNIT,
    subunit_id: AVC_SUBUNIT_ID.UNIT,
    opcode: AVRCP_OPCODE.UNIT_INFO,
    operands: Uint8Array.of(0x07),
  })
export const encode_subunit_info_request = ({ transaction = 0, subunit_type = 0x1f, page = 0 } = {}) =>
  encode_avrcp_frame({
    transaction,
    ctype: AVCTP_CTYPE.COMMAND,
    subunit_type: AVC_SUBUNIT_TYPE.UNIT,
    subunit_id: AVC_SUBUNIT_ID.UNIT,
    opcode: AVRCP_OPCODE.SUBUNIT_INFO,
    operands: Uint8Array.of(((subunit_type & 0x1f) << 1) | (page & 0x01), 0x07),
  })
export const encode_unit_info_response = (
  {
    transaction = 0,
    unit_type = 0,
    unit = 0,
    company_id = 0,
    subunit_type = AVC_SUBUNIT_TYPE.UNIT,
    subunit_id = AVC_SUBUNIT_ID.UNIT,
  } = {},
) =>
  encode_avrcp_frame({
    transaction,
    ctype: AVCTP_CTYPE.RESPONSE,
    subunit_type,
    subunit_id,
    opcode: AVRCP_OPCODE.UNIT_INFO,
    operands: Uint8Array.of(
      0x07,
      ((unit_type & 0x1f) << 3) | (unit & 0x07),
      (company_id >>> 16) & 0xff,
      (company_id >>> 8) & 0xff,
      company_id & 0xff,
    ),
  })
export const parse_unit_info_response = (frame) => {
  const decoded = decode_avrcp_frame(frame)
  if (decoded instanceof Error) return decoded
  if (decoded.avc.opcode !== AVRCP_OPCODE.UNIT_INFO) return new Error('avrcp: not a UNIT_INFO response')
  const operands = decoded.avc.operands
  const offset = operands.length >= 5 && operands[0] === 0x07 ? 1 : 0
  if (operands.length < offset + 4) return new Error('avrcp: truncated UNIT_INFO response')
  const unit_byte = operands[offset]
  const company = (operands[offset + 1] << 16) | (operands[offset + 2] << 8) | operands[offset + 3]
  return {
    transaction: decoded.transaction,
    subunit_type: decoded.avc.subunit_type,
    subunit_id: decoded.avc.subunit_id,
    unit_type: (unit_byte >> 3) & 0x1f,
    unit: unit_byte & 0x07,
    company_id: company >>> 0,
  }
}
export const encode_subunit_info_response = ({ transaction = 0, subunits = [] } = {}) => {
  const entries = Array.from(
    subunits,
    (entry) => ((((entry.subunit_type ?? 0) & 0x1f) << 3) | ((entry.max_page ?? 0) & 0x07)) & 0xff,
  )
  const operands = Uint8Array.of(0x07, entries.length, ...entries)
  return encode_avrcp_frame({
    transaction,
    ctype: AVCTP_CTYPE.RESPONSE,
    subunit_type: AVC_SUBUNIT_TYPE.UNIT,
    subunit_id: AVC_SUBUNIT_ID.UNIT,
    opcode: AVRCP_OPCODE.SUBUNIT_INFO,
    operands,
  })
}
export const encode_pass_through = (
  { transaction = 0, operation_id, state = AVRCP_PASS_THROUGH_STATE.PRESSED, ctype = AVCTP_CTYPE.COMMAND },
) =>
  panel_avrcp({
    transaction,
    ctype,
    opcode: AVRCP_OPCODE.PASS_THROUGH,
    operands: Uint8Array.of(Number(operation_id) & 0x7f, Number(state) & 0x01),
  })
export const parse_pass_through = (frame) => {
  const decoded = decode_avrcp_frame(frame)
  if (decoded instanceof Error) return decoded
  if (decoded.avc.opcode !== AVRCP_OPCODE.PASS_THROUGH) return new Error('avrcp: not a PASS_THROUGH frame')
  const operands = decoded.avc.operands
  if (operands.length < 2) return new Error('avrcp: truncated PASS_THROUGH operands')
  const op_first = operands[0] > 0x01 || operands[1] <= 0x01
  const operation_id = (op_first ? operands[0] : operands[1]) & 0x7f
  const state = (op_first ? operands[1] : operands[0]) & 0x01
  return {
    transaction: decoded.transaction,
    ctype: decoded.ctype,
    operation_id,
    state,
    pressed: state === AVRCP_PASS_THROUGH_STATE.PRESSED,
  }
}
export const encode_get_play_status = ({ transaction = 0, ctype = AVCTP_CTYPE.COMMAND } = {}) =>
  panel_avrcp({ transaction, ctype, opcode: AVRCP_OPCODE.GET_PLAY_STATUS })
export const encode_play_status_response = (
  { transaction = 0, song_length = 0xffffffff, position = 0xffffffff, status = 0 } = {},
) =>
  panel_avrcp({
    transaction,
    ctype: AVCTP_CTYPE.RESPONSE,
    opcode: AVRCP_OPCODE.GET_PLAY_STATUS,
    operands: concat_bytes([u32be(song_length), u32be(position), Uint8Array.of(status & 0xff)]),
  })
export const parse_play_status_response = (frame) => {
  const decoded = decode_avrcp_frame(frame)
  if (decoded instanceof Error) return decoded
  if (decoded.avc.opcode !== AVRCP_OPCODE.GET_PLAY_STATUS) return new Error('avrcp: not a play status response')
  const operands = decoded.avc.operands
  if (operands.length < 9) return new Error('avrcp: truncated play status response')
  const status = operands[8]
  return {
    transaction: decoded.transaction,
    song_length: read_u32be(operands, 0),
    position: read_u32be(operands, 4),
    status,
    status_name: AVRCP_PLAY_STATUS_NAME[status] ?? 'unknown',
  }
}
export const encode_register_notification = (
  {
    transaction = 0,
    event_id = AVRCP_EVENT.PLAYBACK_STATUS_CHANGED,
    playback_interval = 0,
    ctype = AVCTP_CTYPE.NOTIFY,
  } = {},
) =>
  panel_avrcp({
    transaction,
    ctype,
    opcode: AVRCP_OPCODE.REGISTER_NOTIFICATION,
    operands: concat_bytes([Uint8Array.of(event_id & 0xff), u32be(playback_interval)]),
  })
export const encode_notification_response = (
  { transaction = 0, event_id = AVRCP_EVENT.PLAYBACK_STATUS_CHANGED, value = 0, ctype = AVCTP_CTYPE.NOTIFY } = {},
) => {
  const payload = event_id === AVRCP_EVENT.VOLUME_CHANGED
    ? Uint8Array.of(event_id & 0xff, Number(value) & 0x7f)
    : Uint8Array.of(event_id & 0xff, Number(value) & 0xff)
  return panel_avrcp({ transaction, ctype, opcode: AVRCP_OPCODE.REGISTER_NOTIFICATION, operands: payload })
}
export const parse_notification = (frame) => {
  const decoded = decode_avrcp_frame(frame)
  if (decoded instanceof Error) return decoded
  if (decoded.avc.opcode !== AVRCP_OPCODE.REGISTER_NOTIFICATION) return new Error('avrcp: not a notification response')
  const operands = decoded.avc.operands
  if (operands.length < 2) return new Error('avrcp: truncated notification response')
  const event_id = operands[0]
  const value = event_id === AVRCP_EVENT.VOLUME_CHANGED ? operands[1] & 0x7f : operands[1]
  return {
    transaction: decoded.transaction,
    ctype: decoded.ctype,
    event_id,
    value,
    playback_status: event_id === AVRCP_EVENT.PLAYBACK_STATUS_CHANGED ? value : null,
    volume: event_id === AVRCP_EVENT.VOLUME_CHANGED ? value : null,
  }
}
export const encode_set_absolute_volume = ({ transaction = 0, volume = 0, ctype = AVCTP_CTYPE.COMMAND } = {}) =>
  panel_avrcp({
    transaction,
    ctype,
    opcode: AVRCP_OPCODE.SET_ABSOLUTE_VOLUME,
    operands: Uint8Array.of(Math.max(0, Math.min(AVRCP_VOLUME_MAX, Number(volume))) & 0x7f),
  })
export const encode_absolute_volume_response = ({ transaction = 0, volume = 0, ctype = AVCTP_CTYPE.RESPONSE } = {}) =>
  panel_avrcp({
    transaction,
    ctype,
    opcode: AVRCP_OPCODE.SET_ABSOLUTE_VOLUME,
    operands: Uint8Array.of(Math.max(0, Math.min(AVRCP_VOLUME_MAX, Number(volume))) & 0x7f),
  })
export const parse_absolute_volume = (frame) => {
  const decoded = decode_avrcp_frame(frame)
  if (decoded instanceof Error) return decoded
  if (decoded.avc.opcode !== AVRCP_OPCODE.SET_ABSOLUTE_VOLUME) return new Error('avrcp: not an absolute volume frame')
  if (decoded.avc.operands.length < 1) return new Error('avrcp: truncated absolute volume operand')
  const volume = decoded.avc.operands[0] & 0x7f
  return { transaction: decoded.transaction, ctype: decoded.ctype, volume: Math.min(AVRCP_VOLUME_MAX, volume) }
}
