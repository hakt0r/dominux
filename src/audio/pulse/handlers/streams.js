// streams handlers — playback/record stream lifecycle, timing, naming and moves.

import {
  ERROR_INVALID,
  ERROR_NOENTITY,
  INVALID_INDEX,
  SUBSCRIPTION_EVENT_CHANGE,
  SUBSCRIPTION_EVENT_REMOVE,
  SUBSCRIPTION_EVENT_SINK_INPUT,
  SUBSCRIPTION_EVENT_SOURCE_OUTPUT,
} from '../constants.js'
import {
  command_error,
  command_error_of,
  pending_result,
  protocol_error,
  read_request,
  reply_result,
} from '../request.js'
import {
  playback_latency_reply,
  record_latency_reply,
  simple_ack,
  timeval_of,
} from '../serialize.js'
import { plist_set } from '../proplist.js'
import { emit_facility } from '../../service/events.js'
import { note_activity, resume_endpoint } from '../../service/idle.js'
import {
  find_sink,
  find_sink_by_name,
  find_source,
  find_source_by_name,
  remove_sink_input,
  remove_source_output,
} from '../../service/state.js'
import {
  apply_engine,
  find_stream,
  find_stream_by_index,
  mark_dirty,
} from './stream_common.js'

const facility_of = (direction) =>
  direction === 'playback' ? SUBSCRIPTION_EVENT_SINK_INPUT : SUBSCRIPTION_EVENT_SOURCE_OUTPUT

const delete_stream = (direction) => async (context, reader, tag) => {
  const parsed = read_request(reader, ['u32'])
  if (!parsed.ok) return protocol_error()
  const record = find_stream(context.state, context.client.index, direction, parsed.values[0])
  if (record === null) return command_error(ERROR_NOENTITY)
  const result = await apply_engine(context, () => context.engine.stream_destroy(record.engine_id))
  if (result.error) return command_error_of(result.error)
  if (direction === 'playback') remove_sink_input(context.state, record.index)
  else remove_source_output(context.state, record.index)
  mark_dirty(context)
  emit_facility(context.state, facility_of(direction), SUBSCRIPTION_EVENT_REMOVE, record.index)
  return reply_result(simple_ack(tag))
}

export const delete_playback_stream = delete_stream('playback')
export const delete_record_stream = delete_stream('record')

const cork_stream = (direction) => async (context, reader, tag) => {
  const parsed = read_request(reader, ['u32', 'boolean'])
  if (!parsed.ok) return protocol_error()
  const [channel, corked] = parsed.values
  if (direction === 'playback' && channel === INVALID_INDEX) return command_error(ERROR_INVALID)
  const record = find_stream(context.state, context.client.index, direction, channel)
  if (record === null) return command_error(ERROR_NOENTITY)
  const result = await apply_engine(context, () => context.engine.stream_cork(record.engine_id, corked))
  if (result.error) return command_error_of(result.error)
  record.corked = corked === true
  record.state = record.corked ? 1 : 0
  if (record.corked) record.started = false
  if (direction === 'record' && !record.corked) record.next_pull_ms = 0
  emit_facility(context.state, facility_of(direction), SUBSCRIPTION_EVENT_CHANGE, record.index)
  return reply_result(simple_ack(tag))
}

export const cork_playback_stream = cork_stream('playback')
export const cork_record_stream = cork_stream('record')

export const flush_playback_stream = async (context, reader, tag) => {
  const parsed = read_request(reader, ['u32'])
  if (!parsed.ok) return protocol_error()
  const record = find_stream(context.state, context.client.index, 'playback', parsed.values[0])
  if (record === null) return command_error(ERROR_NOENTITY)
  const result = await apply_engine(context, () => context.engine.stream_flush(record.engine_id))
  if (result.error) return command_error_of(result.error)
  record.started = false
  record.request_sent = false
  record.request_credit = 0
  record.drain_pending = false
  return reply_result(simple_ack(tag))
}

export const flush_record_stream = async (context, reader, tag) => {
  const parsed = read_request(reader, ['u32'])
  if (!parsed.ok) return protocol_error()
  const record = find_stream(context.state, context.client.index, 'record', parsed.values[0])
  if (record === null) return command_error(ERROR_NOENTITY)
  const result = await apply_engine(context, () => context.engine.stream_flush(record.engine_id))
  if (result.error) return command_error_of(result.error)
  record.write_index = 0
  record.read_index = 0
  record.next_pull_ms = 0
  return reply_result(simple_ack(tag))
}

const start_playback_stream = async (context, reader, tag) => {
  const parsed = read_request(reader, ['u32'])
  if (!parsed.ok) return protocol_error()
  const record = find_stream(context.state, context.client.index, 'playback', parsed.values[0])
  if (record === null) return command_error(ERROR_NOENTITY)
  const result = await apply_engine(context, () => context.engine.stream_start(record.engine_id))
  if (result.error) return command_error_of(result.error)
  record.force_start = true
  return reply_result(simple_ack(tag))
}

