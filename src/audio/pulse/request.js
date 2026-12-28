// request — tagstruct request field decoding with protocol-error results.

import { ERROR_INTERNAL, ERROR_NOENTITY } from './constants.js'

const GETTERS = Object.freeze({
  u32: (reader) => reader.read_u32(),
  u8: (reader) => reader.read_u8(),
  u64: (reader) => reader.read_u64(),
  s64: (reader) => reader.read_s64(),
  usec: (reader) => reader.read_usec(),
  boolean: (reader) => reader.read_boolean(),
  string: (reader) => reader.read_string(),
  arbitrary: (reader) => reader.read_arbitrary(),
  sample_spec: (reader) => reader.read_sample_spec(),
  channel_map: (reader) => reader.read_channel_map(),
  cvolume: (reader) => reader.read_cvolume(),
  volume: (reader) => reader.read_volume(),
  proplist: (reader) => reader.read_proplist(),
  timeval: (reader) => reader.read_timeval(),
  format_info: (reader) => reader.read_format_info(),
})

export const protocol_error = () => ({ ok: false, protocol_error: true })
export const command_error = (code) => ({ ok: false, error: code })
export const pending_result = () => ({ ok: true, reply: null })
export const reply_result = (payload) =>
  payload instanceof Error ? command_error(ERROR_INTERNAL) : { ok: true, reply: payload }
export const command_error_of = (error, fallback = ERROR_INTERNAL) => {
  if (!(error instanceof Error)) return command_error(fallback)
  return command_error(/not found|no such|unknown/i.test(error.message) ? ERROR_NOENTITY : fallback)
}

export const read_fields = (reader, kinds) => {
  const values = []
  for (const kind of kinds) {
    const getter = GETTERS[kind]
    if (getter === undefined) return protocol_error()
    const result = getter(reader)
    if (!result.ok) return protocol_error()
    values.push(result.value)
  }
  return { ok: true, values }
}

export const read_request = (reader, kinds) => {
  const fields = read_fields(reader, kinds)
  if (!fields.ok) return fields
  if (!reader.eof()) return protocol_error()
  return fields
}

export const at_eof = (reader) => reader.eof()
