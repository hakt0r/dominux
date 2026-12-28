import { attempt_or } from '../../async.js'
import {
  COMMAND_CORK_PLAYBACK_STREAM,
  COMMAND_CORK_RECORD_STREAM,
  COMMAND_CREATE_PLAYBACK_STREAM,
  COMMAND_CREATE_RECORD_STREAM,
  COMMAND_DELETE_PLAYBACK_STREAM,
  COMMAND_DELETE_RECORD_STREAM,
  COMMAND_DRAIN_PLAYBACK_STREAM,
  COMMAND_EXIT,
  COMMAND_FLUSH_PLAYBACK_STREAM,
  COMMAND_FLUSH_RECORD_STREAM,
  COMMAND_GET_CARD_INFO,
  COMMAND_GET_CARD_INFO_LIST,
  COMMAND_GET_CLIENT_INFO,
  COMMAND_GET_CLIENT_INFO_LIST,
  COMMAND_GET_MODULE_INFO,
  COMMAND_GET_MODULE_INFO_LIST,
  COMMAND_GET_PLAYBACK_LATENCY,
  COMMAND_GET_RECORD_LATENCY,
  COMMAND_GET_SERVER_INFO,
  COMMAND_GET_SINK_INFO,
  COMMAND_GET_SINK_INFO_LIST,
  COMMAND_GET_SINK_INPUT_INFO,
  COMMAND_GET_SINK_INPUT_INFO_LIST,
  COMMAND_GET_SOURCE_INFO,
  COMMAND_GET_SOURCE_INFO_LIST,
  COMMAND_GET_SOURCE_OUTPUT_INFO,
  COMMAND_GET_SOURCE_OUTPUT_INFO_LIST,
  COMMAND_KILL_CLIENT,
  COMMAND_KILL_SINK_INPUT,
  COMMAND_KILL_SOURCE_OUTPUT,
  COMMAND_LOAD_MODULE,
  COMMAND_LOOKUP_SINK,
  COMMAND_LOOKUP_SOURCE,
  COMMAND_MOVE_SINK_INPUT,
  COMMAND_MOVE_SOURCE_OUTPUT,
  COMMAND_PREBUF_PLAYBACK_STREAM,
  COMMAND_SET_CARD_PROFILE,
  COMMAND_SET_CLIENT_NAME,
  COMMAND_SET_DEFAULT_SINK,
  COMMAND_SET_DEFAULT_SOURCE,
  COMMAND_SET_PLAYBACK_STREAM_BUFFER_ATTR,
  COMMAND_SET_PLAYBACK_STREAM_NAME,
  COMMAND_SET_RECORD_STREAM_BUFFER_ATTR,
  COMMAND_SET_RECORD_STREAM_NAME,
  COMMAND_SET_SINK_INPUT_MUTE,
  COMMAND_SET_SINK_INPUT_VOLUME,
  COMMAND_SET_SINK_MUTE,
  COMMAND_SET_SINK_PORT,
  COMMAND_SET_SINK_VOLUME,
  COMMAND_SET_SOURCE_MUTE,
  COMMAND_SET_SOURCE_OUTPUT_MUTE,
  COMMAND_SET_SOURCE_OUTPUT_VOLUME,
  COMMAND_SET_SOURCE_PORT,
  COMMAND_SET_SOURCE_VOLUME,
  COMMAND_STAT,
  COMMAND_SUBSCRIBE,
  COMMAND_SUSPEND_SINK,
  COMMAND_SUSPEND_SOURCE,
  COMMAND_TRIGGER_PLAYBACK_STREAM,
  COMMAND_UNLOAD_MODULE,
  ERROR_INTERNAL,
  ERROR_INVALID,
  ERROR_NOTSUPPORTED,
} from './constants.js'
import { create_reader } from './tagstruct.js'
import { error_reply, simple_ack } from './serialize.js'
import { command_error, protocol_error, read_request, reply_result } from './request.js'
import { set_subscription, valid_subscription_mask } from '../service/events.js'
import { get_client_info, get_client_info_list, kill_client, set_client_name } from './handlers/clients.js'
import {
  get_sink_info,
  get_sink_info_list,
  get_source_info,
  get_source_info_list,
  lookup_sink,
  lookup_source,
  set_sink_mute,
  set_sink_volume,
  set_source_mute,
  set_source_volume,
  suspend_sink,
  suspend_source,
} from './handlers/endpoint.js'
import {
  get_card_info,
  get_card_info_list,
  set_card_profile,
  set_sink_port,
  set_source_port,
} from './handlers/cards.js'
import { get_module_info, get_module_info_list, load_module, unload_module } from './handlers/modules.js'
import { exit, get_server_info, set_default_sink, set_default_source, stat } from './handlers/server.js'
import {
  cork_playback_stream,
  cork_record_stream,
  delete_playback_stream,
  delete_record_stream,
  drain_playback_stream,
  flush_playback_stream,
  flush_record_stream,
  get_playback_latency,
  get_record_latency,
  move_sink_input,
  move_source_output,
  prebuf_playback_stream,
  set_playback_stream_name,
  set_record_stream_name,
  trigger_playback_stream,
} from './handlers/streams.js'
import { create_playback_stream, create_record_stream } from './handlers/stream_create.js'
import {
  get_sink_input_info,
  get_sink_input_info_list,
  get_source_output_info,
  get_source_output_info_list,
  kill_sink_input,
  kill_source_output,
  set_playback_stream_buffer_attr,
  set_record_stream_buffer_attr,
  set_sink_input_mute,
  set_sink_input_volume,
  set_source_output_mute,
  set_source_output_volume,
} from './handlers/stream_info.js'
const subscribe = (context, reader, tag) => {
  const parsed = read_request(reader, ['u32'])
  if (!parsed.ok) return protocol_error()
  if (!valid_subscription_mask(parsed.values[0])) return command_error(ERROR_INVALID)
  if (set_subscription(context.client, parsed.values[0]) instanceof Error) return command_error(ERROR_INVALID)
  return reply_result(simple_ack(tag))
}
const COMMANDS = Object.freeze(
  new Map([
    [COMMAND_GET_SERVER_INFO, get_server_info],
    [COMMAND_STAT, stat],
    [COMMAND_EXIT, exit],
    [COMMAND_SET_CLIENT_NAME, set_client_name],
    [COMMAND_GET_CLIENT_INFO, get_client_info],
    [COMMAND_GET_CLIENT_INFO_LIST, get_client_info_list],
    [COMMAND_KILL_CLIENT, kill_client],
    [COMMAND_GET_SINK_INFO, get_sink_info],
    [COMMAND_GET_SINK_INFO_LIST, get_sink_info_list],
    [COMMAND_LOOKUP_SINK, lookup_sink],
    [COMMAND_SET_SINK_VOLUME, set_sink_volume],
    [COMMAND_SET_SINK_MUTE, set_sink_mute],
    [COMMAND_SET_DEFAULT_SINK, set_default_sink],
    [COMMAND_GET_SOURCE_INFO, get_source_info],
    [COMMAND_GET_SOURCE_INFO_LIST, get_source_info_list],
    [COMMAND_LOOKUP_SOURCE, lookup_source],
    [COMMAND_SET_SOURCE_VOLUME, set_source_volume],
    [COMMAND_SET_SOURCE_MUTE, set_source_mute],
    [COMMAND_SET_DEFAULT_SOURCE, set_default_source],
    [COMMAND_GET_SINK_INPUT_INFO, get_sink_input_info],
    [COMMAND_GET_SINK_INPUT_INFO_LIST, get_sink_input_info_list],
    [COMMAND_GET_SOURCE_OUTPUT_INFO, get_source_output_info],
    [COMMAND_GET_SOURCE_OUTPUT_INFO_LIST, get_source_output_info_list],
    [COMMAND_SET_SINK_INPUT_VOLUME, set_sink_input_volume],
    [COMMAND_SET_SINK_INPUT_MUTE, set_sink_input_mute],
    [COMMAND_SET_SOURCE_OUTPUT_VOLUME, set_source_output_volume],
    [COMMAND_SET_SOURCE_OUTPUT_MUTE, set_source_output_mute],
    [COMMAND_SET_PLAYBACK_STREAM_BUFFER_ATTR, set_playback_stream_buffer_attr],
    [COMMAND_SET_RECORD_STREAM_BUFFER_ATTR, set_record_stream_buffer_attr],
    [COMMAND_KILL_SINK_INPUT, kill_sink_input],
    [COMMAND_KILL_SOURCE_OUTPUT, kill_source_output],
    [COMMAND_CREATE_PLAYBACK_STREAM, create_playback_stream],
    [COMMAND_DELETE_PLAYBACK_STREAM, delete_playback_stream],
    [COMMAND_CREATE_RECORD_STREAM, create_record_stream],
    [COMMAND_DELETE_RECORD_STREAM, delete_record_stream],
    [COMMAND_CORK_PLAYBACK_STREAM, cork_playback_stream],
    [COMMAND_CORK_RECORD_STREAM, cork_record_stream],
    [COMMAND_FLUSH_PLAYBACK_STREAM, flush_playback_stream],
    [COMMAND_FLUSH_RECORD_STREAM, flush_record_stream],
    [COMMAND_TRIGGER_PLAYBACK_STREAM, trigger_playback_stream],
    [COMMAND_PREBUF_PLAYBACK_STREAM, prebuf_playback_stream],
    [COMMAND_DRAIN_PLAYBACK_STREAM, drain_playback_stream],
    [COMMAND_GET_PLAYBACK_LATENCY, get_playback_latency],
    [COMMAND_GET_RECORD_LATENCY, get_record_latency],
    [COMMAND_SET_PLAYBACK_STREAM_NAME, set_playback_stream_name],
    [COMMAND_SET_RECORD_STREAM_NAME, set_record_stream_name],
    [COMMAND_MOVE_SINK_INPUT, move_sink_input],
    [COMMAND_MOVE_SOURCE_OUTPUT, move_source_output],
    [COMMAND_SUBSCRIBE, subscribe],
    [COMMAND_GET_MODULE_INFO, get_module_info],
    [COMMAND_GET_MODULE_INFO_LIST, get_module_info_list],
    [COMMAND_LOAD_MODULE, load_module],
    [COMMAND_UNLOAD_MODULE, unload_module],
    [COMMAND_GET_CARD_INFO, get_card_info],
    [COMMAND_GET_CARD_INFO_LIST, get_card_info_list],
    [COMMAND_SET_CARD_PROFILE, set_card_profile],
    [COMMAND_SET_SINK_PORT, set_sink_port],
    [COMMAND_SET_SOURCE_PORT, set_source_port],
    [COMMAND_SUSPEND_SINK, suspend_sink],
    [COMMAND_SUSPEND_SOURCE, suspend_source],
  ]),
)
const normalize = (result, tag) => {
  if (result === null || result === undefined || typeof result !== 'object') {
    return { ok: true, reply: error_reply(tag, ERROR_INTERNAL), error: ERROR_INTERNAL }
  }
  if (result.protocol_error === true) return { ok: false, protocol_error: true }
  if (result.ok === true) {
    const reply = result.reply ?? null
    const failure = reply instanceof Error
    return {
      ok: true,
      reply: failure ? error_reply(tag, ERROR_INTERNAL) : reply,
      error: failure ? ERROR_INTERNAL : undefined,
      close: result.close === true,
    }
  }
  if (Number.isInteger(result.error)) return { ok: true, reply: error_reply(tag, result.error), error: result.error }
  return { ok: true, reply: error_reply(tag, ERROR_INTERNAL), error: ERROR_INTERNAL }
}
export const dispatch_request = async (context, payload) => {
  if (!(payload instanceof Uint8Array)) return { ok: false, protocol_error: true }
  const reader = create_reader(payload)
  const command = reader.read_u32()
  if (!command.ok) return { ok: false, protocol_error: true }
  const tag = reader.read_u32()
  if (!tag.ok) return { ok: false, protocol_error: true }
  const handler = COMMANDS.get(command.value)
  if (handler === undefined) {
    return { ok: true, reply: error_reply(tag.value, ERROR_NOTSUPPORTED), error: ERROR_NOTSUPPORTED }
  }
  const result = await attempt_or(() => handler(context, reader, tag.value), { ok: false, error: ERROR_INTERNAL })
  return normalize(result, tag.value)
}
