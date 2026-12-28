// vt — console ownership: the VT_PROCESS handshake, KD_GRAPHICS and DRM master.
// A signal only counts a delivery; the no-VT_PROCESS path watches sysfs instead.

import { onSignal } from 'rt:os'
import { load_shim } from './shim.js'
import { drop_master, set_master } from './drm.js'
import {
  IOCTL,
  KD,
  VT,
  RELEASE_SWITCH,
  RELEASE_SIGNAL,
  active_vt,
  restore_mode,
  scalar_ioctl,
  load_ioctl,
  probe_vt,
  open_tty,
  locate,
  start,
  read_active_vt,
} from './console.js'

export {
  IOCTL,
  KD,
  VT,
  RELEASE_SWITCH,
  VT_MODE_SIZE,
  VT_STAT_SIZE,
  RELEASE_SIGNAL,
  NATIVE_LITTLE_ENDIAN,
  encode_vt_mode,
  decode_vt_mode,
  decode_vt_stat,
  probe_vt,
  open_tty,
  activated_console,
} from './console.js'

export const CONSOLE_PATHS = Object.freeze(['/dev/tty0', '/dev/tty', '/dev/console'])
export const WATCH_MS = 250
const MASTER_RETRY_MS = 250
const MAX_REPORTED = 8
const the_error = (error) => error
const noop = () => {}
const console_log = (message) => console.error(message)
const NO_CONSOLE = 'dominux: no VT console; continuing without VT control; VT_PROCESS not set; watching active VT'
const LOST_CONSOLE = 'dominux: cannot take over the console VT; continuing without VT control'

const deliveries = (signal) => Number(signal?.value ?? 0)
const is_opened = (opened) =>
  opened !== null && opened !== undefined && !(opened instanceof Error) &&
  Number.isInteger(opened.fd) && opened.fd >= 0

export const create_control = ({
  io,
  signal = null,
  vt = 0,
  on_acquired = null,
  on_released = null,
  log = null,
  retry_ms = MASTER_RETRY_MS,
  active_vt: active_vt_of = null,
  read_active_vt: read_vt_of = null,
  watch_ms = WATCH_MS,
} = {}) => {
  const reported = new Set()
  const say = (message) => (log === null ? null : log(message))
  const report = (error) => {
    const message = error instanceof Error ? error.message : String(error)
    if (log === null || reported.has(message)) return null
    if (reported.size >= MAX_REPORTED) reported.delete(reported.values().next().value)
    reported.add(message)
    log(message)
    return null
  }
  const reader = active_vt_of ?? read_vt_of ??
    (signal === null && vt > 0 ? () => io.current_vt() : null)
  const watching = typeof reader === 'function'
  let running = true
  let active = true
  let master = true
  let ours = vt > 0 ? vt : 0
  let verify_next = !watching
  let seen = deliveries(signal)
  let last_watch = -Infinity
  let retry_at = 0

  // The release notification the kernel raises for a switch away can coalesce
  // with the acquire notification if both arrive in one tick, and one signal
  // cannot name a direction. After an acquire, one VT_GETSTATE says which VT
  // the console actually ended up on; a switch away that overtook the acquire
  // shows up as someone else's VT and we stop presenting.
  const verify = async () => {
    if (!(ours > 0)) return true
    const current = await io.current_vt().catch(the_error)
    if (current instanceof Error || current === 0 || current === ours) return true
    await io.drop_master().catch(report)
    await io.kd_mode(KD.TEXT).catch(report)
    active = false
    master = false
    say('dominux: VT lost; presentation paused')
    return false
  }

  const release = async () => {
    active = false
    if (master) await io.drop_master().catch(report)
    master = false
    await io.kd_mode(KD.TEXT).catch(report)
    await io.release_vt(RELEASE_SWITCH).catch(report)
    say('dominux: VT released')
    if (on_released !== null) await on_released()
    return false
  }

  const acquire = async () => {
    const owned = await io.set_master().then(() => true, (error) => (report(error), false))
    if (owned) await io.kd_mode(KD.GRAPHICS).catch(report)
    await io.release_vt(VT.ACKACQ).catch(report)
    active = true
    master = owned
    verify_next = owned
    say(owned ? 'dominux: VT acquired' : 'dominux: VT acquire: DRM master refused')
    if (owned && on_acquired !== null) await on_acquired()
    return owned
  }

  const leave_watch = async () => {
    active = false
    if (master) await io.drop_master().catch(report)
    master = false
    say('dominux: VT left; presentation paused')
    if (on_released !== null) await on_released()
    return false
  }

  const take_watch = async () => {
    const owned = await io.set_master().then(() => true, (error) => (report(error), false))
    active = true
    master = owned
    say(owned ? 'dominux: VT acquired' : 'dominux: VT acquire: DRM master refused')
    if (owned && on_acquired !== null) await on_acquired()
    return owned
  }

  const watch_tick = async (now) => {
    if (!watching || now - last_watch < watch_ms) return null
    last_watch = now
    const current = await Promise.resolve().then(() => reader()).catch(the_error)
    if (!(current > 0)) return null
    if (!(ours > 0)) return (ours = current, null)
    if (current === ours) {
      if (active) return null
      await take_watch()
      return 'acquired'
    }
    if (!active) return null
    await leave_watch()
    return 'released'
  }

  const tick = async () => {
    if (!running) return false
    const now = Date.now()
    const watched = await watch_tick(now)
    if (watched === 'released') return false
    if (watched === 'acquired') {
      retry_at = now + retry_ms
      return active && master
    }
    const delivered = deliveries(signal)
    if (delivered !== seen) {
      seen = delivered
      if (active) await release()
      else {
        await acquire()
        retry_at = Date.now() + retry_ms
        return active && master
      }
    }
    if (!active) return false
    if (verify_next) {
      verify_next = false
      if ((await verify()) !== true) return false
    }
    if (!master) {
      if (now < retry_at) return false
      retry_at = now + retry_ms
      await (watching ? take_watch() : acquire())
      return active && master
    }
    return true
  }

  const stop = async () => {
    if (!running) return null
    running = false
    active = false
    if (master) await io.drop_master().catch(report)
    master = false
    await io.kd_mode(KD.TEXT).catch(report)
    await io.release_vt(VT.ACKACQ).catch(report)
    await io.restore_mode().catch(report)
    await io.close().catch(report)
    say('dominux: VT restored')
    unwatch(signal)
    return null
  }

  return {
    active: () => active && master,
    release_requested: () => running && active && deliveries(signal) !== seen,
    acquire_requested: () => running && !active && deliveries(signal) !== seen,
    tick,
    stop,
    wait_ms: () => (watching ? watch_ms : 0),
  }
}

