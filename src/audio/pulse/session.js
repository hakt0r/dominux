// session — per-connection pstream framing, handshake, dispatch and bounded output.

import { create_server_handshake, step_handshake } from './auth.js'
import { COMMAND_REGISTER_MEMFD_SHMID } from './constants.js'
import { create_reader, create_writer } from './pstream.js'
import { parse_register_memfd_payload } from './shm.js'
import { create_reader as tag_reader } from './tagstruct.js'

const the_error = (error) => error
const is_shm_control = (frame) => frame.kind === 'shm_release' || frame.kind === 'shm_revoke'

export const create_session = (options = {}) => {
  let handshake = create_server_handshake(options.handshake ?? {})
  if (handshake instanceof Error) return handshake
  const max_outbox = Number.isInteger(options.max_outbox) && options.max_outbox > 0
    ? options.max_outbox
    : 256 * 1024
  const reader = create_reader()
  const writer = create_writer()
  let outbuf = { bytes: new Uint8Array(0), ancillaries: [] }
  let phase = handshake.phase
  let version = handshake.version
  let raw_version = handshake.raw_version
  let shm = handshake.shm
  let memfd = handshake.memfd
  let closing = false
  let closed = false
  let overflowed = false
  let close_reason = null
  let next_playback = 0
  let next_record = 0
  let ready_notified = false
  const session = {
    client_index: handshake.client_index,
    client: options.client ?? null,
    handshake,
    shm_registered: null,
    client_shm: new Map(),
    get phase() {
      return phase
    },
    get version() {
      return version
    },
    get raw_version() {
      return raw_version
    },
    get shm() {
      return shm
    },
    get memfd() {
      return memfd
    },
    get closing() {
      return closing
    },
    get closed() {
      return closed
    },
    get overflowed() {
      return overflowed
    },
    get close_reason() {
      return close_reason
    },
  }

  const pending_bytes = () => writer.pending_bytes() + outbuf.bytes.length

  const enforce_limit = () => {
    if (pending_bytes() <= max_outbox) return null
    overflowed = true
    closing = true
    close_reason = new Error('audio: client output queue overflow')
    return close_reason
  }

  const queue_payload = (payload, queue_options = {}) => {
    if (closed) return new Error('audio: session is closed')
    if (overflowed) return close_reason
    const failure = writer.write_packet(payload, { fds: queue_options?.fds ?? [] })
    if (failure instanceof Error) return failure
    return enforce_limit()
  }

  const queue_frame = (frame) => {
    if (closed) return new Error('audio: session is closed')
    if (overflowed) return close_reason
    const failure = writer.write_frame(frame)
    if (failure instanceof Error) return failure
    return enforce_limit()
  }

  const sync_handshake = (next) => {
    if (next === null || next === undefined) return
    phase = next.phase
    if (Number.isInteger(next.version) && next.version > 0) version = next.version
    if (Number.isInteger(next.raw_version) && next.raw_version > 0) raw_version = next.raw_version
    shm = next.shm === true
    memfd = next.memfd === true
  }

  const close_now = (reason) => {
    closed = true
    closing = true
    close_reason = reason instanceof Error ? reason : new Error(String(reason))
    return { ok: false, close: true, error: close_reason }
  }

  const request_close = (reason = null) => {
    closing = true
    if (reason instanceof Error) close_reason = reason
    return null
  }

  const handle_ready = async () => {
    if (ready_notified) return null
    ready_notified = true
    if (typeof options.on_ready !== 'function') return null
    const result = await Promise.resolve().then(() => options.on_ready(session)).catch(the_error)
    return result instanceof Error ? result : null
  }

  const record_client_shm = (registration, fds = []) => {
    session.client_shm.set(registration.shm_id, {
      shm_id: registration.shm_id,
      tag: registration.tag,
      fds: Array.isArray(fds) ? fds.slice() : [],
    })
  }

  const is_shm_register_payload = (payload) => {
    if (!(payload instanceof Uint8Array) || payload.length < 5) return false
    const reader = tag_reader(payload)
    const command = reader.read_u32()
    return command.ok && command.value === COMMAND_REGISTER_MEMFD_SHMID
  }

  const handle_packet = async (frame) => {
    if (phase !== 'ready') {
      const result = step_handshake(handshake, frame.payload)
      if (result.state) {
        handshake = result.state
        session.handshake = result.state
        sync_handshake(result.state)
      }
      if (result.shm_register !== undefined) {
        record_client_shm(result.shm_register, frame.fds)
      }
      if (result.reply !== null && result.reply !== undefined) {
        const failure = queue_payload(result.reply)
        if (failure instanceof Error) return close_now(failure)
      }
      if (!result.ok) {
        if (result.partial) return close_now(new Error('audio: incomplete handshake message'))
        return close_now(result.error ?? new Error('audio: handshake failed'))
      }
      if (result.state?.phase === 'ready') {
        const failure = await handle_ready()
        if (failure instanceof Error) return close_now(failure)
      }
      if (overflowed) return close_now(close_reason)
      return { ok: true }
    }
    if (is_shm_register_payload(frame.payload)) {
      const registration = parse_register_memfd_payload(frame.payload)
      if (registration instanceof Error) return close_now(registration)
      record_client_shm(registration, frame.fds)
      return { ok: true }
    }
    if (typeof options.dispatch !== 'function') return close_now(new Error('audio: no dispatcher'))
    const result = await Promise.resolve()
      .then(() => options.dispatch(session, frame.payload))
      .catch(the_error)
    if (result instanceof Error) return close_now(result)
    if (result === null || result === undefined || typeof result !== 'object') {
      return close_now(new Error('audio: dispatch returned no result'))
    }
    if (result.protocol_error === true) {
      return close_now(new Error('audio: malformed protocol request'))
    }
    if (result.reply !== null && result.reply !== undefined) {
      const failure = queue_payload(result.reply)
      if (failure instanceof Error) return close_now(failure)
    }
    if (result.close === true) {
      request_close(new Error('audio: client requested exit'))
      return { ok: true, close: false }
    }
    if (overflowed) return close_now(close_reason)
    return { ok: true }
  }

  const process_frame = async (frame) => {
    if (frame.kind === 'packet') return handle_packet(frame)
    if (phase !== 'ready') return close_now(new Error('audio: non-packet frame before handshake'))
    if (is_shm_control(frame)) {
      if (typeof options.on_shm === 'function') {
        const failure = await Promise.resolve().then(() => options.on_shm(session, frame)).catch(the_error)
        if (failure instanceof Error) return close_now(failure)
      }
      return { ok: true }
    }
    if (typeof options.on_memblock === 'function') {
      await Promise.resolve().then(() => options.on_memblock(session, frame)).catch(the_error)
    }
    if (overflowed) return close_now(close_reason)
    return { ok: true }
  }

  const feed = async (bytes, fds = []) => {
    if (closed) return { ok: false, close: true, error: close_reason ?? new Error('audio: session closed') }
    if (closing && overflowed) return close_now(close_reason)
    const fed = reader.feed(bytes, fds)
    if (fed instanceof Error) return close_now(fed)
    let frames = 0
    for (;;) {
      const next = reader.next()
      if (!next.ok) {
        if (next.partial) break
        return close_now(next.error)
      }
      frames += 1
      const outcome = await process_frame(next.value)
      if (outcome.close === true) return outcome
      if (closing && overflowed) return close_now(close_reason)
      if (closing) break
    }
    return { ok: true, frames, closing, pending_bytes: pending_bytes() }
  }

  const flush = async (transport, handle, limit) => {
    if (outbuf.bytes.length === 0) {
      const chunk = writer.drain(limit)
      if (chunk instanceof Error) return chunk
      outbuf = { bytes: chunk.bytes, ancillaries: chunk.ancillaries }
    }
    if (outbuf.bytes.length === 0) return 0
    const result = await Promise.resolve()
      .then(() => transport.write(handle, outbuf.bytes, outbuf.ancillaries))
      .catch(the_error)
    if (result instanceof Error) return result
    if (!Number.isInteger(result) || result < 0) return new Error('audio: invalid transport write result')
    if (result === 0) return 0
    const written = Math.min(result, outbuf.bytes.length)
    outbuf = {
      bytes: outbuf.bytes.slice(written),
      ancillaries: outbuf.ancillaries
        .filter((entry) => entry.offset >= written)
        .map((entry) => ({ offset: entry.offset - written, fds: entry.fds })),
    }
    return written
  }

  const allocate_channel = (direction) => {
    if (direction === 'record') {
      const value = next_record
      next_record += 1
      return value
    }
    const value = next_playback
    next_playback += 1
    return value
  }

  Object.assign(session, {
    queue_payload,
    queue_frame,
    pending_bytes,
    feed,
    flush,
    allocate_channel,
    request_close,
    close_now,
  })
  return session
}
