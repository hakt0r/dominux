import { AVDTP_ERROR, AVDTP_MESSAGE_TYPE, AVDTP_SIGNAL, MEDIA_TYPE, SEP_TYPE, STREAM_STATE } from './constants.js'
import {
  create_signal_reassembler,
  decode_capabilities,
  encode_seps,
  encode_signal,
  find_capability,
  seid_of,
} from './avdtp_codec.js'
import { capability_bytes } from './avdtp_common.js'
import { EMPTY } from '../../bytes.js'
import { attempt, noop } from '../../../async.js'
const normalise_sep = (sep) => ({
  seid: Number(sep.seid) & 0x3f,
  type: Number(sep.type ?? SEP_TYPE.SINK) & 0x03,
  media_type: Number(sep.media_type ?? MEDIA_TYPE.AUDIO) & 0x0f,
  in_use: sep.in_use === true,
  state: sep.state ?? STREAM_STATE.IDLE,
  capabilities: capability_bytes(sep.capabilities),
  configuration: null,
  initiator_seid: null,
})
const reject = (code, signal, label) =>
  encode_signal({ label, message_type: AVDTP_MESSAGE_TYPE.REJECT, signal, payload: Uint8Array.of(code & 0xff) })
const accept = (signal, label, payload = EMPTY) =>
  encode_signal({ label, message_type: AVDTP_MESSAGE_TYPE.ACCEPT, signal, payload })