export const trigger_playback_stream = start_playback_stream
export const prebuf_playback_stream = start_playback_stream

export const drain_playback_stream = async (context, reader, tag) => {
  const parsed = read_request(reader, ['u32'])
  if (!parsed.ok) return protocol_error()
  const record = find_stream(context.state, context.client.index, 'playback', parsed.values[0])
  if (record === null) return command_error(ERROR_NOENTITY)
  const result = await apply_engine(context, () => context.engine.stream_drain(record.engine_id))
  if (result.error) return command_error_of(result.error)
  record.drain_pending = true
  record.drain_tag = tag
  return pending_result()
}

const query_latency = async (context, engine_id, fallback) => {
  const result = await apply_engine(context, () => context.engine.stream_latency(engine_id), fallback)
  if (result.error) return { error: result.error }
  return { value: Number.isInteger(result.value) ? result.value : fallback }
}

export const get_playback_latency = async (context, reader, tag) => {
  const parsed = read_request(reader, ['u32', 'timeval'])
  if (!parsed.ok) return protocol_error()
  const [channel, tv] = parsed.values
  const record = find_stream(context.state, context.client.index, 'playback', channel)
  if (record === null) return command_error(ERROR_NOENTITY)
  const latency = await query_latency(context, record.engine_id, record.latency ?? 0)
  if (latency.error) return command_error_of(latency.error)
  const reply = playback_latency_reply(tag, {
    latency: latency.value,
    sink_latency: record.sink_latency ?? 0,
    playing: record.started && !record.corked,
    write_index: record.write_index ?? 0,
    read_index: record.read_index ?? 0,
    underrun_for: record.underrun_for ?? 0,
    playing_for: record.playing_for ?? 0,
  }, context.session.version, tv, timeval_of(context.now_ms))
  return reply_result(reply)
}

export const get_record_latency = async (context, reader, tag) => {
  const parsed = read_request(reader, ['u32', 'timeval'])
  if (!parsed.ok) return protocol_error()
  const [channel, tv] = parsed.values
  const record = find_stream(context.state, context.client.index, 'record', channel)
  if (record === null) return command_error(ERROR_NOENTITY)
  const latency = await query_latency(context, record.engine_id, record.latency ?? 0)
  if (latency.error) return command_error_of(latency.error)
  const reply = record_latency_reply(tag, {
    monitor_latency: 0,
    source_latency: latency.value,
    running: !record.corked,
    write_index: record.write_index ?? 0,
    read_index: record.read_index ?? 0,
  }, tv, timeval_of(context.now_ms))
  return reply_result(reply)
}

const set_stream_name = (direction) => (context, reader, tag) => {
  const parsed = read_request(reader, ['u32', 'string'])
  if (!parsed.ok) return protocol_error()
  const [channel, name] = parsed.values
  if (name === null) return command_error(ERROR_INVALID)
  const record = find_stream(context.state, context.client.index, direction, channel)
  if (record === null) return command_error(ERROR_NOENTITY)
  const failure = plist_set(record.proplist, 'media.name', name)
  if (failure instanceof Error) return command_error(ERROR_INVALID)
  mark_dirty(context)
  emit_facility(context.state, facility_of(direction), SUBSCRIPTION_EVENT_CHANGE, record.index)
  return reply_result(simple_ack(tag))
}

export const set_playback_stream_name = set_stream_name('playback')
export const set_record_stream_name = set_stream_name('record')

export const move_stream = (direction) => async (context, reader, tag) => {
  const parsed = read_request(reader, ['u32', 'u32', 'string'])
  if (!parsed.ok) return protocol_error()
  const [index, device_index, device_name] = parsed.values
  if (index === INVALID_INDEX) return command_error(ERROR_INVALID)
  if ((device_index !== INVALID_INDEX) === (device_name !== null)) return command_error(ERROR_INVALID)
  const record = find_stream_by_index(context.state, direction, index)
  if (record === null) return command_error(ERROR_NOENTITY)
  const target = direction === 'playback'
    ? (device_index !== INVALID_INDEX ? find_sink(context.state, device_index) : find_sink_by_name(context.state, device_name))
    : (device_index !== INVALID_INDEX ? find_source(context.state, device_index) : find_source_by_name(context.state, device_name))
  if (target === null) return command_error(ERROR_NOENTITY)
  await resume_endpoint(context.service, target, direction === 'playback' ? 'sink' : 'source', context.now_ms)
  const result = await apply_engine(context, () => context.engine.stream_set_target(record.engine_id, target.name))
  if (result.error) return command_error_of(result.error)
  if (direction === 'playback') {
    record.sink = target.index
    record.target_name = target.name
  } else {
    record.source = target.index
    record.source_name = target.name
  }
  await note_activity(context.service, target.name, context.now_ms)
  mark_dirty(context)
  emit_facility(context.state, facility_of(direction), SUBSCRIPTION_EVENT_CHANGE, record.index)
  return reply_result(simple_ack(tag))
}

export const move_sink_input = move_stream('playback')
export const move_source_output = move_stream('record')
