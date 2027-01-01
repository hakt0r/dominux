import { readDir, readFile, remove, stat } from 'rt:io'
import { unix } from 'rt:net'
import { keysym_for } from 'rt:x11/server/keymap.js'
import { keysym_utf8 } from 'rt:x11/server/ext/xkb-compose.js'
import { as_empty_array, attempt, noop, the_error, the_null } from '../async.js'
const ASK_DIR = '/run/systemd/ask-password', POLL_MS = 1000, AF_UNIX = 1, SEND_TIMEOUT_MS = 5000
const SUN_PATH = 108, ADDRESS_BYTES = 2 + SUN_PATH, ESCAPE = 9, BACKSPACE = 22, RETURN = 36, KP_ENTER = 104
const FIELDS = Object.freeze({ Message: 'message', Socket: 'socket', PID: 'pid', Id: 'id' })
const encoder = new TextEncoder()
let abstract_counter = 0
const default_log = (message) => console.error(message)
const name_of = (entry) => (typeof entry === 'string' ? entry : String(entry?.name ?? ''))
const is_ask_file = (name) => /^ask\.[^/]+$/.test(name), ask_dir = (dir) => String(dir).replace(/\/+$/, '')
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
  let value = '', done = null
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
  const provided = Number(keyval),
    symbol = Number.isInteger(provided) && provided !== 0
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
  const encoded = encoder.encode(String(path ?? '')), length = Math.min(encoded.length, SUN_PATH - 1)
  bytes.set(encoded.subarray(0, length), 2)
  return bytes.subarray(0, 2 + length + 1)
}
const is_missing_endpoint = (error) =>
  error?.errno === 2 || error?.errno === 107 || error?.errno === 111 ||
  error?.code === 'ENOENT' || error?.code === 'ENOTCONN' || error?.code === 'ECONNREFUSED'
const send_answer = async (socketPath, payload, options = {}) => {
  if (typeof socketPath !== 'string' || socketPath === '') return new Error('dominux: ask-password socket is missing')
  const bytes = typeof payload === 'string' ? encoder.encode(payload) : payload
  const dgram = options.dgram ?? unix.dgram
  abstract_counter += 1
  const sender = await attempt(() =>
    dgram.bind({ abstract: `dominux-askpass-${Date.now()}-${abstract_counter}` })
  )
  if (sender instanceof Error) return new Error('dominux: ask-password socket(AF_UNIX) failed')
  const sent = await attempt(() => sender.send(bytes, { path: socketPath }, { timeout: SEND_TIMEOUT_MS }))
  await attempt(() => sender.close())
  if (sent instanceof Error) {
    return new Error(is_missing_endpoint(sent)
      ? 'dominux: ask-password connect(AF_UNIX) failed'
      : 'dominux: ask-password send failed with -1')
  }
  const written = Number(sent)
  return written === bytes.length ? written : new Error(`dominux: ask-password send failed with ${written}`)
}
export { send_answer }
export const create_askpass = (
  {
    dir = ASK_DIR,
    now = () => Date.now(),
    read_dir = readDir,
    read_file = readFile,
    remove_file = remove,
    stat_file = stat,
    send = send_answer,
    log = default_log,
    poll_ms = POLL_MS,
  } = {},
) => {
  const seen = new Set(), reported = new Set()
  let current = null, lastPoll = -Infinity, scanning = false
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
    const entries = await Promise.resolve(read_dir(dir)).catch(as_empty_array)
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
    return scan().catch(the_error).then((result) => {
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
