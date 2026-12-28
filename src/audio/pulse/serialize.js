import {
  COMMAND_ERROR,
  COMMAND_OVERFLOW,
  COMMAND_REPLY,
  COMMAND_REQUEST,
  COMMAND_STARTED,
  COMMAND_UNDERFLOW,
  ENCODING_PCM,
  INVALID_INDEX,
  SAMPLE_FLOAT32LE,
  SAMPLE_S16LE,
  SAMPLE_S24_32LE,
  SAMPLE_S32LE,
} from './constants.js'
import { create_proplist, plist_get_string } from './proplist.js'
import { create_writer } from './tagstruct.js'
const SAMPLE_NAMES = Object.freeze({
  [SAMPLE_S16LE]: 's16le',
  [SAMPLE_S24_32LE]: 's24-32le',
  [SAMPLE_S32LE]: 's32le',
  [SAMPLE_FLOAT32LE]: 'float32le',
})
const reply = (tag, build) => {
  const writer = create_writer()
  writer.u32(COMMAND_REPLY)
  writer.u32(tag)
  build(writer)
  return writer.bytes()
}
const single_reply = (tag, item, version, put) => reply(tag, (writer) => put(writer, item, version))
const list_reply = (tag, items, version, put) =>
  reply(tag, (writer) => {
    for (const item of items) put(writer, item, version)
  })
export const timeval_of = (ms) => {
  const total = Math.max(0, Math.round((Number.isFinite(ms) ? ms : 0) * 1000))
  return { sec: Math.floor(total / 1_000_000), usec: total % 1_000_000 }
}
export const error_reply = (tag, code) => {
  const writer = create_writer()
  writer.u32(COMMAND_ERROR)
  writer.u32(tag)
  writer.u32(code)
  return writer.bytes()
}
export const simple_ack = (tag) => reply(tag, () => {})
export const lookup_reply = (tag, index) => reply(tag, (writer) => writer.u32(index))
export const module_id_reply = lookup_reply
export const client_name_reply = (tag, version, client_index) =>
  reply(tag, (writer) => {
    if (version >= 13) writer.u32(client_index)
  })
export const pcm_format_info = (spec) => ({
  encoding: ENCODING_PCM,
  proplist: create_proplist([['format.sample_format', SAMPLE_NAMES[spec.format] ?? 's16le'], [
    'format.rate',
    String(spec.rate),
  ], ['format.channels', String(spec.channels)]]),
})
const put_format_info = (writer, spec) => writer.format_info(pcm_format_info(spec))
const put_proplist = (writer, proplist) => writer.proplist(proplist ?? new Map())
const media_name = (stream) => plist_get_string(stream.proplist, 'media.name')
export const server_info_reply = (tag, server, version) =>
  reply(tag, (writer) => {
    writer.string(server.name)
    writer.string(server.version)
    writer.string(server.user)
    writer.string(server.host)
    writer.sample_spec(server.default_sample_spec)
    writer.string(server.default_sink)
    writer.string(server.default_source)
    writer.u32(server.cookie)
    if (version >= 15) writer.channel_map(server.default_channel_map)
  })
export const stat_reply = (tag, stat = {}) =>
  reply(tag, (writer) => {
    for (const key of ['allocated', 'allocated_size', 'accumulated', 'accumulated_size', 'scache_size']) {
      writer.u32(stat[key] ?? 0)
    }
  })
