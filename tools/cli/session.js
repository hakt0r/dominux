// session — start the server, the window manager and the session apps.

import { readFile, writeFile, appendFile, mkdir, remove, chmod } from 'rt:io'
import { Command } from 'rt:process'
import { onSignal, SIG } from 'rt:os'
import { effect } from 'rt:signals'
import { CONFIG_DIR, STATE_DIR, VERSION } from './paths.js'
import { SOURCE_SHARE, exe_path, flag_set, self_pid, stat_of } from './layout.js'

const SERVER_ENTRY = `${SOURCE_SHARE}/src/main.js`

const the_error = (error) => error
const the_null = () => null

const CONFIG = `${CONFIG_DIR}/session.json`
const LOG = `${STATE_DIR}/dominux.log`
const SESSION_RUNTIME = `${STATE_DIR}/runtime`
const SESSION_SOCKET = `${SESSION_RUNTIME}/i3/ipc-socket`
const LOCK = `${STATE_DIR}/session.lock`
const WAIT_MS = 15000
const POLL_MS = 100

const DEFAULTS = Object.freeze({
  display: 1,
  noauth: true,
  nested: false,
  headless: false,
  refresh: null,
  wm: 'i3',
  apps: [],
  serverArgs: [],
})

const socket_of = (display) => `/tmp/.X11-unix/X${display}`
const display_lock = (display) => `/tmp/.X${display}-lock`

const exists = async (path) => !((await stat_of(path)) instanceof Error)

const occupied = async (display) => (await exists(socket_of(display))) || (await exists(display_lock(display)))

const find_display = async (start) => {
  for (let display = start; display < start + 100; display++) {
    if (!await occupied(display)) return display
  }
  return null
}

