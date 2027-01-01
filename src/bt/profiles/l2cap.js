import { DXBT } from '../../backend/bt.js'
import { FD } from 'rt:os'
import { attempt, noop } from '../../async.js'
import { is_again, ok_or_error, wait_fd } from './native.js'
export const open_native_l2cap = async (
  { native, address, address_type = 0, psm, security_level = DXBT.SECURITY_MEDIUM },
) => {
  if (native === null || native === undefined) return new Error('bt: native backend is unavailable')
  const opened = await attempt(() => native.sock_open(DXBT.PROTO.L2CAP))
  if (opened instanceof Error) return opened
  const fd = Number(opened)
  if (!Number.isInteger(fd) || fd < 0) return new Error('bt: invalid L2CAP fd')
  if (security_level !== null) {
    const secured = await attempt(() => native.set_security(fd, security_level))
      .then((result) => ok_or_error(result, 'set security'))
    if (secured instanceof Error) {
      await attempt(() => native.close(fd)).catch(noop)
      return secured
    }
  }
  const connected = await attempt(() => native.l2cap_connect(fd, String(address), address_type, psm, 0))
    .then((result) => ok_or_error(result, 'l2cap connect'))
  if (connected instanceof Error) {
    await attempt(() => native.close(fd)).catch(noop)
    return connected
  }
  return fd
}
export const create_native_l2cap_channel = (
  { native, fd, now = Date.now, timeout_ms = 5000, wait = null, recv_size = 4096 } = {},
) => {
  const pause = typeof wait === 'function' ? wait : wait_fd(fd, 10)
  const handlers = new Set()
  let closed = false
  const deliver = (bytes) => {
    for (const handler of [...handlers]) {
      attempt(() => handler(bytes)).catch(noop)
    }
  }
  const send = async (bytes) => {
    if (closed) return new Error('bt: l2cap channel is closed')
    const data = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes ?? [])
    const deadline = now() + timeout_ms
    let sent = 0
    while (sent < data.length) {
      if (now() >= deadline) return new Error('bt: l2cap send timed out')
      const result = await attempt(() => native.send(fd, data.subarray(sent)))
      if (result instanceof Error) {
        if (is_again(result)) {
          await pause(FD.WRITABLE, Math.max(1, deadline - now()))
          continue
        }
        return result
      }
      const count = Number(result)
      if (!Number.isInteger(count) || count <= 0) return new Error('bt: l2cap send made no progress')
      sent += count
    }
    return null
  }
  const pump = async () => {
    if (closed) return 0
    let total = 0
    for (;;) {
      const chunk = await attempt(() => native.recv(fd, recv_size))
      if (chunk instanceof Error) {
        if (is_again(chunk)) return total
        return chunk
      }
      const bytes = chunk instanceof Uint8Array ? chunk : null
      if (bytes === null) return total
      if (bytes.length === 0) return total
      total += bytes.length
      deliver(bytes)
    }
  }
  const close = async () => {
    if (closed) return null
    closed = true
    handlers.clear()
    const result = await attempt(() => native.close(fd))
    return result instanceof Error ? result : null
  }
  return {
    fd,
    closed: () => closed,
    send,
    pump,
    on_data: (handler) => {
      handlers.add(handler)
      return () => {
        handlers.delete(handler)
      }
    },
    close,
  }
}
export const create_memory_channel_pair = () => {
  const make = (peer_ref) => {
    const handlers = new Set()
    let closed = false
    const channel = {
      get peer() {
        return peer_ref.peer
      },
      closed: () => closed,
      async send(bytes) {
        if (closed) return new Error('bt: channel is closed')
        const data = bytes instanceof Uint8Array ? bytes.slice() : Uint8Array.from(bytes ?? [])
        const peer = peer_ref.peer
        if (peer === null || peer.closed()) return new Error('bt: peer channel is closed')
        peer.deliver(data)
        return null
      },
      deliver(bytes) {
        for (const handler of [...handlers]) attempt(() => handler(bytes)).catch(noop)
      },
      pump: async () => 0,
      on_data: (handler) => {
        handlers.add(handler)
        return () => {
          handlers.delete(handler)
        }
      },
      close: async () => {
        closed = true
        handlers.clear()
        return null
      },
    }
    return channel
  }
  const first_ref = { peer: null }
  const second_ref = { peer: null }
  const first = make(first_ref)
  const second = make(second_ref)
  first_ref.peer = second
  second_ref.peer = first
  return [first, second]
}
