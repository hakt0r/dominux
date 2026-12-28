import { peek_header } from '../dbus/message.js'
import { DEFAULT_MAX_MESSAGE_LENGTH } from './limits.js'
import { concat_bytes } from './util.js'
const FIXED_HEADER = 16
const EMPTY = new Uint8Array(0)
export const create_framer = (options = {}) => {
  const max_length = options.max_length ?? options.maxLength ?? DEFAULT_MAX_MESSAGE_LENGTH
  let buffer = EMPTY
  let failure = null
  const fail_with = (error) => {
    failure = error
    buffer = EMPTY
    return failure
  }
  const peek = () => {
    if (failure !== null) return failure
    if (buffer.length < FIXED_HEADER) return null
    const header = peek_header(buffer, { max_length })
    return header instanceof Error ? fail_with(header) : header
  }
  const push = (bytes) => {
    if (!(bytes instanceof Uint8Array)) {
      failure = new Error('dbusd: framing input must be a Uint8Array')
      return { frames: [], error: failure }
    }
    if (failure !== null) return { frames: [], error: failure }
    buffer = concat_bytes([buffer, bytes])
    const frames = []
    for (;;) {
      if (buffer.length < FIXED_HEADER) break
      const header = peek_header(buffer, { max_length })
      if (header instanceof Error) {
        fail_with(header)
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
