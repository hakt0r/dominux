import { readFile, writeFile, remove } from 'rt:io'
import { Command } from 'rt:process'
import { STATE_DIR, VERSION } from '../cli/paths.js'
import { SERVER_BINARY, read_lock, stat_of } from '../cli/layout.js'
import { display_lock, socket_of } from '../session/attach.js'
import { SERVER_ENTRY, SERVER_FLAG } from '../session/server.js'

const LOCK = `${STATE_DIR}/session.lock`
const the_error = (error) => error
const the_null = () => null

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

const occupied = async (display) => {
  const pid = await lock_pid(display)
  if (pid === null) {
    await release_display(display)
    return false
  }
  if (!((await stat_of(`/proc/${pid}/cmdline`)) instanceof Error)) return true
  await release_display(display)
  return false
}

export const find_display = async (start) => {
  for (let display = start; display < start + 100; display++) {
    if (!await occupied(display)) return display
  }
  return null
}

export const write_lock = async (server, display, session, pids = []) => {
  const lock = { pid: server.pid, version: VERSION, display, session, pids, startedAt: new Date().toISOString() }
  await writeFile(LOCK, JSON.stringify(lock) + '\n')
}

export const clear_session_lock = () => remove(LOCK).catch(the_error)

const pid_is_server = async (pid) => {
  const bytes = await readFile(`/proc/${pid}/cmdline`).catch(the_null)
  if (bytes === null) return false
  const command = new TextDecoder().decode(bytes)
  return command.includes(SERVER_ENTRY) || command.includes(`/${SERVER_BINARY}`) || command.includes(SERVER_FLAG)
}

export const stop_session = async () => {
  const lock = await read_lock(STATE_DIR)
  if (lock === null) return 0
  const pid = Number(lock.pid)
  if (!Number.isInteger(pid) || pid <= 0 || !await pid_is_server(pid)) {
    await remove(LOCK).catch(the_error)
    return 0
  }
  const result = await new Command('kill', { args: ['-TERM', String(pid)] }).status().catch(the_error)
  for (const child of lock.pids ?? []) await new Command('kill', { args: ['-TERM', String(child)] }).status().catch(the_error)
  await remove(LOCK).catch(the_error)
  if (result instanceof Error) {
    console.error(`dominux: could not stop the session (${result.message})`)
    return 1
  }
  await release_display(Number(lock.display))
  console.log(`dominux: stopped :${lock.display}`)
  return 0
}
