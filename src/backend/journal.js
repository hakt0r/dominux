import { Command } from 'rt:process'
import { stat } from 'rt:io'
import { timeSignal } from 'rt:os'
import { effect } from 'rt:signals'
import { available as systemd_available, units as systemd_units } from 'rt:systemd'
import { create_console_source } from './console.js'
import { noop, the_error, the_null } from '../async.js'
export const BOOT_LINES = 250, POLL_MS = 1000, KMSG_PATH = '/dev/kmsg'
const STARTED = /^Started\s+\S/, STARTING = /^Starting\s+\S/, FAILED = /^(Failed\s+\S|Job for\s+\S+\s+failed)/
const KERNEL = /^(\[\s*\d+\.\d+\]|Linux version\b)/
const journal_args = (extra) => ['-b', '-o', 'cat', ...extra], kmsg_args = ['-f', '-n', '0', KMSG_PATH]
const DMESG_SOURCES = [['busybox', ['dmesg']], ['dmesg', []]]
const child_spec = (args) => ({ args, stdin: 'null', stdout: { encoding: 'utf8' }, stderr: 'null' })
const trim_line = (line) => String(line ?? '').replace(/[\r\n]+$/, '')
const push_lines = (text, push) => {
  for (const raw of String(text ?? '').split('\n')) {
    const line = trim_line(raw)
    if (line.trim() !== '') push(line)
  }
  return null
}
export const classify = (line) => {
  const text = String(line ?? '').trimStart()
  if (STARTED.test(text)) return 'started'
  if (STARTING.test(text)) return 'starting'
  if (FAILED.test(text)) return 'failed'
  if (KERNEL.test(text)) return 'kernel'
  return 'plain'
}
export const service_line = (name, active) => {
  const unit = String(name ?? '').trim()
  if (unit === '') return null
  if (active === 'active') return `Started ${unit}`
  if (active === 'activating' || active === 'reloading') return `Starting ${unit}`
  if (active === 'failed') return `Failed ${unit}`
  return null
}
export const unit_list = (reply) => {
  if (Array.isArray(reply)) return reply
  return Array.isArray(reply?.units) ? reply.units : []
}
export const count_states = (reply) => {
  const units = unit_list(reply)
  let active = 0, activating = 0
  for (const unit of units) {
    if (unit?.active === 'active') active += 1
    else if (unit?.active === 'activating' || unit?.active === 'reloading') activating += 1
  }
  return { units, active, activating }
}
export const parse_kmsg = (line) => {
  const text = String(line ?? '')
  const cut = text.indexOf(';')
  if (cut < 0) return text.trim()
  const message = text.slice(cut + 1).trim(), usec = Number(text.slice(0, cut).split(',')[2])
  if (!Number.isFinite(usec) || usec < 0) return message
  return `[${(usec / 1e6).toFixed(6).padStart(12)}] ${message}`
}
const spawn_child = async (make) => make().spawn()
const consume = async (child, push, state) => {
  const stdout = child?.stdout ?? null
  if (stdout === null) return new Error('dominux: journal child has no stdout')
  for await (const line of stdout.lines()) {
    if (state.stopped === true) break
    push(line)
  }
  return null
}
const stop_child = (child) => {
  if (child == null) return null
  Promise.resolve().then(() => child.kill('SIGTERM')).catch(noop)
  return null
}
export const create_journal = (
  {
    push = noop,
    units = systemd_units,
    available = systemd_available,
    command = (args) => new Command('journalctl', child_spec(args)),
    kmsg_command = () => new Command('tail', child_spec(kmsg_args)),
    dmesg_command = (name, args) => new Command(name, child_spec(args)),
    kmsg_stat = stat,
    console_source = create_console_source,
    now = () => Date.now(),
    poll_ms = POLL_MS,
    lines = BOOT_LINES,
    log = noop,
  } = {},
) => {
  const state = { stopped: false, child: null }
  let source = 'pending', reader = null, known = new Map(), last_units = -Infinity, last_poll = -Infinity
  let timer = null, stop_timer = null
  const probe = (fn) =>
    Promise.resolve().then(fn).then((value) => (value instanceof Error ? null : value))
      .catch(the_null)
  const start_follow = (make, push_line) =>
    spawn_child(make).then((child) => {
      if (child instanceof Error) return child
      if (state.stopped === true) {
        stop_child(child)
        return null
      }
      state.child = child
      return consume(child, push_line, state)
    }).catch(the_error).then((result) => {
      if (result instanceof Error && state.stopped === false) start_console()
      return result
    })
  const start_console = () => {
    if (state.stopped === true || reader !== null) return 'console'
    reader = console_source({ interval_ms: poll_ms })
    source = 'console'
    return source
  }
  const backfill = async () => {
    const output = await Promise.resolve()
      .then(() => command(journal_args(['-n', String(lines)])).output()).catch(the_error)
    if (output instanceof Error) return output
    if (output.success !== true) return new Error('dominux: journalctl could not read this boot')
    push_lines(output.stdout, push)
    return null
  }
  const start_journal = async () => {
    const filled = await backfill()
    if (filled instanceof Error) return filled
    if (state.stopped === true) return new Error('dominux: bootfeed stopped')
    source = 'journal'
    start_follow(() => command(journal_args(['-f'])), push)
    return null
  }
  const backfill_kernel = async () => {
    for (const [name, args] of DMESG_SOURCES) {
      const output = await probe(() => dmesg_command(name, args).output())
      if (output === null || output.success !== true) continue
      if (String(output.stdout ?? '').trim() === '') continue
      push_lines(output.stdout, push)
      return true
    }
    return false
  }
  const kmsg_present = async () => {
    const info = await probe(() => kmsg_stat(KMSG_PATH))
    return info != null
  }
  const start_kmsg = async () => {
    if (state.stopped === true) return null
    const filled = await backfill_kernel()
    if (state.stopped === true) return null
    if (filled === false && (await kmsg_present()) === false) return null
    source = 'kmsg'
    start_follow(kmsg_command, push)
    return source
  }
  const start = async () => {
    if (state.stopped === true) return 'stopped'
    const manager = await probe(available)
    if (manager === true) {
      const filled = await start_journal()
      if (filled instanceof Error) log(filled.message)
      else return source
    }
    if (state.stopped === true) return 'stopped'
    if ((await start_kmsg()) !== null) return source
    start_console()
    return source
  }
  const poll_units = (t) => {
    if (t - last_units < poll_ms) return null
    last_units = t
    Promise.resolve().then(units).catch(the_error).then((reply) => {
      if (reply instanceof Error || state.stopped === true) return null
      const seen = new Map()
      for (const unit of unit_list(reply)) {
        seen.set(unit.name, unit.active)
        if (known.get(unit.name) === undefined || known.get(unit.name) === unit.active) continue
        push(service_line(unit.name, unit.active))
      }
      known = seen
      return null
    })
    return null
  }
  const poll_console = (t) => {
    if (reader === null) return null
    Promise.resolve().then(() => reader.poll(t)).catch(the_error).then((added) => {
      if (!Array.isArray(added)) return null
      for (const line of added) push(line)
      return null
    })
    return null
  }
  const tick = (t = now()) => {
    if (state.stopped === true) return null
    if (t - last_poll >= poll_ms) {
      last_poll = t
      poll_units(t)
      poll_console(t)
    }
    return null
  }
  if (poll_ms > 0) {
    try {
      timer = timeSignal(poll_ms)
      stop_timer = effect(() => {
        const ticks = timer.value
        if (ticks <= 0 || state.stopped === true) return
        const at = now()
        poll_units(at)
        poll_console(at)
      })
    } catch (error) {
      timer = null
      stop_timer = null
    }
  }
  const stop = () => {
    if (state.stopped === true) return true
    state.stopped = true
    if (stop_timer !== null) stop_timer()
    if (typeof timer?.dispose === 'function') timer.dispose()
    stop_timer = null
    timer = null
    stop_child(state.child)
    state.child = null
    reader = null
    return true
  }
  return {
    start,
    tick,
    stop,
    get source() {
      return source
    },
    get running() {
      return state.stopped === false
    },
  }
}