const load_config = async () => {
  const text = await readFile(CONFIG, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return { ...DEFAULTS }
  const parsed = await Promise.resolve().then(() => JSON.parse(text)).catch(the_error)
  if (parsed instanceof Error) throw new Error(`${CONFIG} is not valid JSON: ${parsed.message}`)
  return { ...DEFAULTS, ...parsed }
}

const ensure_config = async (config, flags) => {
  if (flags.dryRun) return
  await mkdir(CONFIG_DIR)
  await mkdir(STATE_DIR)
  if (!await exists(CONFIG)) await writeFile(CONFIG, JSON.stringify(config, null, 2) + '\n')
}

const quote = (arg) => (/^[A-Za-z0-9_./:@%+=,-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`)
const command_line = (argv) => argv.map(quote).join(' ')

const server_argv = (exe, display, config) => {
  const argv = [exe, 'run', SERVER_ENTRY, '--', `:${display}`]
  if (config.noauth !== false) argv.push('-noauth')
  if (config.nested) argv.push('-nested')
  if (config.headless) argv.push('-headless')
  if (config.refresh !== null && config.refresh !== undefined) argv.push('-refresh', String(config.refresh))
  for (const arg of config.serverArgs ?? []) argv.push(String(arg))
  return argv
}

const pump = async (stream, log) => {
  if (stream === null) return
  for await (const line of stream.lines()) await appendFile(log, `${line}\n`)
}

const wait_for_socket = async (display, child) => {
  let exited = false
  child.status.then(() => { exited = true }, () => { exited = true })
  const deadline = Date.now() + WAIT_MS
  while (Date.now() < deadline) {
    if (await exists(socket_of(display))) return true
    if (exited) return false
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
  return false
}

const tail = async (lines = 20) => {
  const text = await readFile(LOG, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return '(no log)'
  return text.trimEnd().split('\n').slice(-lines).join('\n')
}

const write_lock = async (display) => {
  const lock = { pid: await self_pid(), version: VERSION, display, startedAt: new Date().toISOString() }
  await writeFile(LOCK, JSON.stringify(lock) + '\n')
}

const spawn_shell = (command, display) =>
  new Command('/bin/sh', {
    args: ['-c', command],
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
    env: {
      DISPLAY: `:${display}`,
      XDG_RUNTIME_DIR: SESSION_RUNTIME,
      I3SOCK: SESSION_SOCKET,
    },
  }).spawn()

const kill_quietly = (child, signal = 'SIGTERM') => {
  try {
    child.kill(signal)
  } catch {}
}

const supervise = async (children, service) => {
  const stopped = { signal: null }
  const stop = (signal) => {
    if (stopped.signal !== null) return
    stopped.signal = signal
    for (const child of children) kill_quietly(child, 'SIGTERM')
  }
  const interrupt = onSignal(SIG.SIGINT)
  const terminate = onSignal(SIG.SIGTERM)
  effect(() => {
    if (interrupt.value > 0) stop('SIGINT')
    if (terminate.value > 0) stop('SIGTERM')
  })
  const first = await Promise.race(children.map((child) => child.status.then((status) => ({ child, status }))))
  for (const child of children) kill_quietly(child, 'SIGTERM')
  if (stopped.signal !== null) return 0
  const label = first.child === children[0] ? 'server' : 'session child'
  const detail = first.status.code ?? first.status.signal ?? 'unknown'
  console.error(`dominux: ${label} exited (${detail})`)
  const code = first.status.code ?? 1
  if (!service) return code
  return first.status.success ? 0 : 1
}

const launch = async (config, flags) => {
  const requested = flags.display !== undefined ? Number(flags.display) : Number(config.display)
  const display = await find_display(Number.isInteger(requested) ? requested : 1)
  if (display === null) {
    console.error('dominux: no free X display found')
    return 1
  }
  const exe = await exe_path()
  if (flag_set(flags, 'nested')) config.nested = true
  if (flag_set(flags, 'headless')) config.headless = true
  if (flags.refresh !== undefined) config.refresh = Number(flags.refresh)
  const argv = server_argv(exe, display, config)
  const wm = flags.wm !== undefined ? String(flags.wm) : config.wm
  const apps = flags.apps !== undefined
    ? String(flags.apps).split(',').map((app) => app.trim()).filter(Boolean)
    : config.apps ?? []

  if (flags.dryRun) {
    console.log(`display:  :${display}`)
    console.log(`server:   ${command_line(argv)}`)
    if (wm && wm !== 'none') console.log(`wm:       ${wm}`)
    for (const app of apps) console.log(`app:      ${app}`)
    console.log(`log:      ${LOG}`)
    return 0
  }

  await ensure_config(config, flags)
  await writeFile(LOG, '')
  const child = new Command(argv[0], {
    args: argv.slice(1),
    stdin: 'inherit',
    stdout: 'piped',
    stderr: 'piped',
  }).spawn()
  pump(child.stdout, LOG).catch(the_error)
  pump(child.stderr, LOG).catch(the_error)

  if (!await wait_for_socket(display, child)) {
    console.error(`dominux: the server did not open ${socket_of(display)}`)
    console.error(await tail())
    kill_quietly(child)
    return 1
  }
  await write_lock(display)
  console.log(`dominux: listening on :${display} (${LOG})`)
  await mkdir(SESSION_RUNTIME).catch(the_error)
  await chmod(SESSION_RUNTIME, 0o700).catch(the_error)
  await mkdir(`${SESSION_RUNTIME}/i3`).catch(the_error)
  await remove(SESSION_SOCKET).catch(the_error)

  const children = [child]
  if (wm && wm !== 'none') children.push(spawn_shell(wm, display))
  for (const app of apps) children.push(spawn_shell(app, display))

  const code = await supervise(children, flag_set(flags, 'service'))
  await remove(LOCK).catch(the_error)
  return code
}

export const run = async (argv, flags = {}) => {
  const config = await load_config().catch(the_error)
  if (config instanceof Error) {
    console.error(`dominux: ${config.message}`)
    return 1
  }
  return launch(config, flags)
}
