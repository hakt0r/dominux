// pstream — PulseAudio packet/memblock framing, buffered reader/writer, fd metadata.

import {
  FRAME_FLAG_SEEKMASK,
  FRAME_FLAG_SHMDATA,
  FRAME_FLAG_SHMDATA_MEMFD_BLOCK,
  FRAME_FLAG_SHMRELEASE,
  FRAME_FLAG_SHMREVOKE,
  FRAME_FLAG_SHMMASK,
  FRAME_FLAG_SHMWRITABLE,
  FRAME_SIZE_MAX,
  MAX_ANCILLARY_FDS,
  PSTREAM_CHANNEL_PACKET,
  PSTREAM_DESCRIPTOR_SIZE,
  PSTREAM_SHM_INFO_SIZE,
  SEEK_RELATIVE_END,
} from './constants.js'

const U64_SIGN = 1n << 63n
const U64_MOD = 1n << 64n
const MIN_I64 = -(1n << 63n)
const MAX_I64 = (1n << 63n) - 1n
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER)

const ok = (value, next) => ({ ok: true, value, next })
const partial = () => ({ ok: false, partial: true })
const failure = (message) => ({ ok: false, partial: false, error: new Error(`pstream: ${message}`) })
const is_u32 = (value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff
const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const narrow = (value) => (value >= MIN_SAFE && value <= MAX_SAFE ? Number(value) : value)

const concat_bytes = (left, right) => {
  if (left.length === 0) return right.slice()
  const out = new Uint8Array(left.length + right.length)
  out.set(left)
  out.set(right, left.length)
  return out
}

const concat_chunks = (chunks, total) => {
  const out = new Uint8Array(total)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}

const to_offset = (value) => {
  let big = null
  if (typeof value === 'bigint') big = value
  else if (typeof value === 'number' && Number.isSafeInteger(value)) big = BigInt(value)
  if (big === null || big < MIN_I64 || big > MAX_I64) return null
  return big
}

const descriptor_problem = (length, channel, flags) => {
  if (!is_u32(length) || !is_u32(channel) || !is_u32(flags)) return 'descriptor field out of range'
  if (length > FRAME_SIZE_MAX) return 'frame length exceeds limit'
  if (flags === FRAME_FLAG_SHMRELEASE || flags === FRAME_FLAG_SHMREVOKE) {
    return length === 0 ? null : 'shm control frame must be empty'
  }
  if (length === 0) return 'frame payload is empty'
  if (channel === PSTREAM_CHANNEL_PACKET) return flags === 0 ? null : 'packet frame must not carry flags'
  if ((flags & FRAME_FLAG_SEEKMASK) > SEEK_RELATIVE_END) return 'invalid seek mode'
  const shm = (flags & FRAME_FLAG_SHMMASK) >>> 0
  if (shm === 0) return (flags & FRAME_FLAG_SHMWRITABLE) === 0 ? null : 'writable flag without shm data'
  const allowed = (FRAME_FLAG_SHMDATA | FRAME_FLAG_SHMDATA_MEMFD_BLOCK) >>> 0
  if (((shm & (~allowed >>> 0)) >>> 0) !== 0) return 'invalid shm flags'
  if ((shm & FRAME_FLAG_SHMDATA) === 0) return 'invalid shm flags'
  if (length !== PSTREAM_SHM_INFO_SIZE) return 'shm frame must carry shm info'
  return null
}

const fds_problem = (fds) => {
  if (!Array.isArray(fds) || fds.length > MAX_ANCILLARY_FDS) return 'invalid fd list'
  return fds.every((fd) => Number.isInteger(fd) && fd >= 0) ? null : 'invalid fd index'
}

const frame_problem = (frame) => {
  if (!is_object(frame)) return 'frame must be an object'
  if (!(frame.payload instanceof Uint8Array)) return 'frame payload must be bytes'
  const channel = frame.channel ?? PSTREAM_CHANNEL_PACKET
  const flags = frame.flags ?? 0
  const fds = frame.fds ?? []
  return fds_problem(fds) ?? descriptor_problem(frame.payload.length, channel, flags)
}

const write_descriptor_words = (length, channel, hi, lo, flags) => {
  const bytes = new Uint8Array(PSTREAM_DESCRIPTOR_SIZE)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, length, false)
  view.setUint32(4, channel, false)
  view.setUint32(8, hi, false)
  view.setUint32(12, lo, false)
  view.setUint32(16, flags, false)
  return bytes
}

