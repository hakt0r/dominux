import { onSignal } from 'rt:os'
import { fileSignal } from 'rt:io'
import { effect } from 'rt:signals'
import { load_shim } from './shim.js'
import { noop, the_error } from '../async.js'
import { drop_master, set_master } from './drm.js'
import {
  active_vt,
  ACQUIRE_SIGNAL,
  ACTIVE_PATH,
  IOCTL,
  KD,
  load_ioctl,
  locate,
  open_tty,
  parse_active_vt,
  probe_vt,
  read_active_vt,
  RELEASE_SIGNAL,
  RELEASE_SWITCH,
  restore_mode,
  scalar_ioctl,
  start,
  VT,
} from './console.js'
export {
  activated_console,
  ACQUIRE_SIGNAL,
  decode_vt_mode,
  decode_vt_stat,
  encode_vt_mode,
  IOCTL,
  KD,
  NATIVE_LITTLE_ENDIAN,
  open_tty,
  probe_vt,
  RELEASE_SIGNAL,
  RELEASE_SWITCH,
  VT,
  VT_MODE_SIZE,
  VT_STAT_SIZE,
} from './console.js'
const CONSOLE_PATHS = Object.freeze(['/dev/tty0', '/dev/tty', '/dev/console']), WATCH_MS = 250
const MASTER_RETRY_MS = 250, MAX_REPORTED = 8, console_log = (message) => console.error(message)
const NO_CONSOLE = 'dominux: no VT console; continuing without VT control; VT_PROCESS not set; watching active VT'
const LOST_CONSOLE = 'dominux: cannot take over the console VT; continuing without VT control'
const deliveries = (signal) => Number(signal?.value ?? 0)
const is_opened = (opened) =>
  opened != null && !(opened instanceof Error) &&
  Number.isInteger(opened.fd) && opened.fd >= 0
