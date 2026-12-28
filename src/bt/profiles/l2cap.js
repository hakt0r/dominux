import { DXBT } from '../../backend/bt.js'

const the_error = (error) => error
const noop = () => {}
const sleep = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms)
})

const is_again = (error) => error?.code === DXBT.AGAIN

const ok_or_error = (result, what) => {
  if (result instanceof Error) return result
  const value = typeof result === 'bigint' ? Number(result) : result
  if (typeof value === 'number' && value < 0) {
    const error = new Error(`bt: ${what} failed (${value})`)
    error.code = value
    return error
  }
  return null
}

export const open_native_l2cap = async ({
  native,
  address,
  address_type = 0,
  psm,
  security_level = DXBT.SECURITY_MEDIUM,
}) => {
  if (native === null || native === undefined) return new Error('bt: native backend is unavailable')
  const opened = await Promise.resolve().then(() => native.sock_open(DXBT.PROTO.L2CAP)).catch(the_error)
  if (opened instanceof Error) return opened
  const fd = Number(opened)
  if (!Number.isInteger(fd) || fd < 0) return new Error('bt: invalid L2CAP fd')
  if (security_level !== null) {
    const secured = await Promise.resolve()
      .then(() => native.set_security(fd, security_level))
      .then((result) => ok_or_error(result, 'set security'))
      .catch(the_error)
    if (secured instanceof Error) {
      await Promise.resolve().then(() => native.close(fd)).catch(noop)
      return secured
    }
  }
  const connected = await Promise.resolve()
    .then(() => native.l2cap_connect(fd, String(address), address_type, psm, 0))
    .then((result) => ok_or_error(result, 'l2cap connect'))
    .catch(the_error)
  if (connected instanceof Error) {
    await Promise.resolve().then(() => native.close(fd)).catch(noop)
    return connected
  }
  return fd
}

export const create_native_l2cap_channel = ({
  native,
  fd,
  now = Date.now,
  timeout_ms = 5000,
  wait = () => sleep(1),
  recv_size = 4096,
} = {}) => {
  const handlers = new Set()
  let closed = false

  const deliver = (bytes) => {
    for (const handler of [...handlers]) {
      const result = Promise.resolve().then(() => handler(bytes)).catch(noop)
      result.catch(noop)
    }
  }

  const send = async (bytes) => {
    if (closed) return new Error('bt: l2cap channel is closed')
    const data = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes ?? [])
    const deadline = now() + timeout_ms
    let sent = 0
    while (sent < data.length) {
      if (now() >= deadline) return new Error('bt: l2cap send timed out')
      const result = await Promise.resolve().then(() => native.send(fd, data.subarray(sent))).catch(the_error)
      if (result instanceof Error) {
        if (is_again(result)) {
          await wait()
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
      const chunk = await Promise.resolve().then(() => native.recv(fd, recv_size)).catch(the_error)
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
    const result = await Promise.resolve().then(() => native.close(fd)).catch(the_error)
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
        for (const handler of [...handlers]) {
          Promise.resolve().then(() => handler(bytes)).catch(noop)
        }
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
