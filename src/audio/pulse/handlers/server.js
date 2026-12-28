// server handlers — SERVER_INFO, STAT, defaults and EXIT.

import {
  ERROR_NOENTITY,
  SUBSCRIPTION_EVENT_CHANGE,
  SUBSCRIPTION_EVENT_SERVER,
} from '../constants.js'
import { command_error, command_error_of, protocol_error, read_request, reply_result } from '../request.js'
import { server_info_reply, simple_ack, stat_reply } from '../serialize.js'
import { emit_facility } from '../../service/events.js'
import { find_sink_by_name, find_source_by_name, set_default_name } from '../../service/state.js'
import { mark_dirty } from './stream_common.js'

export const get_server_info = (context, reader, tag) => {
  const parsed = read_request(reader, [])
  if (!parsed.ok) return protocol_error()
  return reply_result(server_info_reply(tag, context.state.server, context.session.version))
}

export const stat = (context, reader, tag) => {
  const parsed = read_request(reader, [])
  if (!parsed.ok) return protocol_error()
  return reply_result(stat_reply(tag, {
    allocated: context.state.sink_inputs.size + context.state.source_outputs.size,
    allocated_size: 0,
    accumulated: 0,
    accumulated_size: 0,
    scache_size: 0,
  }))
}

const apply_default = async (context, tag, name, source) => {
  const target = name === null || name === '@NONE@' ? null : name
  if (target !== null) {
    const found = source === true
      ? find_source_by_name(context.state, target)
      : find_sink_by_name(context.state, target)
    if (found === null) return command_error(ERROR_NOENTITY)
  }
  const result = await Promise.resolve()
    .then(() => context.engine.set_default(target, source))
    .catch((error) => error)
  if (result instanceof Error) return command_error_of(result)
  set_default_name(context.state, target, source)
  mark_dirty(context)
  emit_facility(context.state, SUBSCRIPTION_EVENT_SERVER, SUBSCRIPTION_EVENT_CHANGE, 0)
  return reply_result(simple_ack(tag))
}

export const set_default_sink = (context, reader, tag) => {
  const parsed = read_request(reader, ['string'])
  if (!parsed.ok) return protocol_error()
  return apply_default(context, tag, parsed.values[0], false)
}

export const set_default_source = (context, reader, tag) => {
  const parsed = read_request(reader, ['string'])
  if (!parsed.ok) return protocol_error()
  return apply_default(context, tag, parsed.values[0], true)
}

export const exit = (context, reader, tag) => {
  const parsed = read_request(reader, [])
  if (!parsed.ok) return protocol_error()
  return { ok: true, reply: simple_ack(tag), close: true }
}
