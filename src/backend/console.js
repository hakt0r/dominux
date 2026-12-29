import { readFile } from 'rt:io'
import { SIG } from 'rt:os'
import { dlopen } from 'rt:ffi'
import { read_bytes, write_bytes } from './shim.js'
import { noop, the_error, the_null } from '../async.js'
export const CONSOLE_ROWS = 25, CONSOLE_COLS = 80, DEFAULT_PATH = '/dev/vcs1', CONSOLE_PATH = '/dev/console'
export const ACTIVE_PATH = '/sys/class/tty/tty0/active', POLL_MS = 1000, VCS_PREFIX = '/dev/vcs', ACTIVE_VT = /tty(\d+)/
const decoder = new TextDecoder('utf-8', { fatal: false }), is_blank = (line) => line.trim() === ''
const clean_row = (row) => row.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+$/, '')
export const parse_screen = (data, { rows = CONSOLE_ROWS, cols = CONSOLE_COLS } = {}) => {
  const text = typeof data === 'string' ? data : decoder.decode(data ?? new Uint8Array())
  const height = Math.max(1, Math.floor(rows)), width = Math.max(1, Math.floor(cols)), out = []
  for (let row = 0; row < height; row++) {
    const from = row * width
    out.push(clean_row(text.slice(from, from + width)))
  }
  return out
}
export const tail_lines = (screen) =>
  (Array.isArray(screen) ? screen : []).filter((line) => typeof line === 'string' && !is_blank(line))
export const new_lines = (previous, next) => {
  const before = Array.isArray(previous) ? previous : []
  const after = Array.isArray(next) ? next : []
  if (before.length === 0) return after
  const limit = Math.min(before.length, after.length)
  for (let shared = limit; shared > 0; shared--) {
    let same = true
    for (let index = 0; index < shared; index++) {
      if (before[before.length - shared + index] !== after[index]) {
        same = false
        break
      }
    }
    if (same) return after.slice(shared)
  }
  return after
}
export const parse_active_vt = (name) => {
  const match = ACTIVE_VT.exec(String(name ?? ''))
  return match === null ? null : Number(match[1])
}
export const read_active_vt = async ({ read = readFile } = {}) => {
  const name = await Promise.resolve()
    .then(() => read(ACTIVE_PATH, { encoding: 'utf8' })).catch(the_null)
  return parse_active_vt(name)
}
const console_candidates = (path, vt) => {
  const wanted = [path ?? DEFAULT_PATH, vt == null ? null : `${VCS_PREFIX}${vt}`, CONSOLE_PATH]
  const unique = []
  for (const candidate of wanted) if (candidate !== null && !unique.includes(candidate)) unique.push(candidate)
  return unique
}
export const read_console = async (
  { rows = CONSOLE_ROWS, cols = CONSOLE_COLS, read = readFile, active = read_active_vt, path = null } = {},
) => {
  const vt = path === null ? await Promise.resolve().then(() => active({ read })).catch(the_null) : null
  let blank = null
  for (const candidate of console_candidates(path, vt)) {
    const data = await Promise.resolve().then(() => read(candidate)).catch(the_null)
    if (data == null) continue
    const screen = parse_screen(data, { rows, cols })
    if (tail_lines(screen).length > 0) return screen
    if (blank === null) blank = screen
  }
  return blank ?? []
}
export const console_lines = async (options = {}) => tail_lines(await read_console(options))
export const create_console_source = (
  { read = read_console, rows = CONSOLE_ROWS, cols = CONSOLE_COLS, interval_ms = POLL_MS } = {},
) => {
  let previous = null
  let lastPoll = -Infinity, polling = false
  const poll = (t = Date.now()) => {
    if (polling || t - lastPoll < interval_ms) return Promise.resolve(null)
    lastPoll = t
    polling = true
    return Promise.resolve().then(() => read({ rows, cols })).catch(the_error).then((screen) => {
      polling = false
      if (screen instanceof Error || !Array.isArray(screen)) return null
      const next = tail_lines(screen), added = new_lines(previous, next)
      previous = next
      return added.length === 0 ? null : added
    })
  }
  return { poll }
}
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
export const KD = Object.freeze({ TEXT: 0x00, GRAPHICS: 0x01 }), VT = Object.freeze({ AUTO: 0, PROCESS: 1, ACKACQ: 2 })
export const RELEASE_SWITCH = 1, VT_MODE_SIZE = 8, VT_STAT_SIZE = 6, RELEASE_SIGNAL = SIG.SIGRTMIN,
  ACQUIRE_SIGNAL = RELEASE_SIGNAL + 1
