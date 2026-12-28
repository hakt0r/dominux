import { DXBT } from '../../../backend/bt.js'

const EMPTY = new Uint8Array(0)
const SDP_HEADER_SIZE = 5
const the_error = (error) => error
const sleep = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms)
})

const u16be_at = (bytes, offset) => (bytes[offset] << 8) | bytes[offset + 1]

const as_bytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (Array.isArray(value)) return Uint8Array.from(value)
  return null
}

const is_again = (error) => error?.code === DXBT.AGAIN

const concat = (left, right) => {
  if (left.length === 0) return right
  const out = new Uint8Array(left.length + right.length)
  out.set(left, 0)
  out.set(right, left.length)
  return out
}

export const create_l2cap_exchange = ({
  native,
  fd,
  now = Date.now,
  timeout_ms = 5000,
  wait = () => sleep(1),
  recv_size = 4096,
} = {}) => {
  let pending = EMPTY

  const expired = (deadline) => now() >= deadline

  const write_all = async (bytes, deadline) => {
    let sent = 0
    while (sent < bytes.length) {
      if (expired(deadline)) return new Error('sdp: send timed out')
      const result = await Promise.resolve().then(() => native.send(fd, bytes.subarray(sent))).catch(the_error)
      if (result instanceof Error) {
        if (is_again(result)) {
          await wait()
          continue
        }
        return result
      }
      const count = Number(result)
      if (!Number.isInteger(count) || count <= 0) return new Error('sdp: socket send made no progress')
      sent += count
    }
    return null
  }

  const read_exact = async (deadline) => {
    for (;;) {
      if (pending.length >= SDP_HEADER_SIZE) {
        const length = u16be_at(pending, 3)
        const total = SDP_HEADER_SIZE + length
        if (pending.length >= total) {
          const frame = pending.slice(0, total)
          pending = pending.slice(total)
          return frame
        }
      }
      if (expired(deadline)) return new Error('sdp: receive timed out')
      const chunk = await Promise.resolve().then(() => native.recv(fd, recv_size)).catch(the_error)
      if (chunk instanceof Error) {
        if (is_again(chunk)) {
          await wait()
          continue
        }
        return chunk
      }
      const bytes = as_bytes(chunk)
      if (bytes === null) return new Error('sdp: invalid receive chunk')
      if (bytes.length === 0) return new Error('sdp: connection closed')
      pending = concat(pending, bytes)
    }
  }

  return async (frame) => {
    const bytes = as_bytes(frame)
    if (bytes === null) return new Error('sdp: request must be bytes')
    const deadline = now() + timeout_ms
    const sent = await write_all(bytes, deadline)
    if (sent instanceof Error) return sent
    return read_exact(deadline)
  }
}
