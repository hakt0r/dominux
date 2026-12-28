// proplist — PulseAudio property maps (Map<key, Uint8Array>) and wire codec.

import { MAX_PROPERTY_BYTES } from './constants.js'
import {
  create_reader,
  create_writer,
  decode_utf8_text,
  plist_value_bytes,
  valid_proplist_key,
} from './tagstruct.js'

const entries_of = (value) => {
  if (value instanceof Map) return [...value.entries()]
  if (Array.isArray(value)) return value
  return null
}

export const plist_set = (plist, key, value) => {
  if (!(plist instanceof Map)) return new Error('pulse: proplist must be a Map')
  if (!valid_proplist_key(key)) return new Error('pulse: invalid proplist key')
  const bytes = plist_value_bytes(value)
  if (bytes instanceof Error) return bytes
  if (bytes.length > MAX_PROPERTY_BYTES) return new Error('pulse: proplist value exceeds limit')
  plist.set(key, bytes.slice())
  return null
}

export const create_proplist = (entries = []) => {
  const list = entries_of(entries)
  if (list === null) return new Error('pulse: proplist entries must be a Map or pair list')
  const plist = new Map()
  for (const entry of list) {
    if (!Array.isArray(entry) || entry.length !== 2) return new Error('pulse: proplist entry must be a pair')
    const failure = plist_set(plist, entry[0], entry[1])
    if (failure instanceof Error) return failure
  }
  return plist
}

export const plist_get = (plist, key) => {
  if (!(plist instanceof Map) || !valid_proplist_key(key)) return null
  return plist.get(key) ?? null
}

export const plist_get_string = (plist, key) => {
  const raw = plist_get(plist, key)
  if (raw === null) return null
  const end = raw.length > 0 && raw[raw.length - 1] === 0 ? raw.length - 1 : raw.length
  const payload = raw.subarray(0, end)
  if (payload.includes(0)) return null
  const text = decode_utf8_text(payload)
  return text instanceof Error ? null : text
}

export const encode_proplist = (plist) => {
  const writer = create_writer()
  writer.proplist(plist)
  return writer.bytes()
}

export const decode_proplist = (bytes, offset = 0) => create_reader(bytes, offset).read_proplist()
