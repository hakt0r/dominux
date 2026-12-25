// vt — console ownership: the VT_PROCESS handshake, KD_GRAPHICS and DRM master.
// A signal only counts a delivery; every ioctl runs on the server's tick.

import { onSignal, SIG } from 'rt:os'
import { dlopen } from 'rt:ffi'
import { load_shim, read_bytes, write_bytes } from './shim.js'
import { drop_master, set_master } from './drm.js'

export const IOCTL = Object.freeze({
  VT_OPENQRY: 0x5600,
  VT_GETMODE: 0x5601,
  VT_SETMODE: 0x5602,
  VT_GETSTATE: 0x5603,
  VT_RELDISP: 0x5605,
  VT_ACTIVATE: 0x5606,
  VT_WAITACTIVE: 0x5607,
  KDSETMODE: 0x4b3a,
})

export const KD = Object.freeze({ TEXT: 0x00, GRAPHICS: 0x01 })

// linux/vt.h: VT_AUTO is 0 and VT_PROCESS is 1; passing VT_AUTO to VT_SETMODE
// makes the kernel switch VTs without asking us, so the handshake needs
// VT_PROCESS. VT_RELDISP takes 1 to complete a switch away from us and
// VT_ACKACQ to acknowledge that we have the VT again.
export const VT = Object.freeze({ AUTO: 0, PROCESS: 1, ACKACQ: 2 })
export const RELEASE_SWITCH = 1

// sizeof(struct vt_mode): u8 mode, u8 waitv, s16 relsig, s16 acqsig,
// s16 frsig. sizeof(struct vt_stat): three u16 fields.
export const VT_MODE_SIZE = 8
export const VT_STAT_SIZE = 6

// A realtime signal keeps the VT handshake clear of SIGUSR1/SIGUSR2, which the
// runtime's trace toggle and ordinary `kill -USR2` reloads already own.
export const RELEASE_SIGNAL = SIG.SIGRTMIN
export const CONSOLE_PATHS = Object.freeze(['/dev/tty0', '/dev/console'])

const O_RDWR = 2
const O_NOCTTY = 0x100
const INT_SIZE = 4
const MASTER_RETRY_MS = 250
const MAX_REPORTED = 8
const LIBC_CANDIDATES = ['libc.so.6', 'libc.so']
const the_error = (error) => error
const noop = () => {}
const console_log = (message) => console.error(message)

let ioctl_loading = null

const probe = new Uint16Array([1])
export const NATIVE_LITTLE_ENDIAN = new Uint8Array(probe.buffer)[0] === 1

export const encode_vt_mode = ({ mode = VT.AUTO, waitv = 0, relsig = 0, acqsig = 0, frsig = 0 } = {}) => {
  const bytes = new Uint8Array(VT_MODE_SIZE)
  const view = new DataView(bytes.buffer)
  view.setUint8(0, mode)
  view.setUint8(1, waitv)
  view.setInt16(2, relsig, NATIVE_LITTLE_ENDIAN)
  view.setInt16(4, acqsig, NATIVE_LITTLE_ENDIAN)
  view.setInt16(6, frsig, NATIVE_LITTLE_ENDIAN)
  return bytes
}

export const decode_vt_mode = (bytes) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return {
    mode: view.getUint8(0),
    waitv: view.getUint8(1),
    relsig: view.getInt16(2, NATIVE_LITTLE_ENDIAN),
    acqsig: view.getInt16(4, NATIVE_LITTLE_ENDIAN),
    frsig: view.getInt16(6, NATIVE_LITTLE_ENDIAN),
  }
}

export const decode_vt_stat = (bytes) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return {
    v_active: view.getUint16(0, NATIVE_LITTLE_ENDIAN),
    v_signal: view.getUint16(2, NATIVE_LITTLE_ENDIAN),
    v_state: view.getUint16(4, NATIVE_LITTLE_ENDIAN),
  }
}

const process_mode = () => encode_vt_mode({
  mode: VT.PROCESS,
  relsig: RELEASE_SIGNAL,
  acqsig: RELEASE_SIGNAL,
})

const deliveries = (signal) => Number(signal?.value ?? 0)

