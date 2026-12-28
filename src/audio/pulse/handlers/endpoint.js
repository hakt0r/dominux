import { ERROR_INVALID, ERROR_NOENTITY, INVALID_INDEX, SUBSCRIPTION_EVENT_CHANGE,
  SUBSCRIPTION_EVENT_SINK, SUBSCRIPTION_EVENT_SOURCE, } from '../constants.js'
import { command_error, command_error_of, protocol_error, read_request, reply_result } from '../request.js'
import { lookup_reply, simple_ack, sink_info_list_reply, sink_info_reply, source_info_list_reply, source_info_reply,
} from '../serialize.js'
import { cvolume_to_linear } from '../sample.js'
import { expand_cvolume } from '../stream.js'
import { emit_facility } from '../../service/events.js'
import { apply_engine, mark_dirty } from './stream_common.js'
import { set_endpoint_suspended } from '../../service/idle.js'
import { default_sink, default_source, find_sink, find_sink_by_name, find_source, find_source_by_name,
} from '../../service/state.js'
const find_by_index = (state, kind, index) => (kind === 'sink' ? find_sink(state, index) : find_source(state, index))
const find_by_name = (state, kind, name) =>
  (kind === 'sink' ? find_sink_by_name(state, name) : find_source_by_name(state, name))
const find_default = (state, kind) => (kind === 'sink' ? default_sink(state) : default_source(state))
const facility_of = (kind) => (kind === 'sink' ? SUBSCRIPTION_EVENT_SINK : SUBSCRIPTION_EVENT_SOURCE)
const reply_info = (tag, record, version, kind) =>
  (kind === 'sink' ? sink_info_reply(tag, record, version) : source_info_reply(tag, record, version))
const reply_list = (tag, records, version, kind) =>
  (kind === 'sink' ? sink_info_list_reply(tag, records, version) : source_info_list_reply(tag, records, version))
const map_for = (state, kind) => (kind === 'sink' ? state.sinks : state.sources)
export const endpoint_info = (kind) => (context, reader, tag) => {
  const parsed = read_request(reader, ['u32', 'string'])
  if (!parsed.ok) return protocol_error()
  const [index, name] = parsed.values
  if (index !== INVALID_INDEX && name !== null) return command_error(ERROR_INVALID)
  const record = index !== INVALID_INDEX ? find_by_index(context.state, kind, index)
    : name !== null ? find_by_name(context.state, kind, name) : find_default(context.state, kind)
  if (record === null) return command_error(ERROR_NOENTITY)
  return reply_result(reply_info(tag, record, context.session.version, kind)) }
export const endpoint_info_list = (kind) => (context, reader, tag) => {
  if (!read_request(reader, []).ok) return protocol_error()
  const records = [...map_for(context.state, kind).values()].sort((left, right) => left.index - right.index)
  return reply_result(reply_list(tag, records, context.session.version, kind)) }
export const endpoint_lookup = (kind) => (context, reader, tag) => { const parsed = read_request(reader, ['string'])
  if (!parsed.ok) return protocol_error()
  const name = parsed.values[0]
  if (name === null || name === '') return command_error(ERROR_INVALID)
  const record = find_by_name(context.state, kind, name)
  if (record === null) return command_error(ERROR_NOENTITY)
  return reply_result(lookup_reply(tag, record.index)) }
const resolve_entity = (state, kind, index, name) => {
  if ((index !== INVALID_INDEX) === (name !== null)) return new Error('audio: invalid endpoint selector')
  const record = index !== INVALID_INDEX ? find_by_index(state, kind, index) : find_by_name(state, kind, name)
  return record === null ? new Error('audio: endpoint not found') : record }
export const endpoint_volume = (kind) => async (context, reader, tag) => {
  const parsed = read_request(reader, ['u32', 'string', 'cvolume'])
  if (!parsed.ok) return protocol_error()
  const [index, name, cvolume] = parsed.values
  const record = resolve_entity(context.state, kind, index, name)
  if (record instanceof Error) return command_error(ERROR_INVALID)
  if (cvolume.channels !== 1 && cvolume.channels !== record.sample_spec.channels) return command_error(ERROR_INVALID)
  const expanded = expand_cvolume(cvolume, record.sample_spec.channels)
  if (expanded instanceof Error) return command_error(ERROR_INVALID)
  const linear = cvolume_to_linear(expanded)
  const result = await apply_engine(context, () =>
    context.engine.set_volume(record.engine_id, linear, record.sample_spec.channels))
  if (result.error) return command_error_of(result.error)
  record.volume = expanded
  mark_dirty(context)
  emit_facility(context.state, facility_of(kind), SUBSCRIPTION_EVENT_CHANGE, record.index)
  return reply_result(simple_ack(tag)) }
export const endpoint_mute = (kind) => async (context, reader, tag) => {
  const parsed = read_request(reader, ['u32', 'string', 'boolean'])
  if (!parsed.ok) return protocol_error()
  const [index, name, mute] = parsed.values
  const record = resolve_entity(context.state, kind, index, name)
  if (record instanceof Error) return command_error(ERROR_INVALID)
  const result = await apply_engine(context, () => context.engine.set_mute(record.engine_id, mute))
  if (result.error) return command_error_of(result.error)
  record.mute = mute === true
  mark_dirty(context)
  emit_facility(context.state, facility_of(kind), SUBSCRIPTION_EVENT_CHANGE, record.index)
  return reply_result(simple_ack(tag)) }
export const endpoint_suspend = (kind) => async (context, reader, tag) => {
  const parsed = read_request(reader, ['u32', 'string', 'boolean'])
  if (!parsed.ok) return protocol_error()
  const [index, name, suspend] = parsed.values
  const all = index === INVALID_INDEX && name === ''
  if (!all && (index !== INVALID_INDEX) === (name !== null)) return command_error(ERROR_INVALID)
  const targets = all ? [...map_for(context.state, kind).values()].filter((entry) => entry.monitor_of === INVALID_INDEX)
    : [resolve_entity(context.state, kind, index, name)]
  for (const record of targets) { if (record instanceof Error) return command_error(ERROR_NOENTITY)
    const result = await set_endpoint_suspended(context.service, record, kind, suspend === true)
    if (result instanceof Error) return command_error_of(result) }
  return reply_result(simple_ack(tag)) }
export const get_sink_info = endpoint_info('sink')
export const get_sink_info_list = endpoint_info_list('sink')
export const lookup_sink = endpoint_lookup('sink')
export const set_sink_volume = endpoint_volume('sink')
export const set_sink_mute = endpoint_mute('sink')
export const suspend_sink = endpoint_suspend('sink')
export const get_source_info = endpoint_info('source')
export const get_source_info_list = endpoint_info_list('source')
export const lookup_source = endpoint_lookup('source')
export const set_source_volume = endpoint_volume('source')
export const set_source_mute = endpoint_mute('source')
export const suspend_source = endpoint_suspend('source')
