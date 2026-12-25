// askpass — systemd's ask-password files and the datagram answer. The parser
// and the prompt are pure; only `send_answer` touches rt:ffi.

import { dlopen, writeMemory } from 'rt:ffi'
import { readDir, readFile, remove, stat } from 'rt:io'
import { keysym_for } from 'rt:x11/server/keymap.js'
import { keysym_utf8 } from 'rt:x11/server/ext/xkb-compose.js'

const ASK_DIR = '/run/systemd/ask-password'
const LIBC = 'libc.so.6'
const POLL_MS = 1000
const AF_UNIX = 1
const SOCK_DGRAM = 2
const SUN_PATH = 108
const ADDRESS_BYTES = 2 + SUN_PATH
const ESCAPE = 9
const BACKSPACE = 22
const RETURN = 36
const KP_ENTER = 104

const FIELDS = Object.freeze({ Message: 'message', Socket: 'socket', PID: 'pid', Id: 'id' })
const encoder = new TextEncoder()
const the_error = (error) => error
const the_null = () => null
const the_empty = () => []
const noop = () => {}
const default_log = (message) => console.error(message)

const name_of = (entry) => (typeof entry === 'string' ? entry : String(entry?.name ?? ''))
const is_ask_file = (name) => /^ask\.[^/]+$/.test(name)
const ask_dir = (dir) => String(dir).replace(/\/+$/, '')

export const parse_ask_file = (text) => {
  const fields = {}
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.replace(/\r$/, '')
    const cut = line.indexOf('=')
    if (cut <= 0) continue
    const key = FIELDS[line.slice(0, cut).trim()]
    if (key !== undefined) fields[key] = line.slice(cut + 1)
  }
  if (typeof fields.socket !== 'string' || fields.socket === '') return null
  const pid = Number.parseInt(fields.pid ?? '', 10)
  return {
    message: fields.message ?? 'Password required',
    socket: fields.socket,
    pid: Number.isInteger(pid) ? pid : 0,
    id: fields.id ?? '',
  }
}

export const frame_answer = (password) => `${String(password ?? '').replace(/[\r\n]+/g, '')}\n`

export const create_prompt = ({ message = 'Password required', socket = '', pid = 0, id = '', file = '' } = {}) => {
  let value = ''
  let done = null
  return {
    message,
    socket,
    pid,
    id,
    file,
    get value() {
      return value
    },
    get masked() {
      return '*'.repeat(value.length)
    },
    get done() {
      return done
    },
    type(text) {
      if (done === null) value += String(text ?? '')
      return this
    },
    backspace() {
      if (done === null) value = value.slice(0, -1)
      return this
    },
    submit() {
      if (done === null) done = 'submit'
      return this
    },
    cancel() {
      if (done === null) {
        value = ''
        done = 'cancel'
      }
      return this
    },
    answer() {
      return done === 'cancel' ? '\n' : frame_answer(value)
    },
  }
}

const level_of = ({ state, shift }) => {
  if (Number.isInteger(state)) return ((state & 0x01) !== 0 ? 1 : 0) | ((state & 0x80) !== 0 ? 2 : 0)
  return shift === true ? 1 : 0
}

const printable_text = (text) =>
  [...String(text ?? '')].filter((character) => character >= ' ' && character !== '\u007f').join('')

export const apply_key = (prompt, { keycode, pressed, shift, state, keyval, text } = {}) => {
  if (prompt.done !== null || pressed !== true) return prompt
  if (keycode === ESCAPE) return prompt.cancel()
  if (keycode === RETURN || keycode === KP_ENTER) return prompt.submit()
  if (keycode === BACKSPACE) return prompt.backspace()
  const provided = Number(keyval)
  const symbol = Number.isInteger(provided) && provided !== 0
    ? provided
    : keysym_for(Number(keycode), level_of({ state, shift }))
  const composed = typeof text === 'string' && text !== '' ? text : keysym_utf8(symbol)
  const typed = printable_text(composed)
  if (typed !== '') prompt.type(typed)
  return prompt
}

export const unix_address = (path) => {
  const bytes = new Uint8Array(ADDRESS_BYTES)
  new DataView(bytes.buffer).setUint16(0, AF_UNIX, true)
  const encoded = encoder.encode(String(path ?? ''))
  const length = Math.min(encoded.length, SUN_PATH - 1)
  bytes.set(encoded.subarray(0, length), 2)
  return bytes.subarray(0, 2 + length + 1)
}

const resolve_calls = async (lib) => {
  const [socket, connect, write, close, malloc, free, send] = await Promise.all([
    lib.symbol('socket', 'i32(i32,i32,i32)'),
    lib.symbol('connect', 'i32(i32,ptr,i32)'),
    lib.symbol('write', 'i64(i32,ptr,i64)'),
    lib.symbol('close', 'i32(i32)'),
    lib.symbol('malloc', 'ptr(i64)'),
    lib.symbol('free', 'void(ptr)'),
    lib.symbol('send', 'i64(i32,ptr,i64,i32)').catch(the_null),
  ])
  return {
    socket: (domain, type, protocol) => socket.call(domain, type, protocol),
    connect: (fd, address, length) => connect.call(fd, address, length),
    write: (fd, buffer, length) => write.call(fd, buffer, length),
    close: (fd) => close.call(fd),
    malloc: (size) => malloc.call(size),
    free: (ptr) => free.call(ptr),
    send: send === null ? null : (fd, buffer, length, flags) => send.call(fd, buffer, length, flags),
  }
}

