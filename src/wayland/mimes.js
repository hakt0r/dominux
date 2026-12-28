// mimes — the X target <-> Wayland mime mapping and offer-list encoding.

export const TEXT_UTF8 = 'text/plain;charset=utf-8'
export const TEXT_PLAIN = 'text/plain'
const X_UTF8 = 'UTF8_STRING'
const X_STRING = 'STRING'
const X_TEXT = 'TEXT'
export const DEFAULT_MIMES = Object.freeze([TEXT_UTF8, TEXT_PLAIN])
const TEXT_TARGETS = new Set([X_UTF8, X_STRING, X_TEXT])

const unique = (items) => [...new Set(items)]
const selectable = (name) => name.includes('/') || TEXT_TARGETS.has(name)

export const mime_list = (text) =>
  String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

export const x_target_for = (mime) =>
  mime === TEXT_UTF8 ? X_UTF8 : mime === TEXT_PLAIN ? X_STRING : mime

export const wayland_mime_for = (target) =>
  target === X_UTF8 ? TEXT_UTF8 : target === X_STRING || target === X_TEXT ? TEXT_PLAIN : target

export const targets_bytes = (mimes, little, atoms) => {
  const ids = unique([...mimes.map((mime) => atoms.intern(x_target_for(mime))), atoms.intern('TARGETS')])
  const bytes = new Uint8Array(ids.length * 4)
  const view = new DataView(bytes.buffer)
  ids.forEach((id, index) => view.setUint32(index * 4, id, little))
  return bytes
}

const CHUNK_LIMIT = 255

const push_mimes = (record, text) => {
  for (const mime of mime_list(text)) if (!record.mimes.includes(mime)) record.mimes.push(mime)
  return record.mimes
}

export const append_mime_text = (record, text) => {
  const combined = `${record.pending ?? ''}${String(text ?? '')}`
  const partial = String(text ?? '').length >= CHUNK_LIMIT && !combined.endsWith('\n')
  const boundary = combined.lastIndexOf('\n') + 1
  const complete = partial ? combined.slice(0, boundary) : combined
  record.pending = partial ? combined.slice(boundary) : ''
  return push_mimes(record, complete)
}

export const flush_mime_text = (record) => {
  const pending = record.pending ?? ''
  record.pending = ''
  if (pending !== '') push_mimes(record, pending)
  return record.mimes
}

export const mimes_from_bytes = (data, little, atoms) => {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const mimes = []
  for (let offset = 0; offset + 4 <= data.length; offset += 4) {
    const name = atoms.name(view.getUint32(offset, little))
    if (name === null || !selectable(name)) continue
    mimes.push(wayland_mime_for(name))
  }
  return unique(mimes)
}
