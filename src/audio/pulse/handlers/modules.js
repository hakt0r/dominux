// modules handlers — built-in module introspection and null sink/source load/unload.

import {
  ERROR_INVALID,
  ERROR_NOENTITY,
  ERROR_NOTSUPPORTED,
} from '../constants.js'
import {
  command_error,
  protocol_error,
  read_request,
  reply_result,
} from '../request.js'
import {
  module_id_reply,
  module_info_list_reply,
  module_info_reply,
  simple_ack,
} from '../serialize.js'
import { load_null_module, unload_null_module } from '../../service/modules.js'

const mark_dirty = (context) => {
  if (context.service !== undefined && context.service !== null) context.service.state_dirty = true
}

const failure_code = (error) => {
  if (/unsupported module/.test(error.message)) return ERROR_NOTSUPPORTED
  if (/does not support null modules/.test(error.message)) return ERROR_NOTSUPPORTED
  if (/module not found|endpoint not found/.test(error.message)) return ERROR_NOENTITY
  if (/cannot be unloaded|invalid/.test(error.message)) return ERROR_INVALID
  return ERROR_INVALID
}

export const get_module_info = (context, reader, tag) => {
  const parsed = read_request(reader, ['u32'])
  if (!parsed.ok) return protocol_error()
  const module = context.state.modules.get(parsed.values[0]) ?? null
  if (module === null) return command_error(ERROR_NOENTITY)
  return reply_result(module_info_reply(tag, module, context.session.version))
}

export const get_module_info_list = (context, reader, tag) => {
  const parsed = read_request(reader, [])
  if (!parsed.ok) return protocol_error()
  const modules = [...context.state.modules.values()].sort((left, right) => left.index - right.index)
  return reply_result(module_info_list_reply(tag, modules, context.session.version))
}

export const load_module = async (context, reader, tag) => {
  const parsed = read_request(reader, ['string', 'string'])
  if (!parsed.ok) return protocol_error()
  const [name, argument] = parsed.values
  if (typeof name !== 'string' || name === '' || name.includes('/')) return command_error(ERROR_INVALID)
  const loaded = await load_null_module(context.service, name, argument ?? '')
  if (loaded instanceof Error) return command_error(failure_code(loaded))
  mark_dirty(context)
  return reply_result(module_id_reply(tag, loaded.module.index))
}

export const unload_module = async (context, reader, tag) => {
  const parsed = read_request(reader, ['u32'])
  if (!parsed.ok) return protocol_error()
  const unloaded = await unload_null_module(context.service, parsed.values[0])
  if (unloaded instanceof Error) return command_error(failure_code(unloaded))
  mark_dirty(context)
  return reply_result(simple_ack(tag))
}
