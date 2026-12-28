import { adler32 } from './checksum.js'; const DEFAULT_MAX_OUTPUT = 16 * 1024 * 1024; const WINDOW_MAX = 32768
const LENGTH_BASE = Uint16Array.from([3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258])
const LENGTH_EXTRA = Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0])
const DISTANCE_BASE = Uint16Array.from([1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577])
const DISTANCE_EXTRA = Uint8Array.from([0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13])
const ORDER = Uint8Array.from([16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15])
const bytes_of = (d) => d instanceof Uint8Array ? d : d instanceof ArrayBuffer ? new Uint8Array(d)
  : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength)
    : typeof d === 'string' ? new TextEncoder().encode(d) : Uint8Array.from(d ?? []); const limit_of = (v) => {
  if (v === undefined || v === null) return DEFAULT_MAX_OUTPUT; const parsed = Number(v)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : new Error('inflate: invalid output limit')}
const mark = (r, message) => { if (r.error === null) r.error = new Error(message); return false }
const reader_of = (bytes, window) => ({ bytes, window, pos: 0, buffer: 0, count: 0, error: null })
const ensure = (r, bits) => { while (r.count < bits) { if (r.pos >= r.bytes.length) return false
    r.buffer |= r.bytes[r.pos] << r.count; r.pos += 1; r.count += 8}; return true}; const read_bits = (r, bits) => {
  if (r.error !== null) return 0; if (!ensure(r, bits)) { mark(r, 'inflate: unexpected end of input'); return 0 }
  const value = r.buffer & ((1 << bits) - 1); r.buffer >>>= bits; r.count -= bits; return value}
const read_byte = (r) => { if (r.error !== null) return 0
  if (r.count >= 8) { const v = r.buffer & 0xff; r.buffer >>>= 8; r.count -= 8; return v }
  if (r.pos >= r.bytes.length) { mark(r, 'inflate: unexpected end of input'); return 0 }; return r.bytes[r.pos++]}
const align_byte = (r) => { const drop = r.count % 8; r.buffer >>>= drop; r.count -= drop }
const build_table = (lengths, max_bits, kind) => { const counts = new Uint16Array(max_bits + 1)
  let max_seen = 0, left = 1, total = 0; for (const length of lengths) {
    if (length > max_bits) return new Error('inflate: code length exceeds the Huffman limit'); counts[length] += 1
    if (length > max_seen) max_seen = length}
  for (let length = 1; length <= max_bits; length += 1) { left = (left << 1) - counts[length]; if (left < 0) return new Error('inflate: over-subscribed Huffman table') }
  if (left > 0 && (kind === 'complete' || max_seen !== 1)) return new Error('inflate: incomplete Huffman table')
  const offsets = new Uint16Array(max_bits + 1)
  for (let length = 1; length <= max_bits; length += 1) { offsets[length] = total; total += counts[length] }
  const symbols = new Uint16Array(total); for (let symbol = 0; symbol < lengths.length; symbol += 1) {
    const length = lengths[symbol]; if (length !== 0) symbols[offsets[length]++] = symbol}
  return { counts, symbols, max_bits }}; const fixed_lengths = () => { const lengths = new Uint8Array(288)
  lengths.fill(8, 0, 144); lengths.fill(9, 144, 256); lengths.fill(7, 256, 280); lengths.fill(8, 280, 288)
  return lengths}; const FIXED_LITERAL = build_table(fixed_lengths(), 15, 'complete')
const FIXED_DISTANCE = build_table(new Uint8Array(32).fill(5), 15, 'complete'); const decode_symbol = (r, table) => {
  let code = 0, first = 0, index = 0; for (let length = 1; length <= table.max_bits; length += 1) {
    code |= read_bits(r, 1); if (r.error !== null) return -1; const count = table.counts[length]
    if (code < first + count) return table.symbols[index + (code - first)]
    index += count; first = (first + count) << 1; code <<= 1}; mark(r, 'inflate: invalid Huffman code'); return -1}
const ensure_output = (output, needed) => { if (needed > output.limit) return false
  if (needed <= output.bytes.length) return true; let size = output.bytes.length
  while (size < needed) size = Math.min(output.limit, size * 2); const next = new Uint8Array(size)
  next.set(output.bytes.subarray(0, output.length)); output.bytes = next; return true}
const push_byte = (output, value) => { if (!ensure_output(output, output.length + 1)) return false; output.bytes[output.length++] = value; return true }
const copy_match = (output, distance, length) => { if (!ensure_output(output, output.length + length)) return false
  for (let i = 0; i < length; i += 1) { const at = output.length; output.bytes[at] = output.bytes[at - distance]; output.length = at + 1 }
  return true}; const read_stored = (r, output) => { align_byte(r)
  const length = read_byte(r) | (read_byte(r) << 8), complement = read_byte(r) | (read_byte(r) << 8)
  if (r.error !== null) return false
  if ((length ^ 0xffff) !== complement) return mark(r, 'inflate: stored block length mismatch')
  if (!ensure_output(output, output.length + length)) return mark(r, 'inflate: output exceeds the limit')
  let left = length
  while (left > 0 && r.count >= 8) { output.bytes[output.length++] = r.buffer & 0xff; r.buffer >>>= 8; r.count -= 8; left -= 1 }
  const available = r.bytes.length - r.pos; if (available < left) {
    if (available > 0) { output.bytes.set(r.bytes.subarray(r.pos, r.pos + available), output.length); output.length += available; r.pos += available }
    return mark(r, 'inflate: unexpected end of input')}
  output.bytes.set(r.bytes.subarray(r.pos, r.pos + left), output.length); output.length += left; r.pos += left
  return true}; const read_compressed = (r, output, literal_table, distance_table) => { for (;;) {
    const symbol = decode_symbol(r, literal_table); if (r.error !== null) return false
    if (symbol < 256) { if (!push_byte(output, symbol)) return mark(r, 'inflate: output exceeds the limit'); continue }
    if (symbol === 256) return true; if (symbol > 285) return mark(r, 'inflate: invalid length code')
    const lc = symbol - 257; const length = LENGTH_BASE[lc] + read_bits(r, LENGTH_EXTRA[lc])
    if (r.error !== null) return false; const ds = decode_symbol(r, distance_table)
    if (r.error !== null) return false; if (ds > 29) return mark(r, 'inflate: invalid distance code')
    const distance = DISTANCE_BASE[ds] + read_bits(r, DISTANCE_EXTRA[ds]); if (r.error !== null) return false
    if (distance > output.length || distance > r.window) return mark(r, 'inflate: distance exceeds the decode window')
    if (!copy_match(output, distance, length)) return mark(r, 'inflate: output exceeds the limit')}}
