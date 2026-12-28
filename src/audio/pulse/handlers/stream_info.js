// stream_info handlers — stream introspection, per-stream volume/mute and buffers.

import {
  ERROR_INVALID,
  ERROR_NOENTITY,
  SUBSCRIPTION_EVENT_CHANGE,
  SUBSCRIPTION_EVENT_REMOVE,
  SUBSCRIPTION_EVENT_SINK_INPUT,
  SUBSCRIPTION_EVENT_SOURCE_OUTPUT,
} from '../constants.js'
import {
  command_error,
  command_error_of,
  protocol_error,
  read_fields,
  read_request,
  reply_result,
} from '../request.js'
import {
  playback_buffer_attr_reply,
  record_buffer_attr_reply,
  simple_ack,
  sink_input_info_list_reply,
  sink_input_info_reply,
  source_output_info_list_reply,
  source_output_info_reply,
} from '../serialize.js'
import { configured_latency, period_frames_for, playback_attr, record_attr } from '../stream.js'
import { cvolume_to_linear } from '../sample.js'
import { expand_cvolume } from '../stream.js'
import { emit_facility } from '../../service/events.js'
import {
  find_sink_input,
  find_source_output,
  remove_sink_input,
  remove_source_output,
} from '../../service/state.js'
import {
  apply_engine,
  find_stream,
  find_stream_by_index,
  frame_size_of,
  mark_dirty,
} from './stream_common.js'

const facility_of = (direction) =>
  direction === 'playback' ? SUBSCRIPTION_EVENT_SINK_INPUT : SUBSCRIPTION_EVENT_SOURCE_OUTPUT

const find_or_entity = (context, direction, index) =>
  find_stream_by_index(context.state, direction, index)

export const get_sink_input_info = (context, reader, tag) => {
  const parsed = read_request(reader, ['u32'])
  if (!parsed.ok) return protocol_error()
  const record = find_sink_input(context.state, parsed.values[0])
  if (record === null) return command_error(ERROR_NOENTITY)
  return reply_result(sink_input_info_reply(tag, record, context.session.version))
}

export const get_sink_input_info_list = (context, reader, tag) => {
  const parsed = read_request(reader, [])
  if (!parsed.ok) return protocol_error()
  const records = [...context.state.sink_inputs.values()].sort((left, right) => left.index - right.index)
  return reply_result(sink_input_info_list_reply(tag, records, context.session.version))
}

export const get_source_output_info = (context, reader, tag) => {
  const parsed = read_request(reader, ['u32'])
  if (!parsed.ok) return protocol_error()
  const record = find_source_output(context.state, parsed.values[0])
  if (record === null) return command_error(ERROR_NOENTITY)
  return reply_result(source_output_info_reply(tag, record, context.session.version))
}

export const get_source_output_info_list = (context, reader, tag) => {
  const parsed = read_request(reader, [])
  if (!parsed.ok) return protocol_error()
  const records = [...context.state.source_outputs.values()].sort((left, right) => left.index - right.index)
  return reply_result(source_output_info_list_reply(tag, records, context.session.version))
}

const set_stream_volume = (direction) => async (context, reader, tag) => {
  const parsed = read_request(reader, ['u32', 'cvolume'])
  if (!parsed.ok) return protocol_error()
  const [index, cvolume] = parsed.values
  const record = find_or_entity(context, direction, index)
  if (record === null) return command_error(ERROR_NOENTITY)
  if (cvolume.channels !== 1 && cvolume.channels !== record.sample_spec.channels) {
    return command_error(ERROR_INVALID)
  }
  const expanded = expand_cvolume(cvolume, record.sample_spec.channels)
  if (expanded instanceof Error) return command_error(ERROR_INVALID)
  const result = await apply_engine(
    context,
    () => context.engine.stream_set_volume(record.engine_id, cvolume_to_linear(expanded), expanded.channels),
  )
  if (result.error) return command_error_of(result.error)
  record.cvolume = expanded
  mark_dirty(context)
  emit_facility(context.state, facility_of(direction), SUBSCRIPTION_EVENT_CHANGE, record.index)
  return reply_result(simple_ack(tag))
}

export const set_sink_input_volume = set_stream_volume('playback')
export const set_source_output_volume = set_stream_volume('record')