const explicit_vt_of = (options) => (Number.isInteger(options.vt) && options.vt > 0 ? options.vt : 0)

const passive = (options, master = false) => {
  const lease = options.lease === true
  const release_master = async () => {
    if (!master || lease || !Number.isInteger(options.drm_fd)) return null
    const drop = options.drop_master ?? (() => drop_master(options.drm_fd))
    await Promise.resolve().then(drop).catch(the_error)
    return null
  }
  return {
    active: () => true,
    tick: async () => true,
    stop: release_master,
    wait_ms: () => 0,
    release_requested: () => false,
    acquire_requested: () => false,
  }
}

export const open_vt = async (options = {}) => {
  const log = options.log ?? console_log
  const mode = options.vtMode ?? 'handover'
  const explicit_vt = explicit_vt_of(options)
  if (mode === 'none') return passive(options, false)
  if (mode === 'seat' && (options.consoleOwner !== true || explicit_vt === 0)) return passive(options, true)
  const activate = options.activate !== false && mode === 'handover'
  const base_paths = options.paths ?? CONSOLE_PATHS
  const paths = explicit_vt > 0 ? [`/dev/tty${explicit_vt}`, ...base_paths] : base_paths
  const shim = await Promise.resolve().then(() => options.shim ?? load_shim()).catch(the_error)
  if (shim instanceof Error) {
    if (explicit_vt > 0 && mode === 'seat') return passive(options, true)
    return warn(log, `dominux: ${shim.message}; continuing without VT control`)
  }
  const probe_console = options.probe ?? probe_vt
  const opener = options.open_console ?? ((wanted) => open_tty(wanted, shim, probe_console))
  const opened = await Promise.resolve().then(() => opener(paths)).catch(the_error)
  if (!is_opened(opened)) {
    if (mode === 'seat') return passive(options, true)
    return watcher(options, log, explicit_vt, NO_CONSOLE)
  }
  const ioctl = await Promise.resolve().then(() => options.ioctl ?? load_ioctl()).catch(the_error)
  if (ioctl instanceof Error) {
    await shim.close(opened.fd).catch(noop)
    if (mode === 'seat') return passive(options, true)
    return watcher(options, log, explicit_vt || opened.active || 0, `dominux: ${ioctl.message}; continuing without VT control`)
  }
  const signal = 'signal' in options ? options.signal : await watch_signal().catch(the_error)
  if (signal instanceof Error) {
    await shim.close(opened.fd).catch(noop)
    if (mode === 'seat') return passive(options, true)
    return watcher(options, log, explicit_vt || opened.active || 0, `dominux: ${signal.message}; continuing without VT control`)
  }
  const located = explicit_vt > 0
    ? { fd: opened.fd, vt: explicit_vt }
    : await locate(shim, ioctl, opened, paths, opener).catch(the_error)
  if (!is_opened(located)) {
    unwatch(signal)
    if (mode === 'seat') return passive(options, true)
    return watcher(options, log, explicit_vt || opened.active || 0, LOST_CONSOLE)
  }
  const started = await start(shim, ioctl, located.fd, located.vt, { activate }).catch(the_error)
  if (started instanceof Error) {
    await shim.close(located.fd).catch(noop)
    unwatch(signal)
    if (mode === 'seat') return passive(options, true)
    return watcher(options, log, located.vt, `dominux: ${started.message}; continuing without VT control`)
  }
  const process = started.process === true
  if (!process) unwatch(signal)
  log(`dominux: VT console ${opened.path}; VT ${started.vt}; VT_PROCESS ${process ? 'set' : 'not set'}`)
  const reader = options.read_active_vt ?? options.active_vt ?? read_active_vt
  return create_control({
    io: console_io(shim, ioctl, options, located.fd, started.previous),
    signal: process ? signal : null,
    vt: started.vt,
    active_vt: process || mode === 'seat' ? null : reader,
    watch_ms: options.watch_ms ?? WATCH_MS,
    on_acquired: options.on_acquired ?? null,
    on_released: options.on_released ?? null,
    log,
    retry_ms: options.retry_ms ?? MASTER_RETRY_MS,
  })
}

