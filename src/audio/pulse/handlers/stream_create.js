import {
  ERROR_INVALID,
  ERROR_NOENTITY,
  INVALID_INDEX,
  SUBSCRIPTION_EVENT_NEW,
  SUBSCRIPTION_EVENT_SINK_INPUT,
  SUBSCRIPTION_EVENT_SOURCE_OUTPUT,
  VOLUME_NORM,
} from '../constants.js'
import { command_error, command_error_of, protocol_error, reply_result } from '../request.js'
import { create_playback_reply, create_record_reply } from '../serialize.js'
import { parse_create_playback, parse_create_record } from '../stream_request.js'
import { configured_latency, period_frames_for, playback_attr, record_attr } from '../stream.js'
import { cvolume_to_linear, uniform_cvolume } from '../sample.js'
import { plist_get_string } from '../proplist.js'
import { emit_facility } from '../../service/events.js'
import { note_activity, resume_endpoint } from '../../service/idle.js'
import { restore_stream_defaults } from '../../persistence.js'
import {
  add_sink_input,
  add_source_output,
  client_name,
  default_sink,
  default_source,
  find_sink,
  find_sink_by_name,
  find_sink_input,
  find_source,
  find_source_by_name,
} from '../../service/state.js'
import { clone_map, clone_spec } from '../../engine_model.js'
import {
  allocate_channel,
  apply_engine,
  frame_size_of,
  mark_dirty,
  proplist_of,
  validate_stream_request,
} from './stream_common.js'
const resolve_endpoint = (state, kind, index, name) => {
  const find = kind === 'sink' ? find_sink : find_source
  const find_name = kind === 'sink' ? find_sink_by_name : find_source_by_name
  const find_default = kind === 'sink' ? default_sink : default_source
  if (index !== INVALID_INDEX) {
    if (name !== null) return command_error(ERROR_INVALID)
    const record = find(state, index)
    return record === null ? command_error(ERROR_NOENTITY) : record
  }
  const record = name !== null ? find_name(state, name) : find_default(state)
  return record === null ? command_error(ERROR_NOENTITY) : record
}
const stream_properties = (request, client) => {
  const proplist = proplist_of(request.proplist, request.name)
  return {
    proplist,
    app: client_name(client) ?? plist_get_string(proplist, 'application.name') ?? '',
    media: plist_get_string(proplist, 'media.name') ?? '',
  }
}
const create_engine_stream = async (context, request, direction, target, attr, frame_size, latency, volume) => {
  const properties = stream_properties(request, context.client)
  const result = await apply_engine(
    context,
    () =>
      context.engine.stream_create({
        direction,
        format: request.sample_spec.format,
        rate: request.sample_spec.rate,
        channels: request.sample_spec.channels,
        ring_frames: Math.max(1, Math.ceil(attr.maxlength / frame_size)),
        corked: request.corked === true,
        name: request.name ?? `${direction}-stream`,
        media: properties.media,
        app: properties.app,
        client: context.client.index,
        target: target.name,
        volume: cvolume_to_linear(volume),
        mute: request.muted === true,
        latency,
      }),
  )
  if (result.error) return { error: result.error }
  const value = result.value
  if (value === null || value === undefined || !Number.isInteger(value.id)) {
    return { error: new Error('audio: engine returned an invalid stream') }
  }
  return { value, properties }
}
const common_fields = (context, request, created, channel, attr, frame_size, latency, volume) => ({
  client: context.client.index,
  channel,
  engine_id: created.value.id,
  sample_spec: clone_spec(request.sample_spec),
  channel_map: clone_map(request.channel_map),
  frame_size,
  cvolume: { channels: volume.channels, values: [...volume.values] },
  mute: request.muted === true,
  muted: request.muted === true,
  muted_set: request.muted_set === true,
  corked: request.corked === true,
  proplist: created.properties.proplist,
  module: INVALID_INDEX,
  driver: 'dominux-audio',
  resample_method: 'auto',
  has_volume: true,
  volume_writable: true,
  buffer_attr: attr,
  latency,
  state: request.corked === true ? 1 : 0,
})
const playback_record_fields = (context, request, created, sink, channel, attr, frame_size, latency) => ({
  ...common_fields(context, request, created, channel, attr, frame_size, latency, request.volume),
  direction: 'playback',
  volume_set: request.volume_set !== false,
  sink: sink.index,
  target_name: sink.name,
  sink_latency: latency,
  started: false,
  force_start: false,
  request_sent: false,
  request_credit: attr.tlength,
  drain_pending: false,
  drain_tag: null,
  write_index: 0,
  read_index: 0,
  underrun_for: 0,
  playing_for: 0,
})
const record_output_fields = (
  context,
  request,
  created,
  source,
  channel,
  attr,
  frame_size,
  latency,
  volume,
  version,
) => ({
  ...common_fields(context, request, created, channel, attr, frame_size, latency, volume),
  direction: 'record',
  volume_set: version >= 22 ? request.volume_set === true : false,
  source: source.index,
  source_name: source.name,
  direct_on_input: request.direct_on_input,
  source_latency: latency,
  write_index: 0,
  read_index: 0,
  next_pull_ms: 0,
})
export const create_playback_stream = async (context, reader, tag) => {
  const version = context.session.version
  const parsed = parse_create_playback(reader, version)
  if (!parsed.ok) return protocol_error()
  const request = parsed.request
  const sink = resolve_endpoint(context.state, 'sink', request.sink_index, request.sink_name)
  if (sink.ok === false) return sink
  if (validate_stream_request(request, request.volume) !== null) return command_error(ERROR_INVALID)
  const frame_size = frame_size_of(request.sample_spec)
  const attr = playback_attr(request, request.sample_spec, frame_size, context.config)
  const latency = configured_latency(request.sample_spec, period_frames_for(context.config))
  await resume_endpoint(context.service, sink, 'sink', context.now_ms)
  const created = await create_engine_stream(
    context,
    request,
    'playback',
    sink,
    attr,
    frame_size,
    latency,
    request.volume,
  )
  if (created.error) return command_error_of(created.error)
  const channel = allocate_channel(context, 'playback')
  const record = add_sink_input(
    context.state,
    playback_record_fields(context, request, created, sink, channel, attr, frame_size, latency),
  )
  await restore_stream_defaults(context.service, record)
  await note_activity(context.service, sink.name, context.now_ms)
  mark_dirty(context)
  emit_facility(context.state, SUBSCRIPTION_EVENT_SINK_INPUT, SUBSCRIPTION_EVENT_NEW, record.index)
  return reply_result(
    create_playback_reply(tag, {
      stream_index: channel,
      sink_input_index: record.index,
      missing: attr.tlength,
      buffer_attr: attr,
      sample_spec: record.sample_spec,
      channel_map: record.channel_map,
      sink_index: sink.index,
      sink_name: sink.name,
      sink_suspended: sink.state === 2,
      configured_latency: latency,
    }, version),
  )
}
export const create_record_stream = async (context, reader, tag) => {
  const version = context.session.version
  const parsed = parse_create_record(reader, version)
  if (!parsed.ok) return protocol_error()
  const request = parsed.request
  const source = resolve_endpoint(context.state, 'source', request.source_index, request.source_name)
  if (source.ok === false) return source
  const volume = request.volume ?? uniform_cvolume(request.sample_spec.channels, VOLUME_NORM)
  if (validate_stream_request(request, version >= 22 ? volume : null) !== null) return command_error(ERROR_INVALID)
  if (request.direct_on_input !== INVALID_INDEX && find_sink_input(context.state, request.direct_on_input) === null) {
    return command_error(ERROR_NOENTITY)
  }
  const frame_size = frame_size_of(request.sample_spec)
  const attr = record_attr(request, request.sample_spec, frame_size, context.config)
  const latency = configured_latency(request.sample_spec, period_frames_for(context.config))
  await resume_endpoint(context.service, source, 'source', context.now_ms)
  const created = await create_engine_stream(context, request, 'record', source, attr, frame_size, latency, volume)
  if (created.error) return command_error_of(created.error)
  const channel = allocate_channel(context, 'record')
  const record = add_source_output(
    context.state,
    record_output_fields(context, request, created, source, channel, attr, frame_size, latency, volume, version),
  )
  await restore_stream_defaults(context.service, record)
  await note_activity(context.service, source.name, context.now_ms)
  mark_dirty(context)
  emit_facility(context.state, SUBSCRIPTION_EVENT_SOURCE_OUTPUT, SUBSCRIPTION_EVENT_NEW, record.index)
  return reply_result(
    create_record_reply(tag, {
      stream_index: channel,
      source_output_index: record.index,
      buffer_attr: attr,
      sample_spec: record.sample_spec,
      channel_map: record.channel_map,
      source_index: source.index,
      source_name: source.name,
      source_suspended: source.state === 2,
      configured_latency: latency,
    }, version),
  )
}
