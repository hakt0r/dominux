// supervise — one bar process per output. The supervisor owns no X window, no
// GPU and no D-Bus name; it only re-reads RANDR and restarts the panels whose
// geometry or primary role changed. Unchanged panels are never touched, so a
// secondary hotplug cannot steal the primary's tray.

import { Command } from 'rt:process'
import { readFile } from 'rt:io'
import { onSignal, SIG } from 'rt:os'
import { close_randr, open_randr, read_randr_outputs } from './randr.js'

const POLL_MS = 4000
const STOP_MS = 1500
const RESTART_MS = 1000
const MAX_RESTARTS = 3
const PAUSE_SLICE_MS = 250
const SPAWN_STAGGER_MS = 400
const SELF_EXE = '/proc/self/exe'

const SECONDARY_FLAGS = Object.freeze(['--no-tray', '--no-sni', '--no-notify', '--applets'])

const the_error = (error) => error
const the_null = () => null
const as_true = () => true
const as_false = () => false
const always = () => true

export const self_argv = async ({ read = readFile } = {}) => {
  const text = await read('/proc/self/cmdline', { encoding: 'utf8' }).catch(the_null)
  if (text === null) return null
  const parts = String(text).split('\0').filter((part) => part !== '')
  return parts.length < 2 ? null : parts
}

/** The supervisor's pid; a child watches it and exits when it is gone. */
export const self_pid = async ({ read = readFile } = {}) => {
  const text = await read('/proc/self/status', { encoding: 'utf8' }).catch(the_null)
  if (text === null) return 0
  const match = /^Pid:\s+(\d+)/m.exec(String(text))
  return match === null ? 0 : Number(match[1])
}

export const panel_args = (command, output, parent_pid = 0) => [
  ...command,
  '--output', output.name,
  '--no-supervise',
  ...(parent_pid > 0 ? ['--parent-pid', String(parent_pid)] : []),
  ...(output.primary ? [] : SECONDARY_FLAGS),
]

export const same_output = (left, right) =>
  left.name === right.name &&
  left.x === right.x &&
  left.y === right.y &&
  left.width === right.width &&
  left.height === right.height &&
  left.primary === right.primary

// args[0] is the binary the supervisor itself was launched as; using the real
// path (not /proc/self/exe) keeps the child's comm and makes pkill usable.
const spawn_panel = (args) =>
  new Command(args[0] ?? SELF_EXE, { args: args.slice(1), stdin: 'null', stdout: 'inherit', stderr: 'inherit' }).spawn()

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const spawn_child = (spawn, args) =>
  Promise.resolve().then(() => spawn(args)).catch(the_error)

const signal_child = (child, signal) =>
  Promise.resolve().then(() => child.kill(signal)).catch(the_error)

const settled = (child, ms) =>
  Promise.race([
    Promise.resolve(child.status).then(as_true, as_true),
    sleep(ms).then(as_false),
  ])

const stop_child = async (child) => {
  if (child === null || child === undefined) return null
  await signal_child(child, 'SIGTERM')
  const ended = await settled(child, STOP_MS)
  if (!ended) await signal_child(child, 'SIGKILL')
  return null
}

const holds = (panels, panel, alive) =>
  panel.stopping !== true && alive() && panels.get(panel.output.name) === panel

const respawn = (panels, panel, command, spawn, alive, parent_pid = 0) => {
  if (!holds(panels, panel, alive)) return null
  spawn_child(spawn, panel_args(command, panel.output, parent_pid)).then((child) => {
    if (child instanceof Error) return null
    if (!holds(panels, panel, alive)) return signal_child(child, 'SIGTERM')
    panel.child = child
    watch_exit(panels, panel, command, spawn, alive, parent_pid)
    return null
  })
  return null
}

const on_exit = (panels, panel, command, spawn, alive, parent_pid) => {
  if (!holds(panels, panel, alive)) return null
  panel.restarts += 1
  if (panel.restarts > MAX_RESTARTS) {
    console.error(`dominux bar: panel ${panel.output.name} keeps exiting; not restarting`)
    panels.delete(panel.output.name)
    return null
  }
  setTimeout(() => respawn(panels, panel, command, spawn, alive, parent_pid), RESTART_MS * panel.restarts)
  return null
}