const client_name_of = (client) => plist_get_string(client.proplist, 'application.name')
const put_client = (writer, client, version) => {
  writer.u32(client.index)
  writer.string(client_name_of(client))
  writer.u32(client.module)
  writer.string(client.driver)
  if (version >= 13) put_proplist(writer, client.proplist)
}
export const client_info_reply = (tag, client, version) => single_reply(tag, client, version, put_client)
export const client_info_list_reply = (tag, clients, version) => list_reply(tag, clients, version, put_client)
const put_module = (writer, module, version) => {
  writer.u32(module.index)
  writer.string(module.name)
  writer.string(module.argument)
  writer.u32(module.n_used)
  if (version < 15) writer.boolean(false)
  if (version >= 15) put_proplist(writer, module.proplist)
}
export const module_info_reply = (tag, module, version) => single_reply(tag, module, version, put_module)
export const module_info_list_reply = (tag, modules, version) => list_reply(tag, modules, version, put_module)
const put_ports = (writer, endpoint, version) => {
  const ports = endpoint.ports ?? []
  writer.u32(ports.length)
  for (const port of ports) {
    writer.string(port.name ?? '')
    writer.string(port.description ?? '')
    writer.u32(port.priority ?? 0)
    if (version >= 24) {
      writer.u32(port.available ?? 2)
      if (version >= 34) {
        writer.string(port.availability_group ?? null)
        writer.u32(port.type ?? 0)
      }
    }
  }
  writer.string(endpoint.active_port ?? null)
}
const put_endpoint_info = (writer, endpoint, version) => {
  writer.u32(endpoint.index)
  writer.string(endpoint.name)
  writer.string(endpoint.description)
  writer.sample_spec(endpoint.sample_spec)
  writer.channel_map(endpoint.channel_map)
  writer.u32(endpoint.module)
  writer.cvolume(endpoint.volume)
  writer.boolean(endpoint.mute === true)
  const is_sink = endpoint.kind === 'sink'
  writer.u32(is_sink ? endpoint.monitor_source : endpoint.monitor_of)
  writer.string(is_sink ? endpoint.monitor_source_name : endpoint.monitor_of_name)
  writer.usec(endpoint.latency)
  writer.string(endpoint.driver)
  writer.u32(endpoint.flags ?? 0)
  if (version >= 13) {
    put_proplist(writer, endpoint.proplist)
    writer.usec(endpoint.requested_latency ?? 0)
  }
  if (version >= 15) {
    writer.volume(endpoint.base_volume)
    writer.u32(endpoint.state)
    writer.u32(endpoint.n_volume_steps)
    writer.u32(endpoint.card)
  }
  if (version >= 16) put_ports(writer, endpoint, version)
  if (version >= (is_sink ? 21 : 22)) {
    writer.u8(1)
    put_format_info(writer, endpoint.sample_spec)
  }
}
export const sink_info_reply = (tag, sink, version) => single_reply(tag, sink, version, put_endpoint_info)
export const sink_info_list_reply = (tag, sinks, version) => list_reply(tag, sinks, version, put_endpoint_info)
export const source_info_reply = (tag, source, version) => single_reply(tag, source, version, put_endpoint_info)
export const source_info_list_reply = (tag, sources, version) => list_reply(tag, sources, version, put_endpoint_info)
const put_stream_common = (writer, stream, version, peer_field) => {
  writer.u32(stream.index)
  writer.string(media_name(stream))
  writer.u32(stream.module ?? 0xffffffff)
  writer.u32(stream.client ?? 0xffffffff)
  writer.u32(stream[peer_field])
  writer.sample_spec(stream.sample_spec)
  writer.channel_map(stream.channel_map)
}
const put_sink_input = (writer, stream, version) => {
  put_stream_common(writer, stream, version, 'sink')
  writer.cvolume(stream.cvolume)
  writer.usec(stream.latency ?? 0)
  writer.usec(stream.sink_latency ?? 0)
  writer.string(stream.resample_method ?? 'auto')
  writer.string(stream.driver ?? 'dominux-audio')
  if (version >= 11) writer.boolean(stream.mute === true)
  if (version >= 13) put_proplist(writer, stream.proplist)
  if (version >= 19) writer.boolean(stream.corked === true)
  if (version >= 20) {
    writer.boolean(stream.has_volume !== false)
    writer.boolean(stream.volume_writable !== false)
  }
  if (version >= 21) put_format_info(writer, stream.sample_spec)
}
export const sink_input_info_reply = (tag, stream, version) => single_reply(tag, stream, version, put_sink_input)
export const sink_input_info_list_reply = (tag, streams, version) => list_reply(tag, streams, version, put_sink_input)
const put_source_output = (writer, stream, version) => {
  put_stream_common(writer, stream, version, 'source')
  writer.usec(stream.latency ?? 0)
  writer.usec(stream.source_latency ?? 0)
  writer.string(stream.resample_method ?? 'auto')
  writer.string(stream.driver ?? 'dominux-audio')
  if (version >= 13) put_proplist(writer, stream.proplist)
  if (version >= 19) writer.boolean(stream.corked === true)
  if (version >= 22) {
    writer.cvolume(stream.cvolume)
    writer.boolean(stream.mute === true)
    writer.boolean(stream.has_volume !== false)
    writer.boolean(stream.volume_writable !== false)
    put_format_info(writer, stream.sample_spec)
  }
}
export const source_output_info_reply = (tag, stream, version) => single_reply(tag, stream, version, put_source_output)
export const source_output_info_list_reply = (tag, streams, version) =>
  list_reply(tag, streams, version, put_source_output)
export const create_playback_reply = (tag, result, version) =>
  reply(tag, (writer) => {
    writer.u32(result.stream_index)
    writer.u32(result.sink_input_index)
    writer.u32(result.missing)
    if (version >= 9) {
      for (const key of ['maxlength', 'tlength', 'prebuf', 'minreq']) writer.u32(result.buffer_attr[key])
    }
    if (version >= 12) {
      writer.sample_spec(result.sample_spec)
      writer.channel_map(result.channel_map)
      writer.u32(result.sink_index)
      writer.string(result.sink_name)
      writer.boolean(result.sink_suspended === true)
    }
    if (version >= 13) writer.usec(result.configured_latency ?? 0)
    if (version >= 21) put_format_info(writer, result.sample_spec)
  })
export const create_record_reply = (tag, result, version) =>
  reply(tag, (writer) => {
    writer.u32(result.stream_index)
    writer.u32(result.source_output_index)
    if (version >= 9) writer.u32(result.buffer_attr.maxlength)
    if (version >= 9) writer.u32(result.buffer_attr.fragsize)
    if (version >= 12) {
      writer.sample_spec(result.sample_spec)
      writer.channel_map(result.channel_map)
      writer.u32(result.source_index)
      writer.string(result.source_name)
      writer.boolean(result.source_suspended === true)
    }
    if (version >= 13) writer.usec(result.configured_latency ?? 0)
    if (version >= 22) put_format_info(writer, result.sample_spec)
  })