export const create_control = (
  {
    io,
    release_signal = null,
    acquire_signal = null,
    vt = 0,
    on_acquired = null,
    on_released = null,
    log = null,
    retry_ms = MASTER_RETRY_MS,
    active_vt: active_vt_of = null,
    read_active_vt: read_vt_of = null,
    dispose = null,
    wake_signal = null,
    watch_ms = WATCH_MS,
  } = {},
) => {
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
    (release_signal === null && acquire_signal === null && vt > 0 ? () => io.current_vt() : null)
  const watching = typeof reader === 'function'
  let running = true, active = true, master = true, ours = vt > 0 ? vt : 0, verify_next = !watching
  let seenRelease = deliveries(release_signal), seenAcquire = 0, last_watch = -Infinity, retry_at = 0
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
    const now = Date.now(), watched = await watch_tick(now)
    if (watched === 'released') return false
    if (watched === 'acquired') {
      retry_at = now + retry_ms
      return active && master
    }
    const released = deliveries(release_signal), acquired = deliveries(acquire_signal)
    if (released !== seenRelease) {
      seenRelease = released
      if (active) await release()
    }
    if (acquired !== seenAcquire) {
      seenAcquire = acquired
      if (!active) {
        await acquire()
        retry_at = Date.now() + retry_ms
        return active && master
      }
      await io.release_vt(VT.ACKACQ).catch(report)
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
    unwatch({ release: release_signal, acquire: acquire_signal })
    if (typeof dispose === 'function') dispose()
    return null
  }
  return {
    active: () => active && master,
    release_requested: () => running && active && deliveries(release_signal) !== seenRelease,
    acquire_requested: () => running && !active && deliveries(acquire_signal) !== seenAcquire,
    tick,
    stop,
    wake_signal,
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
  const mode = options.vtMode ?? 'handover', explicit_vt = explicit_vt_of(options)
  if (mode === 'none') return passive(options, false)
  if (mode === 'seat' && (options.consoleOwner !== true || explicit_vt === 0)) return passive(options, true)
  const activate = options.activate !== false && mode === 'handover', base_paths = options.paths ?? CONSOLE_PATHS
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
    return watcher(
      options,
      log,
      explicit_vt || opened.active || 0,
      `dominux: ${ioctl.message}; continuing without VT control`,
    )
  }
  const signals = 'signals' in options ? options.signals : await watch_signals().catch(the_error)
  if (signals instanceof Error) {
    await shim.close(opened.fd).catch(noop)
    if (mode === 'seat') return passive(options, true)
    return watcher(
      options,
      log,
      explicit_vt || opened.active || 0,
      `dominux: ${signals.message}; continuing without VT control`,
    )
  }
  const located = explicit_vt > 0
    ? { fd: opened.fd, vt: explicit_vt }
    : await locate(shim, ioctl, opened, paths, opener).catch(the_error)
  if (!is_opened(located)) {
    unwatch(signals)
    if (mode === 'seat') return passive(options, true)
    return watcher(options, log, explicit_vt || opened.active || 0, LOST_CONSOLE)
  }
  const started = await start(shim, ioctl, located.fd, located.vt, { activate }).catch(the_error)
  if (started instanceof Error) {
    await shim.close(located.fd).catch(noop)
    unwatch(signals)
    if (mode === 'seat') return passive(options, true)
    return watcher(options, log, located.vt, `dominux: ${started.message}; continuing without VT control`)
  }
  const process = started.process === true
  if (!process) unwatch(signals)
  log(`dominux: VT console ${opened.path}; VT ${started.vt}; VT_PROCESS ${process ? 'set' : 'not set'}`)
  const injected_reader = options.read_active_vt ?? options.active_vt ?? null
  const watched = !process && mode !== 'seat' && injected_reader === null ? watch_active_vt() : null
  const reader = injected_reader ?? watched?.reader ?? read_active_vt
  return create_control({
    io: console_io(shim, ioctl, options, located.fd, started.previous),
    release_signal: process && signals != null ? signals.release : null,
    acquire_signal: process && signals != null ? signals.acquire : null,
    vt: started.vt,
    active_vt: process || mode === 'seat' ? null : reader,
    dispose: watched?.dispose ?? null,
    wake_signal: watched?.wake ?? null,
    watch_ms: watched === null ? options.watch_ms ?? WATCH_MS : 0,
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
const watch_active_vt = () => {
  let current = 0, source = null, stop = null
  try {
    source = fileSignal(ACTIVE_PATH, { encoding: 'utf8' })
    stop = effect(() => {
      const parsed = parse_active_vt(source.value)
      if (parsed !== null) current = parsed
    })
  } catch (error) {
    return null
  }
  return {
    reader: () => current,
    wake: source,
    dispose: () => {
      stop()
      if (typeof source.dispose === 'function') source.dispose()
    },
  }
}
const watcher = async (options, log, vt, message) => {
  if (message !== null) log(message)
  const injected = options.read_active_vt ?? options.active_vt ?? null
  const watched = injected === null ? watch_active_vt() : null
  const reader = injected ?? watched?.reader ?? read_active_vt
  const initial = vt > 0 ? vt : await initial_vt(reader)
  return create_control({
    io: master_io(options, reader),
    signal: null,
    vt: initial,
    active_vt: reader,
    dispose: watched?.dispose ?? null,
    wake_signal: watched?.wake ?? null,
    watch_ms: watched === null ? options.watch_ms ?? WATCH_MS : 0,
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
  set_master: options.lease === true
    ? async () => null
    : () => (options.set_master ?? (() => set_master(options.drm_fd)))(),
  drop_master: options.lease === true
    ? async () => null
    : () => (options.drop_master ?? (() => drop_master(options.drm_fd)))(),
  close: async () => null,
})
const unwatch = (signals) => {
  for (const signal of [signals?.release, signals?.acquire]) {
    if (typeof signal?.dispose === 'function') signal.dispose()
  }
  return null
}
const watch_signals = async () => ({ release: await onSignal(RELEASE_SIGNAL), acquire: await onSignal(ACQUIRE_SIGNAL) })
const console_io = (shim, ioctl, options, fd, previous) => ({
  kd_mode: (mode) => scalar_ioctl(shim, ioctl, fd, IOCTL.KDSETMODE, mode),
  release_vt: (value) => scalar_ioctl(shim, ioctl, fd, IOCTL.VT_RELDISP, value),
  restore_mode: () => restore_mode(shim, fd, previous),
  current_vt: () => active_vt(shim, fd),
  set_master: options.lease === true
    ? async () => null
    : () => (options.set_master ?? (() => set_master(options.drm_fd)))(),
  drop_master: options.lease === true
    ? async () => null
    : () => (options.drop_master ?? (() => drop_master(options.drm_fd)))(),
  close: () => shim.close(fd),
})
