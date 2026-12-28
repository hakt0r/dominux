import { create_at_parser, encode_command, encode_response, parse_line } from './at.js'
import { HFP_CODEC, HFP_DEFAULT_FEATURES, HFP_MIC_VOLUME_MAX, HFP_SPEAKER_VOLUME_MAX } from './constants.js'
import { attempt, noop, the_error } from '../../../async.js'
const ENCODER = new TextEncoder()
const clamp = (value, max) => Math.max(0, Math.min(max, Math.round(Number(value) || 0)))
export const create_hfp_session = (
  {
    role = 'handsfree',
    features = HFP_DEFAULT_FEATURES,
    channel = null,
    now = Date.now,
    timeout_ms = 5000,
    on_event = null,
  } = {},
) => {
  const definitions = []
  const indicators = new Map()
  const listeners = new Set()
  let state = 'idle'
  let ag_features = 0
  let codec = HFP_CODEC.CVSD
  let speaker_volume = 0
  let mic_volume = 0
  let clip = null
  let chain = Promise.resolve()
  let closed = false
  const emit = (event) => {
    if (typeof on_event === 'function') attempt(() => on_event(event)).catch(noop)
    for (const listener of [...listeners]) attempt(() => listener(event)).catch(noop)
    return event
  }
  const send_line = (line) => {
    if (closed || channel === null || typeof channel.send !== 'function') return Promise.resolve(null)
    chain = chain.then(() => channel.send(ENCODER.encode(line))).catch(the_error)
    return chain
  }
  const send_command = async (name, args = []) => {
    await send_line(encode_command(name, args))
    return null
  }
  const set_indicator = (name, value) => {
    indicators.set(name, value)
    emit({ type: 'indicator', name, value, at: now() })
  }
  const handle_cind_definitions = (message) => {
    definitions.splice(0, definitions.length, ...message.definitions)
    return { type: 'indicators', definitions: [...definitions], at: now() }
  }
  const handle_cind_values = (message) => {
    message.args.forEach((value, index) => {
      const definition = definitions[index]
      if (definition !== undefined) indicators.set(definition.name, Number(value))
    })
    emit({ type: 'indicators', definitions: [...definitions], values: Object.fromEntries(indicators), at: now() })
    return null
  }
  const handle_ciev = (message) => {
    const [index, value] = message.args
    const definition = definitions[Number(index) - 1]
    if (definition !== undefined) set_indicator(definition.name, Number(value))
    return null
  }
  const handle_brsf = (message) => {
    ag_features = Number(message.args[0] ?? 0) >>> 0
    emit({ type: 'features', ag_features, hf_features: features, at: now() })
    return null
  }
  const handle_volume = (message, kind) => {
    const level = clamp(message.args[0], kind === 'speaker' ? HFP_SPEAKER_VOLUME_MAX : HFP_MIC_VOLUME_MAX)
    if (kind === 'speaker') speaker_volume = level
    else mic_volume = level
    emit({ type: 'volume', kind, level, at: now() })
    return null
  }
  const handle_codec = (message) => {
    codec = Number(message.args[0] ?? HFP_CODEC.CVSD)
    emit({ type: 'codec', codec, at: now() })
    return null
  }
  const handle_clip = (message) => {
    clip = { number: String(message.args[0] ?? ''), type: Number(message.args[1] ?? 0) }
    emit({ type: 'clip', ...clip, at: now() })
    return null
  }
  const handle_response = (message) => {
    switch (message.name) {
      case '+BRSF':
        return handle_brsf(message)
      case '+CIND':
        return message.definitions !== undefined ? handle_cind_definitions(message) : handle_cind_values(message)
      case '+CIEV':
        return handle_ciev(message)
      case '+VGS':
        return handle_volume(message, 'speaker')
      case '+VGM':
        return handle_volume(message, 'mic')
      case '+BCS':
        return handle_codec(message)
      case '+CLIP':
        return handle_clip(message)
      default:
        emit({ type: 'response', name: message.name, args: message.args, at: now() })
        return null
    }
  }
  const advance_handshake = (message) => {
    if (state === 'brsf' && message.kind === 'response' && message.name === '+BRSF') {
      state = 'cind_test'
      return send_command('+CIND=?')
    }
    if (
      state === 'cind_test' && message.kind === 'response' && message.name === '+CIND' &&
      message.definitions !== undefined
    ) {
      state = 'cind_read'
      return send_command('+CIND?')
    }
    if (
      state === 'cind_read' && message.kind === 'response' && message.name === '+CIND' &&
      message.definitions === undefined
    ) {
      state = 'cmer'
      return send_command('+CMER', [3, 0, 0, 1])
    }
    if (state === 'cmer' && message.kind === 'result' && message.status === 'OK') {
      state = 'ready'
      emit({ type: 'ready', at: now() })
    }
    return null
  }
  const handle_message = (message) => {
    if (message === null) return null
    if (message.kind === 'response') handle_response(message)
    else if (message.kind === 'result') emit({ type: 'result', status: message.status, at: now() })
    else if (message.kind === 'prompt') emit({ type: 'prompt', at: now() })
    else if (message.kind === 'command') emit({ type: 'command', command: message, at: now() })
    return advance_handshake(message)
  }
  const parser = create_at_parser({ on_message: handle_message })
  if (channel !== null && typeof channel.on_data === 'function') channel.on_data((bytes) => parser.push(bytes))
  const start = async () => {
    if (state !== 'idle') return null
    state = 'brsf'
    await send_command('+BRSF', [features])
    return null
  }
  const set_volume = async (kind, level) => {
    const max = kind === 'speaker' ? HFP_SPEAKER_VOLUME_MAX : HFP_MIC_VOLUME_MAX
    const clamped = clamp(level, max)
    if (kind === 'speaker') speaker_volume = clamped
    else mic_volume = clamped
    await send_command(kind === 'speaker' ? '+VGS' : '+VGM', [clamped])
    return null
  }
  const close = async () => {
    if (closed) return null
    closed = true
    if (channel !== null && typeof channel.close === 'function') {
      await attempt(() => channel.close())
    }
    return null
  }
  return {
    role,
    features,
    channel,
    start,
    send_command,
    send_line,
    answer: () => send_command('A'),
    hangup: () => send_command('+CHUP'),
    dial: (number) => send_command('D', [`>${number}`]),
    set_speaker_volume: (level) => set_volume('speaker', level),
    set_mic_volume: (level) => set_volume('mic', level),
    set_codec: (next) => send_command('+BCS', [next]),
    query_operator: () => send_command('+COPS?'),
    request_indicators: () => send_command('+CIND?'),
    parse: (line) => parse_line(line),
    respond: (name, args = []) => send_line(encode_response(name, args)),
    result: (status = 'OK') => send_line(`${String(status).toUpperCase()}\r\n`),
    on_event: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    settle: () => chain,
    close,
    get state() {
      return state
    },
    get ag_features() {
      return ag_features
    },
    get codec() {
      return codec
    },
    get indicators() {
      return Object.fromEntries(indicators)
    },
    get definitions() {
      return [...definitions]
    },
    get speaker_volume() {
      return speaker_volume
    },
    get mic_volume() {
      return mic_volume
    },
    get clip() {
      return clip
    },
    get closed() {
      return closed
    },
  }
}