export const create_control = ({
  io,
  signal = null,
  vt = 0,
  on_acquired = null,
  on_released = null,
  log = null,
  retry_ms = MASTER_RETRY_MS,
} = {}) => {
  const reported = new Set()
  const report = (error) => {
    const message = error instanceof Error ? error.message : String(error)
    if (log === null || reported.has(message)) return null
    if (reported.size >= MAX_REPORTED) reported.delete(reported.values().next().value)
    reported.add(message)
    log(message)
    return null
  }
  let running = true
  let active = true
  let master = true
  let verify_next = true
  let seen = deliveries(signal)
  let retry_at = 0

  // The release notification the kernel raises for a switch away can coalesce
  // with the acquire notification if both arrive in one tick, and one signal
  // cannot name a direction. After an acquire, one VT_GETSTATE says which VT
  // the console actually ended up on; a switch away that overtook the acquire
  // shows up as someone else's VT and we stop presenting.
  const say = (message) => (log === null ? null : log(message))

  const verify = async () => {
    if (!(vt > 0)) return true
    const current = await io.current_vt().catch(the_error)
    if (current instanceof Error || current === 0 || current === vt) return true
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

  const tick = async () => {
    if (!running) return false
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
      if (Date.now() < retry_at) return false
      retry_at = Date.now() + retry_ms
      await acquire()
      return active && master
    }
    return true
  }

  const stop = async () => {
    if (!running) return null
    running = false
    active = false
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
    active: () => active,
    release_requested: () => running && active && deliveries(signal) !== seen,
    acquire_requested: () => running && !active && deliveries(signal) !== seen,
    tick,
    stop,
  }
}

export const open_vt = async (options = {}) => {
  const log = options.log ?? console_log
  const paths = options.paths ?? CONSOLE_PATHS
  const opener = options.open_console ?? open_tty
  const opened = await Promise.resolve().then(() => opener(paths)).catch(the_error)
  if (opened === null || opened === undefined || opened instanceof Error) {
    return warn(log, 'dominux: no VT console; continuing without VT control')
  }
  const shim = await load_shim().catch(the_error)
  if (shim instanceof Error) return warn(log, `dominux: ${shim.message}; continuing without VT control`)
  const ioctl = await load_ioctl().catch(the_error)
  if (ioctl instanceof Error) {
    await shim.close(opened.fd).catch(noop)
    return warn(log, `dominux: ${ioctl.message}; continuing without VT control`)
  }
  const signal = await watch_signal().catch(the_error)
  if (signal instanceof Error) {
    await shim.close(opened.fd).catch(noop)
    return warn(log, `dominux: ${signal.message}; continuing without VT control`)
  }
  const located = await locate(shim, ioctl, opened, paths, opener).catch(the_error)
  if (located === null || located === undefined || located instanceof Error) {
    unwatch(signal)
    return warn(log, 'dominux: cannot take over the console VT; continuing without VT control')
  }
  const started = await start(shim, ioctl, located.fd, located.vt).catch(the_error)
  if (started instanceof Error) {
    await shim.close(located.fd).catch(noop)
    unwatch(signal)
    return warn(log, `dominux: ${started.message}; continuing without VT control`)
  }
  return create_control({
    io: console_io(shim, ioctl, options.drm_fd, located.fd, started.previous),
    signal,
    vt: started.vt,
    on_acquired: options.on_acquired ?? null,
    on_released: options.on_released ?? null,
    log,
  })
}

const warn = (log, message) => {
  log(message)
  return null
}

const unwatch = (signal) => {
  if (typeof signal?.dispose !== 'function') return null
  signal.dispose()
  return null
}

const watch_signal = async () => onSignal(RELEASE_SIGNAL)

const open_tty = async (paths) => {
  const shim = await load_shim()
  for (const path of paths) {
    const fd = await shim.open(path, O_RDWR | O_NOCTTY, 0).catch(the_error)
    if (!(fd instanceof Error) && fd >= 0) return { fd, path }
  }
  return null
}

const load_ioctl = () => {
  if (ioctl_loading === null) {
    ioctl_loading = open_ioctl().catch((error) => {
      ioctl_loading = null
      throw error
    })
  }
  return ioctl_loading
}

// dx_ioctl forwards its third argument as a pointer; VT_ACTIVATE, VT_WAITACTIVE,
// VT_RELDISP and KDSETMODE take the value in that register slot instead, so they
// go through libc's variadic ioctl with an integer prototype.
const open_ioctl = async () => {
  let failure = null
  const remember = (error) => (failure = error, null)
  for (const candidate of LIBC_CANDIDATES) {
    const lib = await dlopen(candidate).catch(remember)
    if (lib === null) continue
    const symbol = await lib.symbol('ioctl', 'i32(i32, i64, i64)').catch(remember)
    if (symbol === null) continue
    return (fd, request, value) => symbol.call(fd, request, value)
  }
  throw failure ?? new Error('libc ioctl is unavailable')
}

