import { chmod, env, readFile, remove, writeFile } from 'rt:io'
import { Command } from 'rt:process'
import { the_error, the_null } from '../../src/async.js'
export const KEYRING_SECRET_FILE = 'keyring-secret'
export const KEYRING_SECRET_ENV = 'DOMINUX_KEYRING_SECRET'
export const KEYRING_STDIN_ARG = '--keyring-stdin'
export const keyring_stdin_requested = (flags) => flags?.keyringStdin === true
const UNLOCK_ARGS = Object.freeze(['--unlock', '--components=secrets'])
const SECRET_MODE = 0o600
const UNLOCK_TIMEOUT_MS = 3000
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
const spawn_unlock = (environment, spawn) => {
  const make = spawn ?? ((program, options) => new Command(program, options).spawn())
  return Promise.resolve().then(() =>
    make('gnome-keyring-daemon', {
      args: [...UNLOCK_ARGS],
      env: environment ?? {},
      stdin: 'piped',
      stdout: 'null',
      stderr: 'null',
    })
  ).catch(the_error)
}
const feed_password = async (child, password) => {
  if (typeof child?.stdin?.end !== 'function') return null
  return child.stdin.end(`${password}\n`).then(() => null, the_error)
}
const with_timeout = async (promise, ms) => {
  const { promise: timeout, resolve } = Promise.withResolvers()
  const timer = setTimeout(() => resolve('timeout'), ms)
  const result = await Promise.race([promise, timeout])
  clearTimeout(timer)
  return result
}
export const unlock_keyring = async (password, environment, spawn = null, timeout_ms = UNLOCK_TIMEOUT_MS) => {
  if (typeof password !== 'string' || password === '') return null
  const child = await spawn_unlock(environment, spawn)
  if (child instanceof Error) return child
  const fed = await feed_password(child, password)
  if (fed instanceof Error) return fed
  const status = await with_timeout(Promise.resolve(child.status).catch(the_error), timeout_ms)
  if (status === 'timeout') {
    await Promise.resolve().then(() => child.kill?.('SIGTERM')).catch(the_error)
    return new Error('gnome-keyring-daemon --unlock timed out')
  }
  if (status instanceof Error) return status
  return status?.success === true ? true : new Error('gnome-keyring-daemon --unlock failed')
}
export const unlock_session_keyring = async (password, environment, spawn = null) => {
  const result = await unlock_keyring(password, environment, spawn)
  if (result instanceof Error) console.error(`dominux: keyring auto-unlock failed: ${result.message}`)
  return result
}
