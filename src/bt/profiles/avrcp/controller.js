import { AVCTP_CTYPE, AVRCP_EVENT, AVRCP_OPCODE, AVRCP_PASS_THROUGH, AVRCP_PASS_THROUGH_STATE } from './constants.js'
import {
  as_bytes,
  create_avctp_reassembler,
  decode_avrcp_frame,
  encode_get_play_status,
  encode_pass_through,
  encode_register_notification,
  encode_set_absolute_volume,
  encode_subunit_info_request,
  encode_unit_info_request,
  parse_absolute_volume,
  parse_notification,
  parse_pass_through,
  parse_play_status_response,
  parse_unit_info_response,
} from './codec.js'
import { clamp_volume, frame_of, timeout_error } from './common.js'
import { attempt, noop } from '../../../async.js'
export const create_avrcp_controller = (
  {
    channel = null,
    send = null,
    now = Date.now,
    timeout_ms = 1000,
    on_event = null,
    on_status = null,
    on_volume = null,
  } = {},
) => {
  const pending = new Map()
  const reassembler = create_avctp_reassembler()
  const state = {
    unit_info: null,
    playback_status: null,
    song_length: null,
    position: null,
    volume: null,
    registered: new Set(),
  }
  let next_label = 0
  let off = null
  const writer = () => {
    if (typeof send === 'function') return send
    if (typeof channel?.send === 'function') return channel.send.bind(channel)
    return null
  }
  const send_packet = async (bytes) => {
    const target = writer()
    if (target === null) return new Error('avrcp: no transport')
    return attempt(() => target(bytes))
  }
  const resolve_pending = (label, frame) => {
    const entry = pending.get(label)
    if (entry === undefined) return null
    pending.delete(label)
    const parsed = entry.parse(frame)
    entry.resolve(parsed)
    return entry
  }
  const apply_notification = (notification) => {
    if (notification.event_id === AVRCP_EVENT.PLAYBACK_STATUS_CHANGED) {
      state.playback_status = notification.playback_status
      if (typeof on_status === 'function') on_status(notification.playback_status, notification)
    }
    if (notification.event_id === AVRCP_EVENT.VOLUME_CHANGED) {
      state.volume = notification.volume
      if (typeof on_volume === 'function') on_volume(notification.volume, notification)
    }
    if (typeof on_event === 'function') on_event(notification.event_id, notification)
    return notification
  }
  const handle_frame = (packet) => {
    if (packet.ctype === AVCTP_CTYPE.NOTIFY) {
      const notification = parse_notification(frame_of(packet))
      if (notification instanceof Error) return notification
      const entry = pending.get(packet.transaction)
      if (entry !== undefined && entry.opcode === AVRCP_OPCODE.REGISTER_NOTIFICATION) {
        pending.delete(packet.transaction)
        const applied = apply_notification(notification)
        entry.resolve(applied)
        return entry
      }
      return apply_notification(notification)
    }
    const entry = pending.get(packet.transaction)
    if (entry === undefined) return null
    return resolve_pending(packet.transaction, frame_of(packet))
  }
  const on_data = (chunk) => {
    const bytes = as_bytes(chunk)
    if (bytes === null) return null
    const packet = reassembler(bytes)
    if (packet instanceof Error || packet === null) return packet
    return handle_frame(packet)
  }
  if (channel !== null && typeof channel.on_data === 'function') off = channel.on_data(on_data)
  const alloc_label = () => {
    for (let count = 0; count < 16; count += 1) {
      const candidate = next_label
      next_label = (next_label + 1) & 0x0f
      if (!pending.has(candidate)) return candidate
    }
    return next_label
  }
  const request = ({ build, parse, opcode, timeout = timeout_ms }) => {
    const label = alloc_label()
    const { promise, resolve } = Promise.withResolvers()
    promise.catch(noop)
    const entry = { label, opcode, parse, resolve, settled: false, deadline: now() + timeout }
    const settle = resolve
    entry.resolve = (value) => {
      if (entry.settled) return
      entry.settled = true
      settle(value)
    }
    pending.set(label, entry)
    const bytes = build(label)
    void send_packet(bytes).then((sent) => {
      if (sent instanceof Error) {
        if (pending.get(label) === entry) pending.delete(label)
        entry.resolve(sent)
      }
    })
    return promise
  }
  const unit_info = async () => {
    const parse = (frame) => {
      const result = parse_unit_info_response(frame)
      if (result instanceof Error) return result
      state.unit_info = result
      return result
    }
    const result = await request({
      build: (label) => encode_unit_info_request({ transaction: label }),
      parse,
      opcode: AVRCP_OPCODE.UNIT_INFO,
    })
    return result
  }
  const subunit_info = async () => {
    const result = await request({
      build: (label) => encode_subunit_info_request({ transaction: label }),
      parse: (frame) => decode_avrcp_frame(frame),
      opcode: AVRCP_OPCODE.SUBUNIT_INFO,
    })
    return result
  }
  const pass_through = async (operation_id, options = {}) => {
    const pass_state = options.state ?? AVRCP_PASS_THROUGH_STATE.PRESSED
    const result = await request({
      build: (label) => encode_pass_through({ transaction: label, operation_id, state: pass_state }),
      parse: (frame) => {
        const parsed = parse_pass_through(frame)
        return parsed instanceof Error ? parsed : null
      },
      opcode: AVRCP_OPCODE.PASS_THROUGH,
    })
    return result
  }
  const press = async (operation_id) => {
    const first = await pass_through(operation_id, { state: AVRCP_PASS_THROUGH_STATE.PRESSED })
    if (first instanceof Error) return first
    return pass_through(operation_id, { state: AVRCP_PASS_THROUGH_STATE.RELEASED })
  }
  const get_play_status = async () => {
    const result = await request({
      build: (label) => encode_get_play_status({ transaction: label }),
      parse: (frame) => {
        const parsed = parse_play_status_response(frame)
        if (parsed instanceof Error) return parsed
        state.playback_status = parsed.status
        state.song_length = parsed.song_length
        state.position = parsed.position
        if (typeof on_status === 'function') on_status(parsed.status, parsed)
        return parsed
      },
      opcode: AVRCP_OPCODE.GET_PLAY_STATUS,
    })
    return result
  }
  const register_notification = async (event_id, options = {}) => {
    const result = await request({
      build: (label) =>
        encode_register_notification({
          transaction: label,
          event_id,
          playback_interval: options.playback_interval ?? 0,
        }),
      parse: (frame) => apply_notification(parse_notification(frame)),
      opcode: AVRCP_OPCODE.REGISTER_NOTIFICATION,
    })
    if (!(result instanceof Error)) state.registered.add(event_id)
    return result
  }
  const set_absolute_volume = async (volume) => {
    const target = clamp_volume(volume)
    const result = await request({
      build: (label) => encode_set_absolute_volume({ transaction: label, volume: target }),
      parse: (frame) => {
        const parsed = parse_absolute_volume(frame)
        if (parsed instanceof Error) return parsed
        state.volume = parsed.volume
        if (typeof on_volume === 'function') on_volume(parsed.volume, parsed)
        return parsed
      },
      opcode: AVRCP_OPCODE.SET_ABSOLUTE_VOLUME,
    })
    return result
  }
  const tick = async (at = now()) => {
    if (channel !== null && typeof channel.pump === 'function') {
      await attempt(() => channel.pump()).catch(noop)
    }
    let expired = 0
    for (const [label, entry] of [...pending]) {
      if (at < entry.deadline) continue
      pending.delete(label)
      entry.resolve(timeout_error(String(entry.opcode)))
      expired += 1
    }
    return expired
  }
  const close = () => {
    if (typeof off === 'function') off()
    off = null
    for (const [label, entry] of [...pending]) {
      pending.delete(label)
      entry.resolve(new Error('avrcp: session closed'))
    }
    if (channel !== null && typeof channel.close === 'function') {
      return attempt(() => channel.close()).catch(noop)
    }
    return Promise.resolve()
  }
  return {
    on_data,
    unit_info,
    subunit_info,
    pass_through,
    press,
    play: () => press(AVRCP_PASS_THROUGH.PLAY),
    pause: () => press(AVRCP_PASS_THROUGH.PAUSE),
    stop: () => press(AVRCP_PASS_THROUGH.STOP),
    next: () => press(AVRCP_PASS_THROUGH.NEXT),
    previous: () => press(AVRCP_PASS_THROUGH.PREVIOUS),
    volume_up: () => press(AVRCP_PASS_THROUGH.VOLUME_UP),
    volume_down: () => press(AVRCP_PASS_THROUGH.VOLUME_DOWN),
    get_play_status,
    register_notification,
    set_absolute_volume,
    apply_notification,
    state: () => ({ ...state, registered: [...state.registered] }),
    tick,
    close,
  }
}