const set_stream_mute = (direction) => async (context, reader, tag) => {
  const parsed = read_request(reader, ['u32', 'boolean'])
  if (!parsed.ok) return protocol_error()
  const [index, mute] = parsed.values
  const record = find_or_entity(context, direction, index)
  if (record === null) return command_error(ERROR_NOENTITY)
  const result = await apply_engine(context, () => context.engine.stream_set_mute(record.engine_id, mute))
  if (result.error) return command_error_of(result.error)
  record.mute = mute === true
  mark_dirty(context)
  emit_facility(context.state, facility_of(direction), SUBSCRIPTION_EVENT_CHANGE, record.index)
  return reply_result(simple_ack(tag))
}

export const set_sink_input_mute = set_stream_mute('playback')
export const set_source_output_mute = set_stream_mute('record')

export const set_playback_stream_buffer_attr = async (context, reader, tag) => {
  const version = context.session.version
  const idx = read_fields(reader, ['u32'])
  if (!idx.ok) return protocol_error()
  const attr_fields = read_fields(reader, ['u32', 'u32', 'u32', 'u32'])
  if (!attr_fields.ok) return protocol_error()
  if (version >= 13 && !read_fields(reader, ['boolean']).ok) return protocol_error()
  if (version >= 14 && !read_fields(reader, ['boolean']).ok) return protocol_error()
  if (!reader.eof()) return protocol_error()
  const record = find_stream(context.state, context.client.index, 'playback', idx.values[0])
  if (record === null) return command_error(ERROR_NOENTITY)
  const [maxlength, tlength, prebuf, minreq] = attr_fields.values
  const frame_size = frame_size_of(record.sample_spec)
  const attr = playback_attr({ maxlength, tlength, prebuf, minreq }, record.sample_spec, frame_size, context.config)
  const latency = configured_latency(record.sample_spec, period_frames_for(context.config))
  const resized = await apply_engine(context, () =>
    typeof context.engine.stream_buffer_attr === 'function'
      ? context.engine.stream_buffer_attr(record.engine_id, attr)
      : null)
  if (resized.error) return command_error_of(resized.error)
  record.buffer_attr = attr
  if (Number.isInteger(attr.maxlength) && attr.maxlength > 0) record.capacity_bytes = attr.maxlength
  record.latency = latency
  record.sink_latency = latency
  mark_dirty(context)
  return reply_result(playback_buffer_attr_reply(tag, attr, latency, version))
}

export const set_record_stream_buffer_attr = async (context, reader, tag) => {
  const version = context.session.version
  const idx = read_fields(reader, ['u32'])
  if (!idx.ok) return protocol_error()
  const attr_fields = read_fields(reader, ['u32', 'u32'])
  if (!attr_fields.ok) return protocol_error()
  if (version >= 13 && !read_fields(reader, ['boolean']).ok) return protocol_error()
  if (version >= 14 && !read_fields(reader, ['boolean']).ok) return protocol_error()
  if (!reader.eof()) return protocol_error()
  const record = find_stream(context.state, context.client.index, 'record', idx.values[0])
  if (record === null) return command_error(ERROR_NOENTITY)
  const [maxlength, fragsize] = attr_fields.values
  const frame_size = frame_size_of(record.sample_spec)
  const attr = record_attr({ maxlength, fragsize }, record.sample_spec, frame_size, context.config)
  const latency = configured_latency(record.sample_spec, period_frames_for(context.config))
  const resized = await apply_engine(context, () =>
    typeof context.engine.stream_buffer_attr === 'function'
      ? context.engine.stream_buffer_attr(record.engine_id, attr)
      : null)
  if (resized.error) return command_error_of(resized.error)
  record.buffer_attr = attr
  record.latency = latency
  record.source_latency = latency
  mark_dirty(context)
  return reply_result(record_buffer_attr_reply(tag, attr, latency, version))
}

const kill_stream = (direction) => async (context, reader, tag) => {
  const parsed = read_request(reader, ['u32'])
  if (!parsed.ok) return protocol_error()
  const record = find_or_entity(context, direction, parsed.values[0])
  if (record === null) return command_error(ERROR_NOENTITY)
  const result = await apply_engine(context, () => context.engine.stream_destroy(record.engine_id))
  if (result.error) return command_error_of(result.error)
  if (direction === 'playback') remove_sink_input(context.state, record.index)
  else remove_source_output(context.state, record.index)
  emit_facility(context.state, facility_of(direction), SUBSCRIPTION_EVENT_REMOVE, record.index)
  return reply_result(simple_ack(tag))
}

export const kill_sink_input = kill_stream('playback')
export const kill_source_output = kill_stream('record')