const read_dynamic_tables = (r) => {
  const literal_count = read_bits(r, 5) + 257, distance_count = read_bits(r, 5) + 1, code_count = read_bits(r, 4) + 4
  if (r.error !== null) return null
  if (literal_count > 286 || distance_count > 30) { mark(r, 'inflate: too many length or distance symbols'); return null }
  const code_lengths = new Uint8Array(19)
  for (let i = 0; i < code_count; i += 1) code_lengths[ORDER[i]] = read_bits(r, 3); if (r.error !== null) return null
  const code_table = build_table(code_lengths, 7, 'complete')
  if (code_table instanceof Error) { r.error = code_table; return null }
  const lengths = new Uint8Array(literal_count + distance_count); let at = 0; while (at < lengths.length) {
    const symbol = decode_symbol(r, code_table); if (r.error !== null) return null
    if (symbol < 16) { lengths[at++] = symbol; continue }
    if (symbol === 16 && at === 0) { mark(r, 'inflate: code length repeat has no previous entry'); return null }
    const repeat = (symbol === 16 ? 3 : symbol === 17 ? 3 : 11) + read_bits(r, symbol === 16 ? 2 : symbol === 17 ? 3 : 7)
    if (r.error !== null) return null
    if (at + repeat > lengths.length) { mark(r, 'inflate: code length repeat overflows the table'); return null }
    lengths.fill(symbol === 16 ? lengths[at - 1] : 0, at, at + repeat); at += repeat}
  if (lengths[256] === 0) { mark(r, 'inflate: missing end-of-block code'); return null }
  const literal_table = build_table(lengths.subarray(0, literal_count), 15, 'partial')
  if (literal_table instanceof Error) { r.error = literal_table; return null }
  const distance_table = build_table(lengths.subarray(literal_count), 15, 'partial')
  if (distance_table instanceof Error) { r.error = distance_table; return null }
  return { literal: literal_table, distance: distance_table }}; const inflate_blocks = (r, output) => { for (;;) {
    const final = read_bits(r, 1) === 1, type = read_bits(r, 2); if (r.error !== null) return false
    if (type === 0) { if (!read_stored(r, output)) return false }
    else if (type === 1) { if (!read_compressed(r, output, FIXED_LITERAL, FIXED_DISTANCE)) return false }
    else if (type === 2) { const tables = read_dynamic_tables(r)
      if (tables === null || !read_compressed(r, output, tables.literal, tables.distance)) return false
    } else return mark(r, 'inflate: reserved block type'); if (final) return true}}
const inflate_stream = (bytes, limit, window) => { const reader = reader_of(bytes, window)
  const output = { bytes: new Uint8Array(Math.min(limit, 64)), length: 0, limit }
  if (!inflate_blocks(reader, output)) return reader.error ?? new Error('inflate: invalid stream')
  return { reader, output }}; export const inflate_raw = (data, options = {}) => {
  const limit = limit_of(options.max_output); if (limit instanceof Error) return limit
  const result = inflate_stream(bytes_of(data), limit, options.window ?? WINDOW_MAX)
  return result instanceof Error ? result : result.output.bytes.subarray(0, result.output.length)}
export const inflate_zlib = (data, options = {}) => { const bytes = bytes_of(data)
  if (bytes.length < 6) return new Error('inflate: truncated zlib stream'); const cmf = bytes[0], flg = bytes[1]
  if ((cmf & 0x0f) !== 8) return new Error('inflate: unsupported zlib compression method')
  if ((cmf >> 4) > 7) return new Error('inflate: invalid zlib window size')
  if ((flg & 0x20) !== 0) return new Error('inflate: preset dictionaries are not supported')
  if (((cmf << 8) | flg) % 31 !== 0) return new Error('inflate: invalid zlib header check')
  const limit = limit_of(options.max_output); if (limit instanceof Error) return limit
  const payload = bytes.subarray(2, bytes.length - 4)
  const result = inflate_stream(payload, limit, 1 << ((cmf >> 4) + 8)); if (result instanceof Error) return result
  const { reader, output } = result; align_byte(reader)
  if (reader.pos !== payload.length) return new Error('inflate: trailing bytes after the deflate stream')
  const out = output.bytes.subarray(0, output.length)
  const expected = ((bytes[bytes.length - 4] << 24) | (bytes[bytes.length - 3] << 16) | (bytes[bytes.length - 2] << 8) | bytes[bytes.length - 1]) >>> 0
  if (options.check_adler !== false && adler32(out) !== expected) return new Error('inflate: Adler-32 mismatch')
  return out}; export const inflate = inflate_zlib