const error_for = async (shim, request) =>
  new Error(`VT ioctl 0x${request.toString(16)}: ${await shim.strerror(await shim.errno())}`)

const pointer_ioctl = async (shim, fd, request, size, fill) => {
  const ptr = await shim.alloc(size)
  if (fill !== undefined) await write_bytes(ptr, fill)
  const rc = await shim.ioctl(fd, request, ptr)
  if (rc < 0) {
    const failure = await error_for(shim, request)
    await shim.free(ptr)
    throw failure
  }
  const bytes = await read_bytes(ptr, size)
  await shim.free(ptr)
  return bytes
}

const scalar_ioctl = async (shim, ioctl, fd, request, value) => {
  const rc = await ioctl(fd, request, value)
  if (rc < 0) throw await error_for(shim, request)
  return null
}

const active_vt = async (shim, fd) => {
  const bytes = await pointer_ioctl(shim, fd, IOCTL.VT_GETSTATE, VT_STAT_SIZE).catch(the_error)
  return bytes instanceof Error ? 0 : decode_vt_stat(bytes).v_active
}

const free_vt = async (shim, fd) => {
  const bytes = await pointer_ioctl(shim, fd, IOCTL.VT_OPENQRY, INT_SIZE).catch(the_error)
  if (bytes instanceof Error) return 0
  const value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(0, NATIVE_LITTLE_ENDIAN)
  return value > 0 ? value : 0
}

const activate = async (shim, ioctl, fd, vt) => {
  await scalar_ioctl(shim, ioctl, fd, IOCTL.VT_ACTIVATE, vt)
  return scalar_ioctl(shim, ioctl, fd, IOCTL.VT_WAITACTIVE, vt)
}

const locate = async (shim, ioctl, opened, paths, opener) => {
  const active = await active_vt(shim, opened.fd)
  if (active > 0) return { fd: opened.fd, vt: active }
  const free = await free_vt(shim, opened.fd)
  if (free === 0) {
    await shim.close(opened.fd).catch(noop)
    return null
  }
  return activated_console(shim, ioctl, opened.fd, free, paths, opener)
}

// /dev/tty0 binds to the foreground VT at open time, so the fd must be reopened
// after VT_ACTIVATE or every later ioctl would address the old VT.
const activated_console = async (shim, ioctl, fd, vt, paths, opener) => {
  const switched = await activate(shim, ioctl, fd, vt).catch(the_error)
  await shim.close(fd).catch(noop)
  if (switched instanceof Error) return null
  const reopened = await Promise.resolve().then(() => opener(paths)).catch(the_error)
  if (reopened === null || reopened === undefined || reopened instanceof Error) return null
  return { fd: reopened.fd, vt }
}

const start = async (shim, ioctl, fd, vt) => {
  const current = await active_vt(shim, fd)
  const saved = await pointer_ioctl(shim, fd, IOCTL.VT_GETMODE, VT_MODE_SIZE).catch(the_error)
  const previous = saved instanceof Error ? null : saved
  await pointer_ioctl(shim, fd, IOCTL.VT_SETMODE, VT_MODE_SIZE, process_mode())
  try {
    await claim(shim, ioctl, fd, vt, current)
  } catch (error) {
    await restore_mode(shim, fd, previous).catch(noop)
    throw error
  }
  return { vt, previous }
}

const claim = async (shim, ioctl, fd, vt, current) => {
  if (current !== 0 && current !== vt) await activate(shim, ioctl, fd, vt)
  return scalar_ioctl(shim, ioctl, fd, IOCTL.KDSETMODE, KD.GRAPHICS)
}

const restore_mode = (shim, fd, previous) =>
  pointer_ioctl(shim, fd, IOCTL.VT_SETMODE, VT_MODE_SIZE, previous ?? encode_vt_mode({}))

const console_io = (shim, ioctl, drm_fd, fd, previous) => ({
  kd_mode: (mode) => scalar_ioctl(shim, ioctl, fd, IOCTL.KDSETMODE, mode),
  release_vt: (value) => scalar_ioctl(shim, ioctl, fd, IOCTL.VT_RELDISP, value),
  restore_mode: () => restore_mode(shim, fd, previous),
  current_vt: () => active_vt(shim, fd),
  set_master: () => set_master(drm_fd),
  drop_master: () => drop_master(drm_fd),
  close: () => shim.close(fd),
})