export const encode_descriptor = (descriptor) => {
  if (!is_object(descriptor)) return new Error('pstream: descriptor must be an object')
  const length = descriptor.length
  const channel = descriptor.channel ?? PSTREAM_CHANNEL_PACKET
  const flags = descriptor.flags ?? 0
  const problem = descriptor_problem(length, channel, flags)
  if (problem !== null) return new Error(`pstream: ${problem}`)
  const offset = to_offset(descriptor.offset ?? 0)
  if (offset === null) return new Error('pstream: offset out of range')
  const raw = BigInt.asUintN(64, offset)
  return write_descriptor_words(
    length,
    channel,
    Number((raw >> 32n) & 0xffffffffn),
    Number(raw & 0xffffffffn),
    flags,
  )
}

const read_descriptor_raw = (bytes, at) => {
  if (!(bytes instanceof Uint8Array)) return failure('expected a Uint8Array')
  if (!Number.isInteger(at) || at < 0 || at > bytes.length) return failure('offset out of range')
  if (at + PSTREAM_DESCRIPTOR_SIZE > bytes.length) return partial()
  const view = new DataView(bytes.buffer, bytes.byteOffset + at, PSTREAM_DESCRIPTOR_SIZE)
  return ok(
    {
      length: view.getUint32(0, false),
      channel: view.getUint32(4, false),
      offset_hi: view.getUint32(8, false),
      offset_lo: view.getUint32(12, false),
      flags: view.getUint32(16, false),
    },
    at + PSTREAM_DESCRIPTOR_SIZE,
  )
}

const signed_offset = (hi, lo) => {
  const raw = (BigInt(hi) << 32n) | BigInt(lo)
  return narrow(raw >= U64_SIGN ? raw - U64_MOD : raw)
}

export const decode_descriptor = (bytes, at = 0) => {
  const raw = read_descriptor_raw(bytes, at)
  if (!raw.ok) return raw
  const { length, channel, offset_hi, offset_lo, flags } = raw.value
  return ok({ length, channel, offset: signed_offset(offset_hi, offset_lo), flags }, raw.next)
}

const kind_of = (flags, channel) => {
  if (flags === FRAME_FLAG_SHMRELEASE) return 'shm_release'
  if (flags === FRAME_FLAG_SHMREVOKE) return 'shm_revoke'
  return channel === PSTREAM_CHANNEL_PACKET ? 'packet' : 'memblock'
}

export const packet_frame = (payload, options = {}) => {
  const frame = {
    channel: PSTREAM_CHANNEL_PACKET,
    offset: 0,
    flags: 0,
    payload,
    fds: options?.fds ?? [],
  }
  const problem = frame_problem(frame)
  return problem === null ? frame : new Error(`pstream: ${problem}`)
}

export const encode_frame = (frame) => {
  const problem = frame_problem(frame)
  if (problem !== null) return new Error(`pstream: ${problem}`)
  const payload = frame.payload
  const channel = frame.channel ?? PSTREAM_CHANNEL_PACKET
  const flags = frame.flags ?? 0
  const release = flags === FRAME_FLAG_SHMRELEASE || flags === FRAME_FLAG_SHMREVOKE
  let hi = 0
  let lo = 0
  if (release && frame.block_id !== undefined) {
    if (!is_u32(frame.block_id)) return new Error('pstream: block_id out of range')
    hi = frame.block_id
  } else {
    const offset = to_offset(frame.offset ?? 0)
    if (offset === null) return new Error('pstream: offset out of range')
    const raw = BigInt.asUintN(64, offset)
    hi = Number((raw >> 32n) & 0xffffffffn)
    lo = Number(raw & 0xffffffffn)
  }
  const descriptor = write_descriptor_words(payload.length, channel, hi, lo, flags)
  if (payload.length === 0) return descriptor
  const bytes = new Uint8Array(PSTREAM_DESCRIPTOR_SIZE + payload.length)
  bytes.set(descriptor)
  bytes.set(payload, PSTREAM_DESCRIPTOR_SIZE)
  return bytes
}

