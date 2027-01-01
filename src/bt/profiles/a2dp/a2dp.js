import { DXBT } from '../../../backend/bt.js'
import { device_path } from '../../dbus/objects.js'
import { SDP_UUID } from '../sdp/constants.js'
import { normalize_uuid } from '../sdp/codec.js'
import { create_native_l2cap_channel, open_native_l2cap } from '../l2cap.js'
import { AVDTP_PSM, MEDIA_TYPE, SEP_TYPE, SERVICE_CATEGORY, STREAM_STATE } from './constants.js'
import { encode_capabilities, find_capability } from './avdtp_codec.js'
import { create_avdtp_acceptor } from './avdtp_acceptor.js'
import { create_avdtp_client } from './avdtp_client.js'
import {
  channels_of,
  DEFAULT_SBC_CAPABILITIES,
  encode_sbc_codec_capability,
  negotiate_sbc,
  parse_sbc_codec_capability,
} from './sbc_config.js'
import { create_sbc_codec, is_sbc_available } from './sbc_lib.js'
import { create_rtp_sbc_stream } from './rtp.js'
import { create_sound_bridge, create_sound_endpoint, release_sound_endpoint } from './sound.js'
import { create_media_thread } from './media_thread.js'
import { attempt, noop } from '../../../async.js'
import { EMPTY } from '../../bytes.js'
import { normalize_address } from '../../address.js'
import { channel_wait } from '../native.js'
const remote_sep_type = (role) => (role === 'sink' ? SEP_TYPE.SOURCE : SEP_TYPE.SINK)
const codec_capability = (config) =>
  encode_sbc_codec_capability({
    sampling_frequencies: [config.sampling_frequency],
    channel_modes: [config.channel_mode],
    blocks: [config.blocks],
    subbands: [config.subbands],
    allocation_methods: [config.allocation],
    bitpool_min: config.bitpool,
    bitpool_max: config.bitpool,
  })
const configured_capabilities = (config) =>
  encode_capabilities([{ category: SERVICE_CATEGORY.MEDIA_TRANSPORT, data: EMPTY }, {
    category: SERVICE_CATEGORY.MEDIA_CODEC,
    data: codec_capability(config),
  }])
export const local_a2dp_capabilities = (capabilities = DEFAULT_SBC_CAPABILITIES) =>
  encode_capabilities([{ category: SERVICE_CATEGORY.MEDIA_TRANSPORT, data: EMPTY }, {
    category: SERVICE_CATEGORY.MEDIA_CODEC,
    data: encode_sbc_codec_capability(capabilities),
  }])
