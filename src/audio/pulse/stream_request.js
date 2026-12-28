import { INVALID_INDEX } from './constants.js'
import { protocol_error, read_fields } from './request.js'
const many = (kind, count) => Array.from({ length: count }, () => kind)
const read_formats = (reader) => {
  const count = reader.read_u8()
  if (!count.ok) return protocol_error()
  const formats = []
  for (let index = 0; index < count.value; index += 1) {
    const format = reader.read_format_info()
    if (!format.ok) return protocol_error()
    formats.push(format.value)
  }
  return { ok: true, formats }
}
const read_tail = (reader, version) => {
  if (version >= 12 && !read_fields(reader, many('boolean', 7)).ok) return protocol_error()
  return { ok: true }
}
const read_legacy_name = (reader, version) => {
  if (version >= 13) return { ok: true, name: null }
  const initial = read_fields(reader, ['string'])
  if (!initial.ok || initial.values[0] === null) return protocol_error()
  return { ok: true, name: initial.values[0] }
}
const read_fields_or_error = (reader, kinds) => {
  const read = read_fields(reader, kinds)
  return read.ok ? read : protocol_error()
}
export const parse_create_playback = (reader, version) => {
  const legacy = read_legacy_name(reader, version)
  if (!legacy.ok) return legacy
  const base = read_fields_or_error(reader, [
    'sample_spec',
    'channel_map',
    'u32',
    'string',
    'u32',
    'boolean',
    'u32',
    'u32',
    'u32',
    'u32',
    'cvolume',
  ])
  if (!base.ok) return base
  const [sample_spec, channel_map, sink_index, sink_name, maxlength, corked, tlength, prebuf, minreq, syncid, volume] =
    base.values
  if (!read_tail(reader, version).ok) return protocol_error()
  let muted = false
  let volume_set = true
  let muted_set = false
  let proplist = null
  let formats = []
  if (version >= 13) {
    const extra = read_fields_or_error(reader, ['boolean', 'boolean', 'proplist'])
    if (!extra.ok) return extra
    muted = extra.values[0]
    proplist = extra.values[2]
  }
  if (version >= 14) {
    const extra = read_fields_or_error(reader, ['boolean', 'boolean'])
    if (!extra.ok) return extra
    volume_set = extra.values[0]
  }
  if (version >= 15) {
    const extra = read_fields_or_error(reader, many('boolean', 3))
    if (!extra.ok) return extra
    muted_set = extra.values[0]
  }
  for (const threshold of [17, 18]) {
    if (version >= threshold && !read_fields(reader, ['boolean']).ok) return protocol_error()
  }
  if (version >= 21) {
    const read = read_formats(reader)
    if (!read.ok) return protocol_error()
    formats = read.formats
  }
  if (!reader.eof()) return protocol_error()
  return {
    ok: true,
    request: {
      name: legacy.name,
      sample_spec,
      channel_map,
      sink_index,
      sink_name,
      maxlength,
      corked,
      tlength,
      prebuf,
      minreq,
      syncid,
      volume,
      muted,
      volume_set,
      muted_set: muted_set || muted,
      proplist,
      formats,
    },
  }
}
export const parse_create_record = (reader, version) => {
  const legacy = read_legacy_name(reader, version)
  if (!legacy.ok) return legacy
  const base = read_fields_or_error(reader, ['sample_spec', 'channel_map', 'u32', 'string', 'u32', 'boolean', 'u32'])
  if (!base.ok) return base
  const [sample_spec, channel_map, source_index, source_name, maxlength, corked, fragsize] = base.values
  if (!read_tail(reader, version).ok) return protocol_error()
  let proplist = null
  let direct_on_input = INVALID_INDEX
  let volume = null
  let muted = false
  let volume_set = false
  let muted_set = false
  let formats = []
  if (version >= 13) {
    const extra = read_fields_or_error(reader, ['boolean', 'boolean', 'proplist', 'u32'])
    if (!extra.ok) return extra
    proplist = extra.values[2]
    direct_on_input = extra.values[3]
  }
  if (version >= 14 && !read_fields(reader, ['boolean']).ok) return protocol_error()
  if (version >= 15 && !read_fields(reader, many('boolean', 2)).ok) return protocol_error()
  if (version >= 22) {
    const read = read_formats(reader)
    if (!read.ok) return protocol_error()
    formats = read.formats
    const extra = read_fields_or_error(reader, ['cvolume', 'boolean', 'boolean', 'boolean', 'boolean', 'boolean'])
    if (!extra.ok) return extra
    volume = extra.values[0]
    muted = extra.values[1]
    volume_set = extra.values[2]
    muted_set = extra.values[3]
  }
  if (!reader.eof()) return protocol_error()
  return {
    ok: true,
    request: {
      name: legacy.name,
      sample_spec,
      channel_map,
      source_index,
      source_name,
      maxlength,
      corked,
      fragsize,
      proplist,
      direct_on_input,
      volume,
      muted,
      volume_set,
      muted_set: muted_set || muted,
      formats,
    },
  }
}
