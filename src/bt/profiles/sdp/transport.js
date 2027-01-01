import { FD } from 'rt:os'
import { as_bytes, concat_pair as concat, EMPTY, read_u16be } from '../../bytes.js'
import { attempt } from '../../../async.js'
import { is_again, wait_fd } from '../native.js'
const SDP_HEADER_SIZE = 5
export const create_l2cap_exchange = (
  { native, fd, now = Date.now, timeout_ms = 5000, wait = null, recv_size = 4096 } = {},
) => {
  const pause = typeof wait === 'function' ? wait : wait_fd(fd, 10)
  let pending = EMPTY
  const expired = (deadline) => now() >= deadline
  const write_all = async (bytes, deadline) => {
    let sent = 0
    while (sent < bytes.length) {
      if (expired(deadline)) return new Error('sdp: send timed out')
      const result = await attempt(() => native.send(fd, bytes.subarray(sent)))
      if (result instanceof Error) {
        if (is_again(result)) {
          await pause(FD.WRITABLE, Math.max(1, deadline - now()))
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
        const length = read_u16be(pending, 3)
        const total = SDP_HEADER_SIZE + length
        if (pending.length >= total) {
          const frame = pending.slice(0, total)
          pending = pending.slice(total)
          return frame
        }
      }
      if (expired(deadline)) return new Error('sdp: receive timed out')
      const chunk = await attempt(() => native.recv(fd, recv_size))
      if (chunk instanceof Error) {
        if (is_again(chunk)) {
          await pause(FD.READABLE, Math.max(1, deadline - now()))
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
