import { ERROR_INTERNAL, ERROR_NOENTITY } from './constants.js'
const GETTERS = Object.freeze(Object.fromEntries(
  [
    'u32',
    'u8',
    'u64',
    's64',
    'usec',
    'boolean',
    'string',
    'arbitrary',
    'sample_spec',
    'channel_map',
    'cvolume',
    'volume',
    'proplist',
    'timeval',
    'format_info',
  ]
    .map((kind) => [kind, (reader) => reader[`read_${kind}`]()]),
))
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