export const decode_frame = (bytes, at = 0) => {
  const raw = read_descriptor_raw(bytes, at)
  if (!raw.ok) return raw
  const { length, channel, offset_hi, offset_lo, flags } = raw.value
  const problem = descriptor_problem(length, channel, flags)
  if (problem !== null) return failure(problem)
  if (flags === FRAME_FLAG_SHMRELEASE || flags === FRAME_FLAG_SHMREVOKE) {
    return ok(
      {
        length,
        channel,
        offset: signed_offset(offset_hi, offset_lo),
        flags,
        block_id: offset_hi,
        payload: new Uint8Array(0),
        fds: [],
        kind: kind_of(flags, channel),
      },
      raw.next,
    )
  }
  if (raw.next + length > bytes.length) return partial()
  return ok(
    {
      length,
      channel,
      offset: signed_offset(offset_hi, offset_lo),
      flags,
      payload: bytes.slice(raw.next, raw.next + length),
      fds: [],
      kind: kind_of(flags, channel),
    },
    raw.next + length,
  )
}

export const create_reader = () => {
  let buffer = new Uint8Array(0)
  let base = 0
  let fd_groups = []

  const feed = (bytes, fds = []) => {
    if (!(bytes instanceof Uint8Array)) return new Error('pstream: feed expects a Uint8Array')
    const problem = fds_problem(fds)
    if (problem !== null) return new Error(`pstream: ${problem}`)
    if (fds.length > 0) fd_groups.push({ offset: base + buffer.length, fds: fds.slice() })
    if (bytes.length > 0) buffer = concat_bytes(buffer, bytes)
    return null
  }

  const next = () => {
    if (buffer.length === 0) return partial()
    const decoded = decode_frame(buffer, 0)
    if (!decoded.ok) return decoded
    const frame = decoded.value
    const consumed = decoded.next
    const end = base + consumed
    const matched = []
    let kept = []
    for (const group of fd_groups) {
      if (group.offset >= base && group.offset < end) matched.push(...group.fds)
      else kept.push(group)
    }
    if (matched.length > MAX_ANCILLARY_FDS) return failure('too many ancillary fds')
    fd_groups = kept
    frame.fds = matched
    buffer = consumed >= buffer.length ? new Uint8Array(0) : buffer.slice(consumed)
    base = end
    return { ok: true, value: frame, next: consumed }
  }

  return {
    feed,
    next,
    pending_bytes: () => buffer.length,
  }
}

export const create_writer = () => {
  const queue = []
  let pending = 0

  const write_frame = (frame) => {
    const encoded = encode_frame(frame)
    if (encoded instanceof Error) return encoded
    queue.push({ bytes: encoded, fds: (frame.fds ?? []).slice(), sent: 0, fds_sent: false })
    pending += encoded.length
    return null
  }

  const write_packet = (payload, options = {}) => {
    const frame = packet_frame(payload, options)
    if (frame instanceof Error) return frame
    return write_frame(frame)
  }

  const drain = (limit = Infinity) => {
    if (typeof limit !== 'number' || Number.isNaN(limit) || limit < 0) {
      return new Error('pstream: invalid drain limit')
    }
    const chunks = []
    const ancillaries = []
    let produced = 0
    while (queue.length > 0 && produced < limit) {
      const entry = queue[0]
      const take = Math.min(entry.bytes.length - entry.sent, limit - produced)
      if (take <= 0) break
      if (!entry.fds_sent && entry.fds.length > 0) {
        ancillaries.push({ offset: produced, fds: entry.fds.slice() })
        entry.fds_sent = true
      }
      chunks.push(entry.bytes.subarray(entry.sent, entry.sent + take))
      entry.sent += take
      produced += take
      pending -= take
      if (entry.sent >= entry.bytes.length) queue.shift()
    }
    return { bytes: concat_chunks(chunks, produced), ancillaries }
  }

  return {
    write_frame,
    write_packet,
    drain,
    pending_bytes: () => pending,
  }
}
