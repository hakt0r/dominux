import { AVRCP_VOLUME_MAX } from './constants.js'
import { encode_avctp } from './codec.js'

export const EMPTY = new Uint8Array(0)
export const noop = () => {}

export const timeout_error = (what) => {
  const error = new Error(`avrcp: ${what} timed out`)
  error.name = 'Timeout'
  error.code = 'TIMEOUT'
  return error
}

export const clamp_volume = (value) => Math.max(0, Math.min(AVRCP_VOLUME_MAX, Math.round(Number(value) || 0)))

export const frame_of = (packet) => {
  if (packet.avc === undefined) {
    return encode_avctp({
      transaction: packet.transaction,
      ctype: packet.ctype,
      pid: packet.pid,
      payload: packet.payload ?? EMPTY,
    })
  }
  const avc = packet.avc
  const header = Uint8Array.of(
    ((packet.transaction & 0x0f) << 4) | ((packet.packet_type & 0x03) << 2) | (packet.ctype & 0x03),
    (packet.pid >> 8) & 0xff,
    packet.pid & 0xff,
  )
  const body = Uint8Array.of(((avc.subunit_type & 0x1f) << 3) | (avc.subunit_id & 0x07), avc.opcode & 0xff)
  const out = new Uint8Array(header.length + body.length + avc.operands.length)
  out.set(header, 0)
  out.set(body, header.length)
  out.set(avc.operands, header.length + body.length)
  return out
}