const warn = (log, message) => {
  log(message)
  return null
}

const watcher = async (options, log, vt, message) => {
  if (message !== null) log(message)
  const reader = options.read_active_vt ?? options.active_vt ?? read_active_vt
  const initial = vt > 0 ? vt : await initial_vt(reader)
  return create_control({
    io: master_io(options, reader),
    signal: null,
    vt: initial,
    active_vt: reader,
    watch_ms: options.watch_ms ?? WATCH_MS,
    on_acquired: options.on_acquired ?? null,
    on_released: options.on_released ?? null,
    log,
    retry_ms: options.retry_ms ?? MASTER_RETRY_MS,
  })
}

const initial_vt = async (reader) => {
  const current = await Promise.resolve().then(() => reader()).catch(the_error)
  return Number.isInteger(current) && current > 0 ? current : 0
}

const master_io = (options, reader) => ({
  kd_mode: async () => null,
  release_vt: async () => null,
  restore_mode: async () => null,
  current_vt: () => reader(),
  set_master: options.lease === true ? async () => null : () => (options.set_master ?? (() => set_master(options.drm_fd)))(),
  drop_master: options.lease === true ? async () => null : () => (options.drop_master ?? (() => drop_master(options.drm_fd)))(),
  close: async () => null,
})

const unwatch = (signal) => {
  if (typeof signal?.dispose !== 'function') return null
  signal.dispose()
  return null
}

const watch_signal = async () => onSignal(RELEASE_SIGNAL)

const console_io = (shim, ioctl, options, fd, previous) => ({
  kd_mode: (mode) => scalar_ioctl(shim, ioctl, fd, IOCTL.KDSETMODE, mode),
  release_vt: (value) => scalar_ioctl(shim, ioctl, fd, IOCTL.VT_RELDISP, value),
  restore_mode: () => restore_mode(shim, fd, previous),
  current_vt: () => active_vt(shim, fd),
  set_master: options.lease === true ? async () => null : () => (options.set_master ?? (() => set_master(options.drm_fd)))(),
  drop_master: options.lease === true ? async () => null : () => (options.drop_master ?? (() => drop_master(options.drm_fd)))(),
  close: () => shim.close(fd),
})