const watch_exit = (panels, panel, command, spawn, alive, parent_pid) => {
  const exited = () => on_exit(panels, panel, command, spawn, alive, parent_pid)
  Promise.resolve(panel.child.status).then(exited, exited)
  return null
}

const start_panel = async (panels, output, command, spawn, alive, parent_pid) => {
  const child = await spawn_child(spawn, panel_args(command, output, parent_pid))
  if (child instanceof Error) {
    console.error(`dominux bar: cannot start panel ${output.name}: ${child.message}`)
    return null
  }
  const panel = { output, child, stopping: false, restarts: 0 }
  panels.set(output.name, panel)
  watch_exit(panels, panel, command, spawn, alive, parent_pid)
  return panel
}

export const reconcile = async ({
  panels, outputs, command, spawn = spawn_panel, alive = always, stagger_ms = 0, parent_pid = 0,
}) => {
  const wanted = new Map(outputs.map((output) => [output.name, output]))
  const removed = []
  for (const [name, panel] of [...panels]) {
    const output = wanted.get(name)
    if (output !== undefined && same_output(panel.output, output)) continue
    panel.stopping = true
    await stop_child(panel.child)
    panels.delete(name)
    removed.push(name)
  }
  const added = []
  for (const [index, output] of outputs.entries()) {
    if (panels.has(output.name)) continue
    const started = await start_panel(panels, output, command, spawn, alive, parent_pid)
    if (started === null) continue
    added.push(output.name)
    // One GPU device and one presenter per panel: staggering the spawns keeps
    // the driver from serialising three cold Vulkan initialisations at once.
    if (stagger_ms > 0 && index < outputs.length - 1) await sleep(stagger_ms)
  }
  const kept = outputs.map((output) => output.name).filter((name) => !added.includes(name))
  return { added, removed, kept }
}

const pause = async (ms, alive) => {
  const until = Date.now() + ms
  while (alive() && Date.now() < until) await sleep(Math.min(PAUSE_SLICE_MS, until - Date.now()))
}

const shutdown = async (panels) => {
  for (const panel of panels.values()) {
    panel.stopping = true
    await stop_child(panel.child)
  }
  panels.clear()
  return null
}

export const supervise = async ({
  socket,
  outputs = [],
  command,
  poll_ms = POLL_MS,
  open = open_randr,
  read = read_randr_outputs,
  close = close_randr,
  spawn = spawn_panel,
}) => {
  const panels = new Map()
  const terminate = onSignal(SIG.SIGTERM)
  const interrupt = onSignal(SIG.SIGINT)
  const alive = () => terminate.value === 0 && interrupt.value === 0
  let randr = null
  let failure = ''

  const note = (error) => {
    if (error.message === failure) return
    failure = error.message
    console.error(`dominux bar: randr: ${error.message}`)
  }

  const link = async () => {
    if (randr !== null) return randr
    const opened = await open(socket).catch(the_error)
    if (opened instanceof Error) {
      note(opened)
      return null
    }
    failure = ''
    randr = opened
    return randr
  }

  const refresh = async () => {
    const opened = await link()
    if (opened === null) return null
    const next = await read(opened).catch(the_error)
    if (!(next instanceof Error)) {
      failure = ''
      return next
    }
    note(next)
    await close(opened).catch(the_error)
    randr = null
    return null
  }

  const parent_pid = await self_pid()
  await reconcile({ panels, outputs, command, spawn, alive, stagger_ms: SPAWN_STAGGER_MS, parent_pid })
  while (alive()) {
    await pause(poll_ms, alive)
    if (!alive()) break
    const next = await refresh()
    if (next !== null) {
      await reconcile({ panels, outputs: next, command, spawn, alive, stagger_ms: SPAWN_STAGGER_MS, parent_pid })
    }
  }
  await shutdown(panels)
  await close(randr).catch(the_error)
  terminate.dispose?.()
  interrupt.dispose?.()
  return 0
}
