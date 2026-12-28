import { load_irks, load_link_keys, load_long_term_keys } from './mgmt/ops.js'

const HEX_KEY = /^[0-9a-f]{32}$/i
const HEX_RAND = /^[0-9a-f]{16}$/i

export const DEFAULT_UUIDS = Object.freeze([
  '0000110a-0000-1000-8000-00805f9b34fb',
  '0000110b-0000-1000-8000-00805f9b34fb',
  '0000110c-0000-1000-8000-00805f9b34fb',
  '00001124-0000-1000-8000-00805f9b34fb',
])

export const DEFAULT_MODALIAS = 'usb:v1D6Bp0246d0537'

export const uuid_to_le = (uuid) => {
  const hex = String(uuid ?? '').replace(/-/g, '').toLowerCase()
  if (!/^[0-9a-f]{32}$/.test(hex)) return null
  const out = new Uint8Array(16)
  for (let index = 0; index < 16; index++) {
    const at = (15 - index) * 2
    out[index] = Number.parseInt(hex.slice(at, at + 2), 16)
  }
  return out
}

export const hex_to_bytes = (value) => {
  if (value instanceof Uint8Array) return value.length === 16 ? value : null
  if (typeof value !== 'string' || !HEX_KEY.test(value)) return null
  const out = new Uint8Array(16)
  for (let index = 0; index < 16; index++) {
    out[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16)
  }
  return out
}

const link_entry = (entry) => {
  const key = hex_to_bytes(entry.key)
  return key === null ? null : { ...entry, key }
}

const ltk_entry = (entry) => {
  const key = hex_to_bytes(entry.key)
  if (key === null) return null
  const rand = typeof entry.rand === 'string' && HEX_RAND.test(entry.rand) ? BigInt(`0x${entry.rand}`) : entry.rand
  return { ...entry, key, rand }
}

export const key_frames = (index, keys) => {
  const link = (keys?.link_keys ?? []).map(link_entry).filter((entry) => entry !== null)
  const long_term = (keys?.long_term_keys ?? []).map(ltk_entry).filter((entry) => entry !== null)
  const irks = (keys?.irks ?? []).map(link_entry).filter((entry) => entry !== null)
  const frames = []
  if (link.length > 0) frames.push(load_link_keys(index, link))
  if (long_term.length > 0) frames.push(load_long_term_keys(index, long_term))
  if (irks.length > 0) frames.push(load_irks(index, irks))
  return frames
}