const O_RDWR = 2, O_NOCTTY = 0x100, INT_SIZE = 4, LIBC_CANDIDATES = ['libc.so.6', 'libc.so']
const probe = new Uint16Array([1])
export const NATIVE_LITTLE_ENDIAN = new Uint8Array(probe.buffer)[0] === 1
let ioctl_loading = null
export const encode_vt_mode = ({ mode = VT.AUTO, waitv = 0, relsig = 0, acqsig = 0, frsig = 0 } = {}) => {
  const bytes = new Uint8Array(VT_MODE_SIZE), view = new DataView(bytes.buffer)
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
const process_mode = () =>
  encode_vt_mode({ mode: VT.PROCESS, relsig: RELEASE_SIGNAL, acqsig: ACQUIRE_SIGNAL })
const is_opened = (opened) =>
  opened != null && !(opened instanceof Error) &&
  Number.isInteger(opened.fd) && opened.fd >= 0
export const open_tty = async (paths, shim, probe_console = probe_vt) => {
  for (const path of paths) {
    const fd = await shim.open(path, O_RDWR | O_NOCTTY, 0).catch(the_error)
    if (fd instanceof Error || !(fd >= 0)) continue
    const active = await Promise.resolve().then(() => probe_console(shim, fd)).catch(the_error)
    if (!(active > 0)) {
      await shim.close(fd).catch(noop)
      continue
    }
    return { fd, path, active }
  }
  return null
}
export const load_ioctl = () => {
  if (ioctl_loading === null) {
    ioctl_loading = open_ioctl().catch((error) => {
      ioctl_loading = null
      throw error
    })
  }
  return ioctl_loading
}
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
export const pointer_ioctl = async (shim, fd, request, size, fill) => {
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
export const scalar_ioctl = async (shim, ioctl, fd, request, value) => {
  const rc = await ioctl(fd, request, value)
  if (rc < 0) throw await error_for(shim, request)
  return null
}
export const active_vt = async (shim, fd) => {
  const bytes = await pointer_ioctl(shim, fd, IOCTL.VT_GETSTATE, VT_STAT_SIZE).catch(the_error)
  return bytes instanceof Error ? 0 : decode_vt_stat(bytes).v_active
}
export const probe_vt = (shim, fd) => active_vt(shim, fd)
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
export const locate = async (shim, ioctl, opened, paths, opener) => {
  const active = opened.active > 0 ? opened.active : await active_vt(shim, opened.fd)
  if (active > 0) return { fd: opened.fd, vt: active }
  const system_vt = await read_active_vt().catch(the_error)
  const original = Number.isInteger(system_vt) && system_vt > 0 ? system_vt : 0, free = await free_vt(shim, opened.fd)
  if (free === 0) {
    await shim.close(opened.fd).catch(noop)
    return null
  }
  return activated_console(shim, ioctl, opened, free, paths, opener, original)
}
export const activated_console = async (shim, ioctl, opened, vt, paths, opener, original = 0) => {
  const switched = await activate(shim, ioctl, opened.fd, vt).catch(the_error)
  if (switched instanceof Error) {
    await shim.close(opened.fd).catch(noop)
    return switched
  }
  const reopened = await Promise.resolve().then(() => opener(paths)).catch(the_error)
  if (!is_opened(reopened)) {
    if (original > 0) await activate(shim, ioctl, opened.fd, original).catch(noop)
    await shim.close(opened.fd).catch(noop)
    return reopened instanceof Error ? reopened : new Error('dominux: cannot reopen the console VT')
  }
  await shim.close(opened.fd).catch(noop)
  return { fd: reopened.fd, vt, original }
}
export const start = async (shim, ioctl, fd, vt, options = {}) => {
  const current = await active_vt(shim, fd)
  const saved = await pointer_ioctl(shim, fd, IOCTL.VT_GETMODE, VT_MODE_SIZE).catch(the_error)
  const previous = saved instanceof Error ? null : saved
  const set = await pointer_ioctl(shim, fd, IOCTL.VT_SETMODE, VT_MODE_SIZE, process_mode()).then(() => true, the_error)
  if (set instanceof Error) {
    await scalar_ioctl(shim, ioctl, fd, IOCTL.KDSETMODE, KD.GRAPHICS).catch(noop)
    return { vt, previous, process: false }
  }
  try {
    await claim(shim, ioctl, fd, vt, current, options.activate !== false)
  } catch (error) {
    await restore_mode(shim, fd, previous).catch(noop)
    throw error
  }
  return { vt, previous, process: true }
}
const claim = async (shim, ioctl, fd, vt, current, activate_vt) => {
  if (activate_vt && current !== 0 && current !== vt) await activate(shim, ioctl, fd, vt)
  return scalar_ioctl(shim, ioctl, fd, IOCTL.KDSETMODE, KD.GRAPHICS)
}
export const restore_mode = (shim, fd, previous) =>
  pointer_ioctl(shim, fd, IOCTL.VT_SETMODE, VT_MODE_SIZE, previous ?? encode_vt_mode({}))
