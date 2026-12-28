import { clamp_volume, set_sound_endpoint_volume, volume_to_milli } from './sound.js'
import { samples_per_frame, channels_of } from './sbc_config.js'
import { parse_rtp_header } from './rtp.js'

const the_error = (error) => error

export const create_media_thread = ({
  role = 'source',
  endpoint,
  config,
  rtp = null,
  channel = null,
  now = Date.now,
  wake_fd = null,
  id = 0,
} = {}) => {
  if (endpoint === null || typeof endpoint !== 'object' || endpoint.ring === null) {
    return new Error('media: sound endpoint is required')
  }
  if (rtp === null || typeof rtp.packetize !== 'function' || typeof rtp.depacketize !== 'function') {
    return new Error('media: RTP/SBC stream is required')
  }
  if (config === null || typeof config !== 'object') return new Error('media: SBC config is required')
  const direction = endpoint.record.direction
  const channels = channels_of(config)
  const samples = samples_per_frame(config)
  const frame_bytes = samples * channels * 2
  const wake = Number.isInteger(wake_fd) ? wake_fd : (endpoint.record.ringFd ?? 0) + 1
  const outbox = []
  const state = {
    version: 1,
    running: false,
    suspended: false,
    state: 'idle',
    direction,
    role,
    packets: 0,
    frames: 0,
    pcm_bytes: 0,
    bytes: 0,
    xruns: 0,
    dropped: 0,
    volume: 0,
    milli: 0,
    timestamp: 0,
  }
  let wake_pending = false
  let off = null

  const bump = (names) => {
    state.version += 1
    wake_pending = true
    return names
  }

  const snapshot = () => ({
    ...state,
    wake_fd: wake,
    wake_pending,
    ring_fd: endpoint.record.ringFd,
    ring_bytes: endpoint.record.ringBytes,
    media_class: endpoint.record.mediaClass,
    node_name: endpoint.record.nodeName,
  })

  const snapshot_json = () => JSON.stringify(snapshot())

  const take_wake = () => {
    const pending = wake_pending
    wake_pending = false
    return pending
  }

  const push_packet = (packet) => {
    if (!state.running || state.suspended) return null
    const decoded = rtp.depacketize(packet)
    if (decoded instanceof Error) return decoded
    const written = endpoint.ring.write(decoded.pcm)
    state.packets += 1
    state.frames += decoded.frames
    state.pcm_bytes += written.accepted
    state.bytes += packet.length
    state.dropped += written.dropped
    if (written.dropped > 0) state.xruns += 1
    state.timestamp = decoded.header.timestamp
    bump()
    return decoded
  }

  const pump_source = async () => {
    if (endpoint.ring.readable() < frame_bytes) return 0
    const pcm = endpoint.ring.read(frame_bytes)
    if (pcm.length < frame_bytes) return 0
    const packets = rtp.packetize(pcm)
    if (packets instanceof Error) return packets
    if (packets.length === 0) return 0
    for (const packet of packets) {
      if (typeof channel?.send === 'function') {
        const result = await Promise.resolve().then(() => channel.send(packet)).catch(the_error)
        if (result instanceof Error) return result
      } else {
        outbox.push(packet)
      }
      const header = parse_rtp_header(packet)
      if (!(header instanceof Error)) state.timestamp = header.timestamp
      state.packets += 1
      state.frames += 1
      state.pcm_bytes += frame_bytes
      state.bytes += packet.length
    }
    bump()
    return packets.length
  }

  const pump = async () => {
    if (!state.running || state.suspended) return 0
    if (typeof channel?.pump === 'function') {
      const pumped = await Promise.resolve().then(() => channel.pump()).catch(the_error)
      if (pumped instanceof Error) return pumped
    }
    if (direction === 'playback') return pump_source()
    return 0
  }

  const start = () => {
    if (state.running) return null
    state.running = true
    state.state = 'active'
    bump()
    return null
  }

  const stop = () => {
    state.running = false
    state.state = 'idle'
    bump()
    return null
  }

  const suspend = () => {
    state.suspended = true
    state.state = 'suspended'
    bump()
    return null
  }

  const resume = () => {
    state.suspended = false
    state.state = state.running ? 'active' : 'idle'
    bump()
    return null
  }

  const set_volume = async (volume) => {
    const clamped = clamp_volume(volume)
    state.volume = clamped
    state.milli = volume_to_milli(clamped)
    bump()
    const result = await set_sound_endpoint_volume(endpoint, clamped)
    return result instanceof Error ? result : null
  }

  const drain_outbox = () => {
    const out = outbox.splice(0)
    return out
  }

  const close = async () => {
    if (typeof off === 'function') off()
    off = null
    state.running = false
    state.state = 'closed'
    bump()
    return null
  }

  if (channel !== null && typeof channel.on_data === 'function' && direction === 'capture') {
    off = channel.on_data((chunk) => {
      const bytes = chunk instanceof Uint8Array ? chunk : Uint8Array.from(chunk ?? [])
      return push_packet(bytes)
    })
  }

  return {
    id,
    role,
    direction,
    config,
    endpoint,
    rtp,
    start,
    stop,
    suspend,
    resume,
    pump,
    push_packet,
    push: push_packet,
    set_volume,
    snapshot,
    snapshot_json,
    version: () => state.version,
    wake_fd: wake,
    take_wake,
    drain_outbox,
    now: () => now(),
    close,
  }
}