const write_packet = async (calls, fd, bytes) => {
  const buffer = await calls.malloc(BigInt(bytes.length))
  await writeMemory(buffer, bytes)
  const wrote = calls.send === null
    ? await calls.write(fd, buffer, BigInt(bytes.length))
    : await calls.send(fd, buffer, BigInt(bytes.length), 0)
  await calls.free(buffer)
  const written = Number(wrote)
  return written === bytes.length ? written : new Error(`dominux: ask-password send failed with ${written}`)
}

export const send_answer = async (socketPath, payload, load = dlopen) => {
  if (typeof socketPath !== 'string' || socketPath === '') return new Error('dominux: ask-password socket is missing')
  const lib = await load(LIBC).catch(the_error)
  if (lib instanceof Error) return lib
  const calls = await resolve_calls(lib).catch(the_error)
  if (calls instanceof Error) {
    await lib.close().catch(noop)
    return calls
  }
  const fd = Number(await calls.socket(AF_UNIX, SOCK_DGRAM, 0))
  if (fd < 0) {
    await lib.close().catch(noop)
    return new Error('dominux: ask-password socket(AF_UNIX) failed')
  }
  const address = unix_address(socketPath)
  const addressPtr = await calls.malloc(BigInt(address.length))
  await writeMemory(addressPtr, address)
  const connected = Number(await calls.connect(fd, addressPtr, address.length))
  await calls.free(addressPtr)
  const bytes = typeof payload === 'string' ? encoder.encode(payload) : payload
  const written = connected < 0 ? new Error('dominux: ask-password connect(AF_UNIX) failed') : await write_packet(calls, fd, bytes)
  await calls.close(fd).catch(noop)
  await lib.close().catch(noop)
  return written
}

export const create_askpass = ({
  dir = ASK_DIR,
  now = () => Date.now(),
  read_dir = readDir,
  read_file = readFile,
  remove_file = remove,
  stat_file = stat,
  send = send_answer,
  log = default_log,
  poll_ms = POLL_MS,
} = {}) => {
  const seen = new Set()
  const reported = new Set()
  let current = null
  let lastPoll = -Infinity
  let scanning = false

  const report = (key, message) => {
    if (reported.has(key)) return null
    reported.add(key)
    log(message)
    return null
  }

  const deliver = async (prompt) => {
    const sent = await Promise.resolve(send(prompt.socket, prompt.answer())).catch(the_error)
    if (sent instanceof Error) report(`${prompt.id}:${prompt.socket}`, `dominux: ask-password: ${sent.message}`)
    await Promise.resolve(remove_file(prompt.file)).catch(the_null)
    return null
  }

  const finish = (prompt) => {
    current = null
    deliver(prompt).catch(noop)
    return true
  }

  const open_prompt = async (name) => {
    const file = `${ask_dir(dir)}/${name}`
    const text = await Promise.resolve(read_file(file, { encoding: 'utf8' })).catch(the_null)
    if (text === null) {
      report(`read:${name}`, `dominux: ask-password: cannot read ${file}`)
      return null
    }
    const parsed = parse_ask_file(text)
    if (parsed === null) {
      report(`parse:${name}`, `dominux: ask-password: ${file} has no Socket`)
      return null
    }
    const reachable = await Promise.resolve(stat_file(parsed.socket)).catch(the_null)
    if (reachable === null) {
      report(`socket:${parsed.socket}`, `dominux: ask-password: socket ${parsed.socket} is missing`)
      return null
    }
    current = create_prompt({ ...parsed, id: parsed.id || name, file })
    return current
  }

  const scan = async () => {
    const entries = await Promise.resolve(read_dir(dir)).catch(the_empty)
    const names = (Array.isArray(entries) ? entries : []).map(name_of).filter(is_ask_file).sort()
    for (const name of names) {
      if (seen.has(name)) continue
      seen.add(name)
      const opened = await open_prompt(name)
      if (opened !== null) return opened
    }
    return null
  }

  const poll = (t = now()) => {
    if (current !== null || scanning === true) return Promise.resolve(null)
    if (t - lastPoll < poll_ms) return Promise.resolve(null)
    lastPoll = t
    scanning = true
    return scan()
      .catch(the_error)
      .then((result) => {
        scanning = false
        return result instanceof Error ? null : result
      })
  }

  const handle_key = (key) => {
    if (current === null) return false
    apply_key(current, key)
    if (current.done !== null) finish(current)
    return true
  }

  return {
    poll,
    handle_key,
    dismiss() {
      current = null
      return true
    },
    cancel() {
      return handle_key({ keycode: ESCAPE, pressed: true })
    },
    submit() {
      return handle_key({ keycode: RETURN, pressed: true })
    },
    get active() {
      return current !== null
    },
    get message() {
      return current === null ? null : current.message
    },
    get masked() {
      return current === null ? '' : current.masked
    },
  }
}
