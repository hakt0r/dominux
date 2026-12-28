import { readFile, remove } from 'rt:io'
import { Command } from 'rt:process'
import { STATE_DIR } from '../cli/paths.js'
import { read_lock, SERVER_BINARY, stat_of } from '../cli/layout.js'
import { the_error, the_null } from '../../src/async.js'
import { display_lock, socket_of } from '../session/attach.js'
import { SERVER_ENTRY, SERVER_FLAG } from '../session/server.js'
const LOCK = `${STATE_DIR}/session.lock`
export const release_display = async (display) => {
  await remove(socket_of(display)).catch(the_error)
  await remove(display_lock(display)).catch(the_error)
}
export const exists = async (path) => !((await stat_of(path)) instanceof Error)
const lock_pid = async (display) => {
  const text = await readFile(display_lock(display), { encoding: 'utf8' }).catch(the_null)
  if (text === null) return null
  const pid = Number.parseInt(text.trim(), 10)
  return Number.isInteger(pid) && pid > 0 ? pid : null
}
const proc_alive = async (pid) => !((await stat_of(`/proc/${pid}/cmdline`)) instanceof Error)
const occupied = async (display) => {
  const pid = await lock_pid(display)
  if (pid !== null && await proc_alive(pid)) return true
  await release_display(display)
  return false
}
export const find_display = async (start) => {
  for (let display = start; display < start + 100; display++) {
    if (!await occupied(display)) return display
  }
  return null
}
export const clear_session_lock = () => remove(LOCK).catch(the_error)
const server_cmdline = (pid) => readFile(`/proc/${pid}/cmdline`).catch(the_null)
const pid_is_server = async (pid) => {
  const bytes = await server_cmdline(pid)
  if (bytes === null) return false
  const command = new TextDecoder().decode(bytes)
  return command.includes(SERVER_ENTRY) || command.includes(`/${SERVER_BINARY}`) || command.includes(SERVER_FLAG)
}
const terminate = (pid) => new Command('kill', { args: ['-TERM', String(pid)] }).status().catch(the_error)
const terminate_all = async (lock) => {
  const result = await terminate(Number(lock.pid))
  for (const child of lock.pids ?? []) await terminate(String(child))
  return result
}
const stop_lock = async (lock) => {
  const result = await terminate_all(lock)
  await remove(LOCK).catch(the_error)
  if (result instanceof Error) {
    console.error(`dominux: could not stop the session (${result.message})`)
    return 1
  }
  await release_display(Number(lock.display))
  console.log(`dominux: stopped :${lock.display}`)
  return 0
}
export const stop_session = async () => {
  const lock = await read_lock(STATE_DIR)
  if (lock === null) return 0
  const pid = Number(lock.pid)
  if (!Number.isInteger(pid) || pid <= 0 || !await pid_is_server(pid)) {
    await remove(LOCK).catch(the_error)
    return 0
  }
  return stop_lock(lock)
}
