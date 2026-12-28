import { create_accumulator, decode_header } from './codec.js'
import { MGMT_EV, decode_event } from './events.js'
import { REQUEST_TIMEOUT_MS, match_reply, request_expired } from './ops.js'
import { named_error } from '../dbus/names.js'

const noop = () => {}
const the_error = (error) => error
const EMPTY = new Uint8Array(0)

const default_schedule = (fn, ms) => {
  const timer = setTimeout(fn, ms)
  return () => clearTimeout(timer)
}

const timeout_error = (entry) => {
  const error = named_error('timeout', `mgmt: ${entry.opcode} timed out`)
  error.opcode = entry.opcode
  error.index = entry.index
  return error
}

const status_error = (event) => {
  const error = named_error(event.error ?? 'org.bluez.Error.Failed', `mgmt: command 0x${event.opcode.toString(16)} failed`)
  error.status = event.status
  error.opcode = event.opcode
  error.index = event.index
  error.event = event
  return error
}

const is_reply = (event) => event.event === MGMT_EV.CMD_COMPLETE || event.event === MGMT_EV.CMD_STATUS

export const create_mgmt_client = ({
  transport,
  now = Date.now,
  timeout_ms = REQUEST_TIMEOUT_MS,
  schedule = default_schedule,
  on_event = noop,
  on_error = noop,
} = {}) => {
  const accumulator = create_accumulator()
  const pending = []
  let off_data = null
  let closed = false

  const clear_entry = (entry) => {
    if (typeof entry.cancel === 'function') entry.cancel()
    entry.cancel = null
  }

  const remove_entry = (entry) => {
    const at = pending.indexOf(entry)
    if (at >= 0) pending.splice(at, 1)
    clear_entry(entry)
  }

  const expire = (at = now()) => {
    const expired = pending.filter((entry) => request_expired(entry, at, timeout_ms))
    for (const entry of expired) {
      remove_entry(entry)
      entry.resolve(timeout_error(entry))
    }
    return expired.length
  }

  const arm = (entry) => {
    entry.cancel = schedule(() => {
      expire(now())
      if (pending.includes(entry)) arm(entry)
    }, entry.timeout_ms)
  }

  const settle = (event, at) => {
    if (!is_reply(event)) return false
    expire(at)
    const entry = pending.find((candidate) => match_reply(candidate, event, at, timeout_ms))
    if (entry === undefined) return false
    remove_entry(entry)
    entry.resolve(event.status === 0 ? event : status_error(event))
    return true
  }

  const ingest = (chunk) => {
    if (closed) return 0
    const frames = accumulator.push(chunk)
    if (frames instanceof Error) {
      accumulator.reset()
      on_error(frames)
      return frames
    }
    const errors = []
    let count = 0
    for (const frame of frames) {
      const event = decode_event(frame.opcode, frame.index, frame.payload)
      if (event instanceof Error) {
        errors.push(event)
        on_error(event)
        continue
      }
      count += 1
      settle(event, now())
      on_event(event)
    }
    return count === 0 && errors.length > 0 ? errors[0] : count
  }

  const request = async (frame, options = {}) => {
    if (closed) return new Error('mgmt: the client is closed')
    if (!(frame instanceof Uint8Array)) return new Error('mgmt: request frame must be a Uint8Array')
    const header = decode_header(frame)
    if (header instanceof Error) return header
    if (transport === null || typeof transport?.send !== 'function') return new Error('mgmt: no transport')
    const lifetime = options.timeout_ms ?? timeout_ms
    const entry = {
      opcode: header.opcode,
      index: header.index,
      sent_at: now(),
      timeout_ms: lifetime,
      resolve: null,
      cancel: null,
    }
    const { promise, resolve } = Promise.withResolvers()
    promise.catch(noop)
    entry.resolve = resolve
    pending.push(entry)
    arm(entry)
    const sent = await Promise.resolve().then(() => transport.send(frame)).catch(the_error)
    if (sent instanceof Error) {
      remove_entry(entry)
      return sent
    }
    return promise
  }

  const tick = (at = now()) => expire(at)

  const start = () => {
    if (closed) return new Error('mgmt: the client is closed')
    if (off_data !== null) return true
    const subscribe = transport?.on_data ?? transport?.subscribe
    if (typeof subscribe === 'function') {
      const off = subscribe((chunk) => {
        ingest(chunk instanceof Uint8Array ? chunk : EMPTY)
      })
      off_data = typeof off === 'function' ? off : () => {}
    }
    return true
  }

  const close = () => {
    if (closed) return
    closed = true
    for (const entry of pending.splice(0)) {
      clear_entry(entry)
      entry.resolve(new Error('mgmt: the client is closed'))
    }
    if (off_data !== null) off_data()
    off_data = null
  }

  return {
    start,
    close,
    ingest,
    request,
    command: request,
    tick,
    get pending() {
      return pending.length
    },
    get closed() {
      return closed
    },
  }
}

export const create_client = create_mgmt_client
