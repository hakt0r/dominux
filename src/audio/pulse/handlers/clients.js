// clients handlers — SET_CLIENT_NAME, CLIENT_INFO/LIST and KILL_CLIENT.

import {
  ERROR_NOENTITY,
  SUBSCRIPTION_EVENT_CHANGE,
  SUBSCRIPTION_EVENT_CLIENT,
  SUBSCRIPTION_EVENT_REMOVE,
  SUBSCRIPTION_EVENT_SINK_INPUT,
  SUBSCRIPTION_EVENT_SOURCE_OUTPUT,
} from '../constants.js'
import { command_error, command_error_of, protocol_error, read_request, reply_result } from '../request.js'
import {
  client_info_list_reply,
  client_info_reply,
  client_name_reply,
  simple_ack,
} from '../serialize.js'
import { emit_facility } from '../../service/events.js'
import {
  find_client,
  remove_sink_input,
  remove_source_output,
  update_client_name,
} from '../../service/state.js'

export const set_client_name = (context, reader, tag) => {
  const version = context.session.version
  const parsed = read_request(reader, [version >= 13 ? 'proplist' : 'string'])
  if (!parsed.ok) return protocol_error()
  const value = parsed.values[0]
  const fields = version >= 13 ? { proplist: value } : { application_name: value }
  const updated = update_client_name(context.client, fields)
  if (updated instanceof Error) return command_error(ERROR_NOENTITY)
  emit_facility(context.state, SUBSCRIPTION_EVENT_CLIENT, SUBSCRIPTION_EVENT_CHANGE, context.client.index)
  return reply_result(client_name_reply(tag, version, context.client.index))
}

export const get_client_info = (context, reader, tag) => {
  const parsed = read_request(reader, ['u32'])
  if (!parsed.ok) return protocol_error()
  const client = find_client(context.state, parsed.values[0])
  if (client === null) return command_error(ERROR_NOENTITY)
  return reply_result(client_info_reply(tag, client, context.session.version))
}

export const get_client_info_list = (context, reader, tag) => {
  const parsed = read_request(reader, [])
  if (!parsed.ok) return protocol_error()
  const clients = [...context.state.clients.values()].sort((left, right) => left.index - right.index)
  return reply_result(client_info_list_reply(tag, clients, context.session.version))
}

const destroy_client_stream = async (context, record, engine_stream, kind) => {
  const result = await Promise.resolve()
    .then(() => context.engine.stream_destroy(engine_stream))
    .catch((error) => error)
  if (kind === 'sink_input') {
    remove_sink_input(context.state, record.index)
    emit_facility(context.state, SUBSCRIPTION_EVENT_SINK_INPUT, SUBSCRIPTION_EVENT_REMOVE, record.index)
  } else {
    remove_source_output(context.state, record.index)
    emit_facility(context.state, SUBSCRIPTION_EVENT_SOURCE_OUTPUT, SUBSCRIPTION_EVENT_REMOVE, record.index)
  }
  return result instanceof Error ? result : null
}

export const kill_client = async (context, reader, tag) => {
  const parsed = read_request(reader, ['u32'])
  if (!parsed.ok) return protocol_error()
  const target = find_client(context.state, parsed.values[0])
  if (target === null) return command_error(ERROR_NOENTITY)
  for (const record of [...context.state.sink_inputs.values()]) {
    if (record.client !== target.index) continue
    const failure = await destroy_client_stream(context, record, record.engine_id, 'sink_input')
    if (failure instanceof Error) return command_error_of(failure)
  }
  for (const record of [...context.state.source_outputs.values()]) {
    if (record.client !== target.index) continue
    const failure = await destroy_client_stream(context, record, record.engine_id, 'source_output')
    if (failure instanceof Error) return command_error_of(failure)
  }
  target.session?.request_close?.()
  return reply_result(simple_ack(tag))
}

