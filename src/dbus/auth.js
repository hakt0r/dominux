import { readFile } from 'rt:io'
import { the_error } from '../async.js'
import { concat_bytes } from './socket.js'
const BEGIN = 'BEGIN\r\n'
const AUTH_TIMEOUT_MS = 5000
const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const hex_of = (text) => [...ENCODER.encode(text)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
const read_uid = async () => {
  const status = await readFile('/proc/self/status', { encoding: 'utf8' }).catch(the_error)
  if (status instanceof Error) return null
  const match = /^Uid:\s*(\d+)/m.exec(status)
  return match === null ? null : Number(match[1])
}
const take_line = (buffer) => {
  const end = buffer.indexOf(10)
  if (end < 0) return null
  return { text: DECODER.decode(buffer.subarray(0, end)).replace(/\r$/, ''), rest: buffer.subarray(end + 1) }
}
const send_text = (transport, text) => transport.send(ENCODER.encode(text)).catch(the_error)
const next_line = async (transport, state) => {
  for (;;) {
    const line = take_line(state.buffer)
    if (line !== null) {
      state.buffer = line.rest
      return line.text
    }
    if (transport.closed === true) return new Error('dbus: the bus closed the connection during authentication')
    const left = state.deadline - Date.now()
    if (left <= 0) return new Error('dbus: authentication timed out')
    const step = typeof transport.wait_readable === 'function'
      ? () => transport.wait_readable(left)
      : () => transport.pump_readable()
    const waited = await Promise.resolve().then(step).catch(the_error)
    if (waited instanceof Error) return waited
    const fresh = transport.take()
    if (fresh.length > 0) state.buffer = concat_bytes([state.buffer, fresh])
  }
}
const enter_unix = async (transport, state) => {
  if (!state.unix_fd) return null
  const negotiate = await send_text(transport, 'NEGOTIATE_UNIX_FD\r\n')
  if (negotiate instanceof Error) return negotiate
  const answer = await next_line(transport, state)
  if (answer instanceof Error) return answer
  return answer === 'AGREE_UNIX_FD' ? null : new Error(`dbus: unix fd negotiation failed: ${answer}`)
}
const exchange = async (transport, state) => {
  let used_empty = false
  const started = await send_text(
    transport,
    String.fromCharCode(0) + (state.hex === '' ? 'AUTH EXTERNAL\r\n' : `AUTH EXTERNAL ${state.hex}\r\n`),
  )
  if (started instanceof Error) return started
  for (;;) {
    const reply = await next_line(transport, state)
    if (reply instanceof Error) return reply
    const verb = reply.split(' ')[0]
    if (verb === 'OK') {
      const guid = reply.slice(2).trim()
      const negotiated = await enter_unix(transport, state)
      if (negotiated instanceof Error) return negotiated
      const begun = await send_text(transport, BEGIN)
      if (begun instanceof Error) return begun
      transport.unread(state.buffer)
      state.buffer = new Uint8Array(0)
      return { guid, unix_fd: state.unix_fd }
    }
    if (verb === 'DATA') {
      const answered = await send_text(transport, state.hex === '' ? 'DATA\r\n' : `DATA ${state.hex}\r\n`)
      if (answered instanceof Error) return answered
      continue
    }
    if (verb === 'REJECTED' && state.hex !== '' && !used_empty) {
      used_empty = true
      const retried = await send_text(transport, 'AUTH EXTERNAL\r\n')
      if (retried instanceof Error) return retried
      continue
    }
    return new Error(`dbus: authentication rejected: ${reply}`)
  }
}
export const authenticate = async (transport, options = {}) => {
  const uid = options.uid === undefined ? await read_uid() : options.uid
  const state = {
    buffer: new Uint8Array(0),
    hex: uid === null || uid === undefined ? '' : hex_of(String(uid)),
    unix_fd: options.unix_fd === true,
    deadline: Date.now() + (options.timeout ?? AUTH_TIMEOUT_MS),
  }
  try {
    return await exchange(transport, state)
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error))
  }
}
