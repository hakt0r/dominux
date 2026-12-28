import { peek_header } from '../dbus/message.js'
import { DEFAULT_MAX_MESSAGE_LENGTH } from './limits.js'

const FIXED_HEADER = 16
const EMPTY = new Uint8Array(0)

const concat = (left, right) => {
  if (left.length === 0) return right
  if (right.length === 0) return left
  const out = new Uint8Array(left.length + right.length)
  out.set(left, 0)
  out.set(right, left.length)
  return out
}

export const create_framer = (options = {}) => {
  const max_length = options.max_length ?? options.maxLength ?? DEFAULT_MAX_MESSAGE_LENGTH
  let buffer = EMPTY
  let failure = null

  const peek = () => {
    if (failure !== null) return failure
    if (buffer.length < FIXED_HEADER) return null
    const header = peek_header(buffer, { max_length })
    if (header instanceof Error) {
      failure = header
      buffer = EMPTY
      return failure
    }
    return header
  }

  const push = (bytes) => {
    if (!(bytes instanceof Uint8Array)) {
      failure = new Error('dbusd: framing input must be a Uint8Array')
      return { frames: [], error: failure }
    }
    if (failure !== null) return { frames: [], error: failure }
    buffer = concat(buffer, bytes)
    const frames = []
    for (;;) {
      if (buffer.length < FIXED_HEADER) break
      const header = peek_header(buffer, { max_length })
      if (header instanceof Error) {
        failure = header
        buffer = EMPTY
        break
      }
      if (buffer.length < header.totalLength) break
      frames.push(buffer.subarray(0, header.totalLength))
      buffer = buffer.subarray(header.totalLength)
    }
    return { frames, error: failure }
  }

  return {
    push,
    peek,
    get pending() {
      return buffer.length
    },
    get error() {
      return failure
    },
  }
}
