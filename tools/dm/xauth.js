// MIT-MAGIC-COOKIE-1 entries and the Xauthority wire layout.
import { chmod, readFile, remove, rename, writeFile } from 'rt:io'
import { as_true, the_error, the_null } from '../../src/async.js'
export const FAMILY_LOCAL = 256
export const COOKIE_NAME = 'MIT-MAGIC-COOKIE-1'
export const COOKIE_BYTES = 16
export const DEDICATED_ROOT = '/run/dominux'
const AUTHORITY_MODE = 0o600
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const u16 = (value) => Uint8Array.of((value >> 8) & 0xff, value & 0xff)
const read_u16 = (bytes, offset) => (bytes[offset] << 8) | bytes[offset + 1]
const concat = (parts) => {
  const size = parts.reduce((total, part) => total + part.length, 0)
  const out = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
const field = (bytes) => concat([u16(bytes.length), bytes])
const as_bytes = (value) => (value instanceof Uint8Array ? value : encoder.encode(String(value)))
const as_text = (bytes) => decoder.decode(bytes)
const random_bytes = (length) => {
  const bytes = new Uint8Array(length)
  globalThis.crypto.getRandomValues(bytes)
  return bytes
}
export const hex = (bytes) => [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')
export const display_number = (display) => String(display).replace(/^:/, '').split('.')[0]
export const new_cookie = () => random_bytes(COOKIE_BYTES)
export const authority_path = (home) => `${home}/.Xauthority`
export const dedicated_path = (user, nonce, root = DEDICATED_ROOT) => `${root}/xauthority-${user}-${nonce}`
export const cookie_file_path = (root, role, nonce) => `${root}/${role}-${nonce}`
export const authority_entry = ({ family = FAMILY_LOCAL, address, display, name = COOKIE_NAME, data }) => ({
  family,
  address,
  number: display_number(display),
  name,
  data,
})
const entry_key = (entry) => `${entry.family}\0${entry.address}\0${entry.number}\0${entry.name}`
export const encode_entry = (entry) =>
  concat([
    u16(entry.family ?? FAMILY_LOCAL),
    field(as_bytes(entry.address)),
    field(as_bytes(entry.number)),
    field(as_bytes(entry.name ?? COOKIE_NAME)),
    field(as_bytes(entry.data)),
  ])
const encode_entries = (entries) => concat(entries.map(encode_entry))
const read_field = (bytes, offset) => {
  if (offset + 2 > bytes.length) return null
  const length = read_u16(bytes, offset)
  const start = offset + 2
  if (start + length > bytes.length) return null
  return { value: bytes.slice(start, start + length), next: start + length }
}
const read_fields = (bytes, offset, count) => {
  const fields = []
  let next = offset
  for (let index = 0; index < count; index++) {
    const field = read_field(bytes, next)
    if (field === null) return null
    fields.push(field.value)
    next = field.next
  }
  return { fields, next }
}
const entry_of = (family, [address, number, name, data]) => ({
  family,
  address: as_text(address),
  number: as_text(number),
  name: as_text(name),
  data: Uint8Array.from(data),
})
const read_entry = (bytes, offset) => {
  if (offset + 2 > bytes.length) return null
  const family = read_u16(bytes, offset)
  const fields = read_fields(bytes, offset + 2, 4)
  return fields === null ? null : { entry: entry_of(family, fields.fields), next: fields.next }
}
export const decode_entries = (bytes) => {
  const entries = []
  let offset = 0
  while (offset < bytes.length) {
    const decoded = read_entry(bytes, offset)
    if (decoded === null) return null
    entries.push(decoded.entry)
    offset = decoded.next
  }
  return entries
}
export const upsert_entry = (entries, entry) => [
  ...entries.filter((existing) => entry_key(existing) !== entry_key(entry)),
  entry,
]
const temporary_path = (path) => `${path}.tmp-${hex(random_bytes(8))}`
const write_temporary = async (path, bytes) => {
  const temporary = temporary_path(path)
  await writeFile(temporary, new Uint8Array(0))
  await chmod(temporary, AUTHORITY_MODE)
  await writeFile(temporary, bytes)
  return temporary
}
const move_into_place = async (temporary, path) => {
  const moved = await rename(temporary, path).then(as_true, the_error)
  if (!(moved instanceof Error)) return path
  await remove(temporary).catch(the_error)
  return moved
}
export const write_authority = async (path, entry) => {
  const existing = await readFile(path).catch(the_null)
  const entries = existing === null ? [] : decode_entries(existing)
  if (entries === null) return new Error(`${path} is not an Xauthority file; refusing to overwrite it`)
  const bytes = encode_entries(upsert_entry(entries, entry))
  const temporary = await write_temporary(path, bytes)
  return move_into_place(temporary, path)
}
export const hostname = async () => {
  const text = await readFile('/proc/sys/kernel/hostname', { encoding: 'utf8' }).catch(the_null)
  return text === null ? 'localhost' : text.trim() || 'localhost'
}
