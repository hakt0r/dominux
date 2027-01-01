import { chmod, env, readFile, remove, writeFile } from 'rt:io'
import { unix } from 'rt:net'
import { attempt, the_error, the_null } from '../../src/async.js'
export const KEYRING_SECRET_FILE = 'keyring-secret'
export const KEYRING_SECRET_ENV = 'DOMINUX_KEYRING_SECRET'
export const KEYRING_STDIN_ARG = '--keyring-stdin'
const CONTROL_FILE = 'control'
export const keyring_stdin_requested = (flags) => flags?.keyringStdin === true
const UNLOCK_OP = 1
const UNLOCK_OK = 0
const UNLOCK_DENIED = 1
const UNLOCK_NO_DAEMON = 3
const RESPONSE_BYTES = 8
const SECRET_MODE = 0o600
const UNLOCK_TIMEOUT_MS = 3000
const encoder = new TextEncoder()
const clean_secret = (text) => (typeof text === 'string' ? text.replace(/\r?\n$/, '') : '')
export const secret_path = (seat_dir) =>
  typeof seat_dir === 'string' && seat_dir !== '' ? `${seat_dir}/${KEYRING_SECRET_FILE}` : ''
export const write_secret = async (path, password) => {
  if (typeof path !== 'string' || path === '' || typeof password !== 'string' || password === '') return null
  const written = await writeFile(path, password).then(() => null, the_error)
  if (written instanceof Error) return written
  const mode = await chmod(path, SECRET_MODE).then(() => null, the_error)
  return mode instanceof Error ? mode : path
}
export const read_secret = async (path) => {
  if (typeof path !== 'string' || path === '') return null
  const text = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  await remove(path).catch(the_error)
  const value = clean_secret(text)
  return value === '' ? null : value
}
export const read_stdin_secret = async () => {
  const text = await readFile('/dev/stdin', { encoding: 'utf8' }).catch(the_null)
  const value = clean_secret(text)
  return value === '' ? null : value
}
export const read_env_secret = async (read_env = env) => {
  const path = typeof read_env === 'function' ? read_env(KEYRING_SECRET_ENV) : null
  return path === null || path === undefined || path === '' ? null : read_secret(String(path))
}
const control_directory = (environment) => {
  const configured = environment?.GNOME_KEYRING_CONTROL
  if (typeof configured === 'string' && configured !== '') return configured
  const runtime = environment?.XDG_RUNTIME_DIR
  return typeof runtime === 'string' && runtime !== '' ? `${runtime}/keyring` : ''
}
export const control_path = (environment) => {
  const directory = control_directory(environment)
  return directory === '' ? '' : `${directory}/${CONTROL_FILE}`
}
const unlock_packet = (password) => {
  const secret = encoder.encode(password)
  const total = 12 + secret.length
  const bytes = new Uint8Array(1 + total)
  const view = new DataView(bytes.buffer)
  view.setUint32(1, total, false)
  view.setUint32(5, UNLOCK_OP, false)
  view.setUint32(9, secret.length, false)
  bytes.set(secret, 13)
  return bytes
}
const left_of = (deadline) => Math.max(1, Math.ceil(deadline - Date.now()))
const send_packet = async (socket, payload, deadline) => {
  let offset = 0
  while (offset < payload.length) {
    if (deadline - Date.now() <= 0) return new Error('gnome-keyring control unlock timed out')
    const written = await attempt(() =>
      socket.sendmsg(payload.subarray(offset), [], { timeout: left_of(deadline) })
    )
    if (written instanceof Error) return written
    if (!Number.isFinite(written) || written <= 0) return new Error('gnome-keyring control send failed')
    offset += written
  }
  return null
}
const read_exact = async (socket, count, deadline) => {
  let collected = new Uint8Array(0)
  while (collected.length < count) {
    if (deadline - Date.now() <= 0) return new Error('gnome-keyring control unlock timed out')
    const chunk = await attempt(() => socket.recvmsg({ timeout: left_of(deadline) }))
    if (chunk instanceof Error) return chunk
    const data = chunk?.data instanceof Uint8Array ? chunk.data : new Uint8Array(0)
    if (data.length === 0) return new Error('gnome-keyring daemon closed the control socket')
    const next = new Uint8Array(collected.length + data.length)
    next.set(collected, 0)
    next.set(data, collected.length)
    collected = next
  }
  return collected.subarray(0, count)
}
const read_unlock_result = async (socket, deadline) => {
  const raw = await read_exact(socket, RESPONSE_BYTES, deadline)
  if (raw instanceof Error) return raw
  const view = new DataView(raw.buffer, raw.byteOffset, RESPONSE_BYTES)
  const length = view.getUint32(0, false)
  const result = view.getUint32(4, false)
  if (length !== RESPONSE_BYTES) return new Error(`gnome-keyring control reply length ${length} is invalid`)
  return result
}
const failure_of = (result) => {
  if (result === UNLOCK_OK) return true
  if (result === UNLOCK_DENIED) return new Error('gnome-keyring login keyring password was rejected')
  if (result === UNLOCK_NO_DAEMON) return new Error('gnome-keyring daemon is not running')
  return new Error('gnome-keyring control unlock failed')
}
export const unlock_keyring = async (password, environment, connect = null, timeout_ms = UNLOCK_TIMEOUT_MS) => {
  if (typeof password !== 'string' || password === '') return null
  const path = control_path(environment ?? {})
  if (path === '') return new Error('gnome-keyring control path is unavailable')
  const open = typeof connect === 'function' ? connect : (options) => unix.connect(options)
  const socket = await attempt(() => open({ path }))
  if (socket instanceof Error) return socket
  if (socket === null || socket === undefined) return new Error('gnome-keyring daemon is not running')
  const deadline = Date.now() + timeout_ms
  const sent = await send_packet(socket, unlock_packet(password), deadline)
  const result = sent instanceof Error ? sent : await read_unlock_result(socket, deadline)
  await attempt(() => socket.close())
  return result instanceof Error ? result : failure_of(result)
}
export const unlock_session_keyring = async (password, environment, connect = null) => {
  const result = await unlock_keyring(password, environment, connect)
  if (result instanceof Error) console.error(`dominux: keyring auto-unlock failed: ${result.message}`)
  return result
}