export const create_avdtp_acceptor = ({ seps = [], now = Date.now, send = null, on_configure = null } = {}) => {
  const table = new Map(seps.map((sep) => [Number(sep.seid) & 0x3f, normalise_sep(sep)]))
  const reassembler = create_signal_reassembler()
  let last_seen = now()
  const sep_of = (seid) => table.get(seid) ?? null
  const emit = (packets) => {
    if (typeof send === 'function') {
      for (const packet of packets) attempt(() => send(packet)).catch(noop)
    }
    return packets
  }
  const parse_seid = (payload, signal, label) => {
    if (payload.length !== 1) return reject(AVDTP_ERROR.BAD_LENGTH, signal, label)
    const sep = sep_of(seid_of(payload[0]))
    return sep === null ? reject(AVDTP_ERROR.BAD_ACP_SEID, signal, label) : sep
  }
  const handle_discover = (packet) => {
    if (packet.payload.length !== 0) return reject(AVDTP_ERROR.BAD_LENGTH, AVDTP_SIGNAL.DISCOVER, packet.label)
    return accept(
      AVDTP_SIGNAL.DISCOVER,
      packet.label,
      encode_seps(
        [...table.values()].map((sep) => ({ ...sep, in_use: sep.state !== STREAM_STATE.IDLE || sep.in_use })),
      ),
    )
  }
  const handle_capabilities = (packet, signal) => {
    const sep = parse_seid(packet.payload, signal, packet.label)
    if (sep instanceof Uint8Array) return sep
    if (sep.capabilities.length === 0) return reject(AVDTP_ERROR.BAD_ACP_SEID, signal, packet.label)
    return accept(signal, packet.label, sep.capabilities)
  }
  const handle_set_configuration = (packet) => {
    const signal = AVDTP_SIGNAL.SET_CONFIGURATION
    if (packet.payload.length < 2) return reject(AVDTP_ERROR.BAD_LENGTH, signal, packet.label)
    const sep = sep_of(seid_of(packet.payload[0]))
    if (sep === null) return reject(AVDTP_ERROR.BAD_ACP_SEID, signal, packet.label)
    if (sep.state !== STREAM_STATE.IDLE) return reject(AVDTP_ERROR.SEP_IN_USE, signal, packet.label)
    const capabilities = decode_capabilities(packet.payload.subarray(2))
    if (capabilities instanceof Error) return reject(AVDTP_ERROR.BAD_PAYLOAD_FORMAT, signal, packet.label)
    const codec = find_capability(capabilities, 0x01)
    if (codec === null) return reject(AVDTP_ERROR.BAD_CODEC_FORMAT, signal, packet.label)
    if (typeof on_configure === 'function') {
      const checked = on_configure(sep, capabilities, seid_of(packet.payload[1]))
      if (checked instanceof Error) {
        return reject(checked.avdtpCode ?? checked.code ?? AVDTP_ERROR.BAD_CODEC_FORMAT, signal, packet.label)
      }
    }
    sep.configuration = packet.payload.subarray(2).slice()
    sep.initiator_seid = seid_of(packet.payload[1])
    sep.state = STREAM_STATE.CONFIGURED
    return accept(signal, packet.label)
  }
  const handle_get_configuration = (packet) => {
    const signal = AVDTP_SIGNAL.GET_CONFIGURATION
    const sep = parse_seid(packet.payload, signal, packet.label)
    if (sep instanceof Uint8Array) return sep
    if (sep.state === STREAM_STATE.IDLE || sep.configuration === null) {
      return reject(AVDTP_ERROR.INVALID_STATE, signal, packet.label)
    }
    return accept(signal, packet.label, sep.configuration)
  }
  const handle_open = (packet) => {
    const signal = AVDTP_SIGNAL.OPEN
    const sep = parse_seid(packet.payload, signal, packet.label)
    if (sep instanceof Uint8Array) return sep
    if (sep.state !== STREAM_STATE.CONFIGURED) return reject(AVDTP_ERROR.INVALID_STATE, signal, packet.label)
    sep.state = STREAM_STATE.OPEN
    return accept(signal, packet.label)
  }
  const handle_start = (packet) => {
    const signal = AVDTP_SIGNAL.START
    const sep = parse_seid(packet.payload, signal, packet.label)
    if (sep instanceof Uint8Array) return sep
    if (sep.state !== STREAM_STATE.OPEN) return reject(AVDTP_ERROR.INVALID_STATE, signal, packet.label)
    sep.state = STREAM_STATE.STREAMING
    return accept(signal, packet.label)
  }
  const handle_suspend = (packet) => {
    const signal = AVDTP_SIGNAL.SUSPEND
    const sep = parse_seid(packet.payload, signal, packet.label)
    if (sep instanceof Uint8Array) return sep
    if (sep.state !== STREAM_STATE.STREAMING) return reject(AVDTP_ERROR.INVALID_STATE, signal, packet.label)
    sep.state = STREAM_STATE.OPEN
    return accept(signal, packet.label)
  }
  const handle_close = (packet) => {
    const signal = AVDTP_SIGNAL.CLOSE
    const sep = parse_seid(packet.payload, signal, packet.label)
    if (sep instanceof Uint8Array) return sep
    const closable = sep.state === STREAM_STATE.CONFIGURED || sep.state === STREAM_STATE.OPEN ||
      sep.state === STREAM_STATE.STREAMING
    if (!closable) return reject(AVDTP_ERROR.INVALID_STATE, signal, packet.label)
    sep.state = STREAM_STATE.IDLE
    sep.configuration = null
    sep.initiator_seid = null
    return accept(signal, packet.label)
  }
  const handle_abort = (packet) => {
    const signal = AVDTP_SIGNAL.ABORT
    const sep = parse_seid(packet.payload, signal, packet.label)
    if (sep instanceof Uint8Array) return sep
    sep.state = STREAM_STATE.IDLE
    sep.configuration = null
    sep.initiator_seid = null
    return accept(signal, packet.label)
  }
  const handle_reconfigure = (packet) => {
    const signal = AVDTP_SIGNAL.RECONFIGURE
    if (packet.payload.length < 1) return reject(AVDTP_ERROR.BAD_LENGTH, signal, packet.label)
    const sep = sep_of(seid_of(packet.payload[0]))
    if (sep === null) return reject(AVDTP_ERROR.BAD_ACP_SEID, signal, packet.label)
    if (sep.state !== STREAM_STATE.OPEN) return reject(AVDTP_ERROR.INVALID_STATE, signal, packet.label)
    const capabilities = decode_capabilities(packet.payload.subarray(1))
    if (capabilities instanceof Error) return reject(AVDTP_ERROR.BAD_PAYLOAD_FORMAT, signal, packet.label)
    if (find_capability(capabilities, 0x01) === null) return reject(AVDTP_ERROR.BAD_CODEC_FORMAT, signal, packet.label)
    sep.configuration = packet.payload.subarray(1).slice()
    return accept(signal, packet.label)
  }
  const handle_packet = (packet) => {
    if (packet.message_type !== AVDTP_MESSAGE_TYPE.COMMAND) return null
    switch (packet.signal) {
      case AVDTP_SIGNAL.DISCOVER:
        return handle_discover(packet)
      case AVDTP_SIGNAL.GET_CAPABILITIES:
        return handle_capabilities(packet, packet.signal)
      case AVDTP_SIGNAL.GET_ALL_CAPABILITIES:
        return handle_capabilities(packet, AVDTP_SIGNAL.GET_ALL_CAPABILITIES)
      case AVDTP_SIGNAL.SET_CONFIGURATION:
        return handle_set_configuration(packet)
      case AVDTP_SIGNAL.GET_CONFIGURATION:
        return handle_get_configuration(packet)
      case AVDTP_SIGNAL.RECONFIGURE:
        return handle_reconfigure(packet)
      case AVDTP_SIGNAL.OPEN:
        return handle_open(packet)
      case AVDTP_SIGNAL.START:
        return handle_start(packet)
      case AVDTP_SIGNAL.CLOSE:
        return handle_close(packet)
      case AVDTP_SIGNAL.SUSPEND:
        return handle_suspend(packet)
      case AVDTP_SIGNAL.ABORT:
        return handle_abort(packet)
      case AVDTP_SIGNAL.DELAY_REPORT:
        return packet.payload.length === 0
          ? reject(AVDTP_ERROR.BAD_LENGTH, packet.signal, packet.label)
          : accept(packet.signal, packet.label)
      default:
        return reject(AVDTP_ERROR.NOT_SUPPORTED_COMMAND, packet.signal, packet.label)
    }
  }
  const receive = (frame) => {
    last_seen = now()
    const message = reassembler(frame)
    if (message instanceof Error) return emit([])
    if (message === null) return []
    const response = handle_packet(message)
    return response === null ? [] : emit([response])
  }
  return {
    receive,
    handle_packet,
    seps: () => [...table.values()].map((sep) => ({ ...sep, capabilities: sep.capabilities.slice() })),
    sep: (seid) => sep_of(Number(seid) & 0x3f),
    last_seen: () => last_seen,
    reset: () => {
      for (const sep of table.values()) {
        sep.state = STREAM_STATE.IDLE
        sep.configuration = null
        sep.initiator_seid = null
        sep.in_use = false
      }
    },
  }
}