export const is_a2dp_device = (record) => {
  if (record === null || typeof record !== 'object') return false
  const uuids = Array.isArray(record.uuids) ? record.uuids : []
  return uuids.some((uuid) => {
    const normalized = normalize_uuid(uuid)
    return normalized === SDP_UUID.A2DP || normalized === SDP_UUID.AUDIO_SOURCE || normalized === SDP_UUID.AUDIO_SINK
  })
}
const make_channel = async (
  { channel_factory, native, address, address_type, psm, purpose, role, now, timeout_ms, wait, security_level },
) => {
  if (typeof channel_factory === 'function') {
    const provided = await attempt(() => channel_factory({ address, address_type, psm, purpose, role }))
    if (provided instanceof Error) return provided
    if (provided !== null && provided !== undefined) return provided
  }
  if (native === null || native === undefined) return new Error('a2dp: native backend is unavailable')
  const fd = await open_native_l2cap({ native, address, address_type, psm, security_level })
  if (fd instanceof Error) return fd
  return create_native_l2cap_channel({ native, fd, now, timeout_ms, wait })
}
export const create_a2dp_acceptor = ({ seps = null, now = Date.now, send = null, on_configure = null } = {}) => {
  const default_seps = seps ??
    [{ seid: 0x01, type: SEP_TYPE.SINK, media_type: MEDIA_TYPE.AUDIO, capabilities: local_a2dp_capabilities() }, {
      seid: 0x02,
      type: SEP_TYPE.SOURCE,
      media_type: MEDIA_TYPE.AUDIO,
      capabilities: local_a2dp_capabilities(),
    }]
  return create_avdtp_acceptor({ seps: default_seps, now, send, on_configure })
}
export const create_a2dp_host = (
  {
    native = null,
    sound = null,
    media = null,
    now = Date.now,
    timeout_ms = 5000,
    wait = null,
    security_level = DXBT.SECURITY_MEDIUM,
    sbc_backend = 'own',
    sbc_load = undefined,
    sbc_library = undefined,
    channel_factory = null,
    stream_channel_factory = null,
    max_packet_bytes = 672,
    local_capabilities = DEFAULT_SBC_CAPABILITIES,
    on_transport = null,
    id_base = 0,
  } = {},
) => {
  const connections = new Map()
  let next_id = id_base
  const open_client_channel = (options) =>
    make_channel({
      channel_factory: options.purpose === 'stream' ? (stream_channel_factory ?? channel_factory) : channel_factory,
      native,
      address: options.address,
      address_type: options.address_type ?? 0,
      psm: AVDTP_PSM,
      purpose: options.purpose,
      role: options.role,
      now,
      timeout_ms,
      wait,
      security_level,
    })
  const await_result = async (promise, client, pause = wait) => {
    if (client === null || typeof client.tick !== 'function') return promise
    let settled = false
    let value = null
    promise.then((result) => {
      settled = true
      value = result
    })
    const deadline = Date.now() + Math.max(50, timeout_ms)
    const wait_fn = typeof pause === 'function' ? pause : () => null
    while (!settled && Date.now() < deadline) {
      await Promise.resolve()
      if (settled) break
      await client.tick(now())
      if (settled) break
      if (client.pending() === 0) {
        await Promise.resolve()
        break
      }
      await wait_fn(Math.max(1, deadline - Date.now()))
    }
    if (!settled) {
      await client.tick(now() + timeout_ms)
      await Promise.resolve()
    }
    return settled ? value : (value ?? promise)
  }
  const connect = async (input = {}) => {
    const address = normalize_address(input.address)
    if (!/^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/i.test(address)) return new Error('a2dp: invalid device address')
    const role = input.role === 'sink' ? 'sink' : 'source'
    if (connections.has(address)) return connections.get(address)
    const codec = await create_sbc_codec({
      backend: sbc_backend,
      library: sbc_library ?? undefined,
      load: sbc_load ?? undefined,
    })
    if (!is_sbc_available(codec)) return codec.error ?? new Error('a2dp: SBC codec is unavailable')
    const bridge = create_sound_bridge({ sound })
    if (!bridge.available()) {
      const error = new Error('a2dp: no sound server available')
      error.code = DXBT.UNSUPPORTED
      error.name = 'NoSound'
      return error
    }
    const channel = await open_client_channel({
      address,
      address_type: input.address_type ?? 0,
      role,
      purpose: 'signaling',
    })
    if (channel instanceof Error) return channel
    const pause = typeof wait === 'function' ? wait : channel_wait(channel)
    const client = create_avdtp_client({ channel, now, timeout_ms, wait: pause })
    const fail = async (error) => {
      await attempt(() => client.close()).catch(noop)
      return error
    }
    let stream_channel = null
    try {
      const seps = await await_result(client.discover(), client, pause)
      if (seps instanceof Error) return fail(seps)
      const wanted = remote_sep_type(role)
      const remote = seps.find((sep) => sep.type === wanted && sep.media_type === MEDIA_TYPE.AUDIO)
      if (remote === undefined) {
        return fail(new Error(`a2dp: no remote ${wanted === SEP_TYPE.SINK ? 'sink' : 'source'} SEP`))
      }
      const remote_caps = await await_result(client.get_capabilities(remote.seid, { all: true }), client, pause)
      if (remote_caps instanceof Error) return fail(remote_caps)
      const codec_entry = find_capability(remote_caps, SERVICE_CATEGORY.MEDIA_CODEC)
      if (codec_entry === null) return fail(new Error('a2dp: remote codec capability missing'))
      const remote_sbc = parse_sbc_codec_capability(codec_entry.data)
      if (remote_sbc instanceof Error) return fail(remote_sbc)
      const max_frame = Math.max(16, Number(max_packet_bytes) - 12)
      const config = negotiate_sbc(local_capabilities, remote_sbc, { max_frame_bytes: max_frame })
      if (config instanceof Error) return fail(config)
      const chosen = configured_capabilities(config)
      if (chosen instanceof Error) return fail(chosen)
      const local_seid = input.local_seid ?? 0x01
      const configured = await await_result(
        client.set_configuration({ acp_seid: remote.seid, int_seid: local_seid, capabilities: chosen }),
        client,
        pause,
      )
      if (configured instanceof Error) return fail(configured)
      stream_channel = await open_client_channel({
        address,
        address_type: input.address_type ?? 0,
        role,
        purpose: 'stream',
      })
      if (stream_channel instanceof Error) return fail(stream_channel)
      const opened = await await_result(client.open(remote.seid), client, pause)
      if (opened instanceof Error) return fail(opened)
      const started = await await_result(client.start(remote.seid), client, pause)
      if (started instanceof Error) return fail(started)
      const endpoint = await create_sound_endpoint({
        sound,
        role,
        rate: config.sampling_frequency,
        channels: channels_of(config),
        device: address,
        id: next_id++,
        ringBytes: input.ringBytes ?? 16384,
        properties: { 'bluetooth.codec': 'SBC', 'bluetooth.device': address, 'bluetooth.transport': 'a2dp' },
      })
      if (endpoint instanceof Error) return fail(endpoint)
      const rtp = create_rtp_sbc_stream({ config, ssrc: input.ssrc ?? 1 })
      if (rtp instanceof Error) return fail(rtp)
      const thread = create_media_thread({
        role,
        endpoint,
        config,
        rtp,
        channel: stream_channel,
        now,
        wake_fd: input.wake_fd ?? null,
        id: endpoint.id,
      })
      if (thread instanceof Error) return fail(thread)
      let transport = null
      const connection = {
        address,
        role,
        seid: remote.seid,
        int_seid: local_seid,
        config,
        codec,
        client,
        channel,
        stream_channel,
        endpoint,
        rtp,
        media: thread,
        transport: null,
        connected_at: now(),
        state: STREAM_STATE.STREAMING,
        suspend: async () => {
          const result = await await_result(client.suspend(remote.seid), client, pause)
          if (result instanceof Error) return result
          thread.suspend()
          connection.state = STREAM_STATE.OPEN
          if (media !== null && typeof media.set_transport_state === 'function') {
            media.set_transport_state(address, 'idle')
          }
          return null
        },
        resume: async () => {
          const result = await await_result(client.start(remote.seid), client, pause)
          if (result instanceof Error) {
            return result
          }
          thread.resume()
          connection.state = STREAM_STATE.STREAMING
          if (media !== null && typeof media.set_transport_state === 'function') {
            media.set_transport_state(address, 'active')
          }
          return null
        },
        set_volume: async (volume) => {
          if (transport !== null) {
            const result = transport.set_volume(volume)
            if (result instanceof Error) return result
          }
          return thread.set_volume(volume)
        },
        close: async () => {
          await attempt(() => client.close_stream(remote.seid)).catch(noop)
          await attempt(() => client.close()).catch(noop)
          await attempt(() => thread.close()).catch(noop)
          if (stream_channel !== null && typeof stream_channel.close === 'function') {
            await attempt(() => stream_channel.close()).catch(noop)
          }
          await release_sound_endpoint(endpoint)
          connections.delete(address)
          if (media !== null && typeof media.remove_transport === 'function') media.remove_transport(address)
          return null
        },
      }
      if (media !== null && typeof media.create_transport === 'function') {
        const adapter_path = media.path ?? '/org/bluez/hci0'
        const device = input.device_path ?? device_path(adapter_path, address)
        const endpoint_path = input.endpoint_path ?? ''
        const acquire_fd = Number.isInteger(input.acquire_fd)
          ? input.acquire_fd
          : (Number.isInteger(stream_channel?.fd) ? stream_channel.fd : endpoint.record.ringFd)
        const configuration = new Map([
          ['SamplingFrequency', { signature: 'u', value: config.sampling_frequency }],
          ['ChannelMode', { signature: 's', value: config.channel_mode }],
          ['BlockLength', { signature: 'u', value: config.blocks }],
          ['Subbands', { signature: 'u', value: config.subbands }],
          ['AllocationMethod', { signature: 's', value: config.allocation }],
          ['Bitpool', { signature: 'u', value: config.bitpool }],
        ])
        transport = media.create_transport({
          address,
          device_path: device,
          endpoint_path,
          endpoint: endpoint_path,
          uuid: role === 'source' ? SDP_UUID.AUDIO_SOURCE : SDP_UUID.AUDIO_SINK,
          codec: 0,
          configuration,
          state: 'active',
          volume: input.volume ?? 0,
          acquire: async () => ({ fd: acquire_fd, volume: transport?.volume ?? 0 }),
          release: async () => null,
          on_volume: (volume) => {
            attempt(() => thread.set_volume(volume)).catch(noop)
          },
        })
        if (transport instanceof Error) {
          await attempt(() => thread.close()).catch(noop)
          await release_sound_endpoint(endpoint)
          return fail(transport)
        }
        connection.transport = transport
      }
      connections.set(address, connection)
      thread.start()
      if (typeof on_transport === 'function') {
        const created = await attempt(() => on_transport(connection))
        if (created instanceof Error) {
          await connection.close()
          return created
        }
      }
      return connection
    } catch (error) {
      if (stream_channel !== null && typeof stream_channel.close === 'function') {
        await attempt(() => stream_channel.close()).catch(noop)
      }
      return fail(error)
    }
  }
  const disconnect = async (address) => {
    const normalized = normalize_address(address)
    const connection = connections.get(normalized)
    if (connection === undefined) return null
    return connection.close()
  }
  const disconnect_all = async () => {
    const list = [...connections.values()]
    for (const connection of list) await connection.close()
    return null
  }
  const poll = async () => {
    for (const connection of [...connections.values()]) {
      await attempt(() => connection.media.pump())
    }
    return null
  }
  return {
    connect,
    disconnect,
    disconnect_all,
    poll,
    connections: () => new Map(connections),
    connection: (address) => connections.get(normalize_address(address)) ?? null,
    state: (address) => connections.get(normalize_address(address))?.state ?? STREAM_STATE.IDLE,
  }
}
