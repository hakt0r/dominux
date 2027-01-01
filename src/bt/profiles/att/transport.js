import { FD } from 'rt:os'
import { attempt } from '../../../async.js'
import { is_again, wait_fd } from '../native.js'
import { ATT_MTU_DEFAULT, ATT_MTU_MAX, ATT_MTU_MIN, is_att_event } from './constants.js'
import { as_bytes, concat, EMPTY } from '../../bytes.js'
import { decode_prefix, is_variable_op } from './decode.js'
const NEED_MORE = Symbol('att:need-more')
export const create_att_transport = (
  {
    native = null,
    fd,
    mtu = ATT_MTU_DEFAULT,
    now = Date.now,
    timeout_ms = 5000,
    wait = null,
    recv_size = 1024,
  } = {},
) => {
  const pause = typeof wait === 'function' ? wait : wait_fd(fd, 10)
  let pending = EMPTY
  let current_mtu = mtu
  let handler = null
  const call = async (name, ...args) => {
    if (native === null || typeof native?.[name] !== 'function') return new Error(`att: native ${name} is unavailable`)
    return attempt(() => native[name](...args))
  }
  const set_mtu = (value) => {
    if (!Number.isInteger(value) || value < ATT_MTU_MIN || value > ATT_MTU_MAX) {
      return new Error('att: MTU out of range')
    }
    current_mtu = value
    return null
  }
  const check_outgoing = (value) => {
    const bytes = as_bytes(value)
    if (bytes === null) return new Error('att: PDU must be bytes')
    if (bytes.length === 0) return new Error('att: empty PDU')
    if (bytes.length > current_mtu) return new Error('att: PDU exceeds MTU')
    return bytes
  }
  const write_all = async (bytes, deadline) => {
    let sent = 0
    while (sent < bytes.length) {
      if (now() >= deadline) return new Error('att: send timed out')
      const result = await call('send', fd, bytes.subarray(sent))
      if (result instanceof Error) {
        if (is_again(result)) {
          await pause(FD.WRITABLE, Math.max(1, deadline - now()))
          continue
        }
        return result
      }
      const count = Number(result)
      if (!Number.isInteger(count) || count <= 0) return new Error('att: socket send made no progress')
      sent += count
    }
    return null
  }
  const read_chunk = async (deadline) => {
    if (now() >= deadline) return new Error('att: receive timed out')
    const chunk = await call('recv', fd, recv_size)
    if (chunk instanceof Error) return chunk
    const bytes = as_bytes(chunk)
    if (bytes === null) return new Error('att: invalid receive chunk')
    if (bytes.length === 0) return new Error('att: connection closed')
    return bytes
  }
  const peek_chunk = async () => {
    const chunk = await call('recv', fd, recv_size)
    if (chunk instanceof Error) return is_again(chunk) ? null : chunk
    const bytes = as_bytes(chunk)
    if (bytes === null) return new Error('att: invalid receive chunk')
    if (bytes.length === 0) return new Error('att: connection closed')
    return bytes
  }
  const take_frame = async () => {
    const parsed = decode_prefix(pending)
    if (parsed instanceof Error) {
      if (!parsed.incomplete) {
        pending = EMPTY
        return parsed
      }
      return NEED_MORE
    }
    const op = parsed.pdu.op
    if (!is_att_event(op) && is_variable_op(op)) {
      const extra = await peek_chunk()
      if (extra instanceof Error) return extra
      if (extra !== null && !is_att_event(extra[0])) {
        pending = concat([pending, extra])
        return null
      }
      const remaining = pending.slice(parsed.length)
      pending = extra === null ? remaining : concat([remaining, extra])
    } else pending = pending.slice(parsed.length)
    return parsed.pdu
  }
  const read_pdu = async (deadline) => {
    for (;;) {
      if (pending.length > 0) {
        const frame = await take_frame()
        if (frame !== NEED_MORE) {
          if (frame instanceof Error) return frame
          if (frame !== null) return frame
          continue
        }
      }
      if (now() >= deadline) return new Error('att: receive timed out')
      const chunk = await read_chunk(deadline)
      if (chunk instanceof Error) {
        if (is_again(chunk)) {
          await pause(FD.READABLE, Math.max(1, deadline - now()))
          continue
        }
        return chunk
      }
      pending = concat([pending, chunk])
    }
  }
  const dispatch_event = async (pdu) => {
    if (handler === null || !is_att_event(pdu.op)) return null
    const result = await attempt(() => handler(pdu))
    return result instanceof Error ? result : null
  }
  const request = async (value) => {
    const bytes = check_outgoing(value)
    if (bytes instanceof Error) return bytes
    const deadline = now() + timeout_ms
    const sent = await write_all(bytes, deadline)
    if (sent instanceof Error) return sent
    for (;;) {
      const pdu = await read_pdu(deadline)
      if (pdu instanceof Error) return pdu
      if (is_att_event(pdu.op)) {
        const handled = await dispatch_event(pdu)
        if (handled instanceof Error) return handled
        continue
      }
      return pdu.raw
    }
  }
  const send = async (value) => {
    const bytes = check_outgoing(value)
    if (bytes instanceof Error) return bytes
    return write_all(bytes, now() + timeout_ms)
  }
  const poll = async () => {
    let count = 0
    for (;;) {
      if (pending.length > 0) {
        const pdu = await take_frame()
        if (pdu !== NEED_MORE) {
          if (pdu instanceof Error) return pdu
          if (pdu !== null && is_att_event(pdu.op)) {
            const handled = await dispatch_event(pdu)
            if (handled instanceof Error) return handled
            count += 1
          }
          continue
        }
      }
      const chunk = await call('recv', fd, recv_size)
      if (chunk instanceof Error) return is_again(chunk) ? count : chunk
      const bytes = as_bytes(chunk)
      if (bytes === null) return new Error('att: invalid receive chunk')
      if (bytes.length === 0) return new Error('att: connection closed')
      pending = concat([pending, bytes])
    }
  }
  return {
    request,
    send,
    poll,
    set_handler: (value) => {
      handler = typeof value === 'function' ? value : null
    },
    set_mtu,
    mtu: () => current_mtu,
    pending: () => pending.length,
  }
}