const put_latency_tail = (writer, result, tv, now_tv) => {
  writer.timeval(tv)
  writer.timeval(now_tv)
  writer.s64(result.write_index ?? 0)
  writer.s64(result.read_index ?? 0)
}
export const playback_latency_reply = (tag, result, version, tv, now_tv) =>
  reply(tag, (writer) => {
    writer.usec(result.latency ?? 0)
    writer.usec(result.sink_latency ?? 0)
    writer.boolean(result.playing === true)
    put_latency_tail(writer, result, tv, now_tv)
    if (version >= 13) {
      writer.u64(result.underrun_for ?? 0)
      writer.u64(result.playing_for ?? 0)
    }
  })
export const record_latency_reply = (tag, result, tv, now_tv) =>
  reply(tag, (writer) => {
    writer.usec(result.monitor_latency ?? 0)
    writer.usec(result.source_latency ?? 0)
    writer.boolean(result.running === true)
    put_latency_tail(writer, result, tv, now_tv)
  })
const stream_payload = (command, stream_index, extra = () => {}) => {
  const writer = create_writer()
  writer.u32(command)
  writer.u32(INVALID_INDEX)
  writer.u32(stream_index)
  extra(writer)
  return writer.bytes()
}
export const started_payload = (stream_index) => stream_payload(COMMAND_STARTED, stream_index)
export const request_payload = (stream_index, missing) =>
  stream_payload(COMMAND_REQUEST, stream_index, (writer) => writer.u32(missing))
export const underflow_payload = (stream_index, offset, version) =>
  stream_payload(COMMAND_UNDERFLOW, stream_index, (writer) => {
    if (version >= 23) writer.s64(offset)
  })
export const overflow_payload = (stream_index) => stream_payload(COMMAND_OVERFLOW, stream_index)
export const playback_buffer_attr_reply = (tag, attr, latency, version) =>
  reply(tag, (writer) => {
    for (const key of ['maxlength', 'tlength', 'prebuf', 'minreq']) writer.u32(attr[key])
    if (version >= 13) writer.usec(latency)
  })
export const record_buffer_attr_reply = (tag, attr, latency, version) =>
  reply(tag, (writer) => {
    writer.u32(attr.maxlength)
    writer.u32(attr.fragsize)
    if (version >= 13) writer.usec(latency)
  })
const count_of = (entries) => (Array.isArray(entries) ? entries.length : 0)
const PULSE_DIRECTION_OUTPUT = 1, PULSE_DIRECTION_INPUT = 2
const pulse_direction = (direction) => {
  if (typeof direction === 'string') {
    return /^(output|out|playback)$/i.test(direction) ? PULSE_DIRECTION_OUTPUT : PULSE_DIRECTION_INPUT
  }
  return Number(direction) === 1 ? PULSE_DIRECTION_OUTPUT : PULSE_DIRECTION_INPUT
}
const put_card_profile = (writer, profile, version) => {
  writer.string(profile.name ?? '')
  writer.string(profile.description ?? '')
  writer.u32(count_of(profile.sinks))
  writer.u32(count_of(profile.sources))
  writer.u32(profile.priority ?? 0)
  if (version >= 29) writer.u32(profile.available === 1 ? 0 : 1)
}
const put_card_port = (writer, port, version) => {
  writer.string(port.name ?? '')
  writer.string(port.description ?? '')
  writer.u32(port.priority ?? 0)
  writer.u32(port.available ?? 2)
  writer.u8(pulse_direction(port.direction))
  writer.proplist(port.proplist ?? new Map())
  const profiles = Array.isArray(port.profiles) ? port.profiles : []
  writer.u32(profiles.length)
  for (const entry of profiles) writer.string(typeof entry === 'string' ? entry : entry.name ?? '')
  if (version >= 27) writer.s64(port.latency_offset ?? 0)
  if (version >= 34) {
    writer.string(port.availability_group ?? null)
    writer.u32(port.type ?? 0)
  }
}
const put_card_info = (writer, card, version) => {
  writer.u32(card.index)
  writer.string(card.name ?? '')
  writer.u32(card.module ?? INVALID_INDEX)
  writer.string(card.driver ?? 'dominux-audio')
  const profiles = Array.isArray(card.profiles) ? card.profiles : []
  writer.u32(profiles.length)
  for (const profile of profiles) put_card_profile(writer, profile, version)
  const active = profiles.find((entry) => entry.index === card.active_profile) ?? profiles[0] ?? null
  writer.string(active?.name ?? '')
  writer.proplist(card.proplist ?? new Map())
  if (version < 26) return
  const ports = Array.isArray(card.ports) ? card.ports : []
  writer.u32(ports.length)
  for (const port of ports) put_card_port(writer, port, version)
}
export const card_info_reply = (tag, card, version) => single_reply(tag, card, version, put_card_info)
export const card_info_list_reply = (tag, cards, version) => list_reply(tag, cards, version, put_card_info)
