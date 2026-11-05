// vtprobe — exercise the guest's VT_PROCESS handshake from a second process.
// Stage with scripts/stage-probes.sh; the init runs it once the X server listens.
// It polls VT_GETMODE until the server owns the VT, switches away and back, and
// records the server's per-thread signal masks so a stalled switch names its
// cause instead of guessing.
//
// If the kernel's process-directed relsig/acqsig does not reach the server's
// signal watch (another runtime thread consumes it), the probe re-sends the
// same signal to the VT-owning thread and says so.
// /etc/dominux-vt-no-relay disables that relay for a pure kernel-delivery run.

import { exit } from 'rt:os'
import { env, readDir } from 'rt:io'
import { dlopen } from 'rt:ffi'
import { load_shim, read_bytes } from '../src/backend/shim.js'
import { IOCTL, VT_MODE_SIZE, VT_STAT_SIZE, VT, decode_vt_mode, decode_vt_stat } from '../src/backend/vt.js'

const CONSOLES = Object.freeze(['/dev/tty0', '/dev/console'])
const NO_RELAY_PATH = '/etc/dominux-vt-no-relay'
const O_RDONLY = 0
const O_RDWR_NOCTTY = 0x102
const CLAIM_POLL_MS = 500
const CLAIM_TRIES = 60
const SWITCH_SETTLE_MS = 2000
const PROC_SIZE = 4096
const SIGNAL_FIELDS = Object.freeze(['State', 'SigBlk', 'SigPnd', 'ShdPnd', 'SigCgt'])
const LIBC = 'libc.so.6'
const IOCTL_SIGNATURE = 'i32(i32, i64, i64)'
const TGKILL_SIGNATURE = 'i32(i32, i32, i32)'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const the_error = (error) => error
const say = (...parts) => console.log('VTPROBE', ...parts)

const open_console = async (shim) => {
  for (const path of CONSOLES) {
    const fd = await shim.open(path, O_RDWR_NOCTTY, 0).catch(the_error)
    if (!(fd instanceof Error) && fd >= 0) return { fd, path }
  }
  return null
}

const read_path = async (shim, path) => {
  const fd = await shim.open(path, O_RDONLY, 0).catch(the_error)
  if (fd instanceof Error || fd < 0) return null
  const ptr = await shim.alloc(PROC_SIZE)
  const count = await shim.read(fd, ptr, PROC_SIZE).catch(the_error)
  const bytes = count instanceof Error || count <= 0 ? new Uint8Array(0) : await read_bytes(ptr, count)
  await shim.free(ptr).catch(the_error)
  await shim.close(fd).catch(the_error)
  return new TextDecoder().decode(bytes)
}

const field = (text, name) => {
  const match = new RegExp(`^${name}:\\s*(.*)$`, 'm').exec(text ?? '')
  return match === null ? '-' : match[1].trim()
}

const server_pid = () => Number(env('DOMINUX_SERVER_PID') ?? 0)

const report_signal = async (shim, label) => {
  const pid = server_pid()
  if (!(pid > 0)) return null
  const text = await read_path(shim, `/proc/${pid}/status`)
  const values = SIGNAL_FIELDS.map((name) => `${name}=${field(text, name)}`)
  say('signal', label, `pid=${pid}`, ...values)
  return null
}

const report_threads = async (shim, label) => {
  const pid = server_pid()
  if (!(pid > 0)) return null
  const directory = `/proc/${pid}/task`
  const entries = await Promise.resolve().then(() => readDir(directory)).catch(the_error)
  if (entries instanceof Error) return null
  for (const entry of entries) {
    const tid = entry?.name ?? String(entry)
    const text = await read_path(shim, `${directory}/${tid}/status`)
    say('thread', label, `tid=${tid}`, `SigBlk=${field(text, 'SigBlk')}`, `SigCgt=${field(text, 'SigCgt')}`)
  }
  return null
}

const load_symbol = async (name, signature) => {
  const lib = await dlopen(LIBC)
  return lib.symbol(name, signature)
}

const read_struct = async (shim, fd, request, size) => {
  const ptr = await shim.alloc(size)
  const rc = await shim.ioctl(fd, request, ptr).catch(the_error)
  const bytes = rc instanceof Error || rc < 0 ? null : await read_bytes(ptr, size)
  await shim.free(ptr).catch(the_error)
  return bytes
}

const mode_text = (bytes) => {
  const mode = decode_vt_mode(bytes)
  return `mode=${mode.mode} waitv=${mode.waitv} relsig=${mode.relsig} acqsig=${mode.acqsig} frsig=${mode.frsig}`
}

const state_text = (bytes) => {
  const state = decode_vt_stat(bytes)
  return `active=${state.v_active} signal=${state.v_signal} state=${state.v_state}`
}

const wait_for_process_mode = async (shim, fd) => {
  for (let attempt = 0; attempt < CLAIM_TRIES; attempt++) {
    const bytes = await read_struct(shim, fd, IOCTL.VT_GETMODE, VT_MODE_SIZE)
    if (bytes !== null && decode_vt_mode(bytes).mode === VT.PROCESS) return bytes
    await sleep(CLAIM_POLL_MS)
  }
  return null
}

const print_state = async (shim, fd, label) => {
  const bytes = await read_struct(shim, fd, IOCTL.VT_GETSTATE, VT_STAT_SIZE)
  say('state', label, bytes === null ? 'unreadable' : state_text(bytes))
  return bytes
}

const relay_signal = async (shim, fd, tgkill, signal, label) => {
  const pid = server_pid()
  say('kernel-relay', label, `kernel signal did not move the VT; sending ${signal} to tid ${pid}`)
  const sent = await tgkill(pid, pid, signal).catch(the_error)
  say('nudge', label, sent instanceof Error ? `fail ${sent.message}` : `rc ${sent}`)
  await sleep(SWITCH_SETTLE_MS)
  await report_signal(shim, `${label}-nudged`)
  await print_state(shim, fd, `${label}-nudged`)
  return null
}

// One kernel signal cannot be trusted twice: the release proved whether the
// process-directed path reaches the signal watch. If it did not, the matching
// acquire on the way home is relayed too; if it did, the acquire is left alone.
const switch_to = async (context, vt, label) => {
  const result = await context.ioctl(context.fd, IOCTL.VT_ACTIVATE, vt).catch(the_error)
  say(`activate ${vt}`, result instanceof Error ? `fail ${result.message}` : `rc ${result}`)
  await sleep(SWITCH_SETTLE_MS)
  await report_signal(context.shim, label)
  const first = await print_state(context.shim, context.fd, label)
  const moved = first !== null && decode_vt_stat(first).v_active === vt
  if (moved && !(context.relayed === true && vt === 1)) return null
  if (context.relay !== true || !(server_pid() > 0) || !(context.signal > 0)) return null
  if (!moved) context.relayed = true
  return relay_signal(context.shim, context.fd, context.tgkill, context.signal, label)
}

const main = async () => {
  const shim = await load_shim()
  const opened = await open_console(shim)
  if (opened === null) {
    say('fail no console tty')
    return 1
  }
  say('fd', opened.fd, opened.path)
  const ioctl = await load_symbol('ioctl', IOCTL_SIGNATURE)
  const tgkill = await load_symbol('tgkill', TGKILL_SIGNATURE)
  const relay = (await read_path(shim, NO_RELAY_PATH)) === null
  say('relay', relay ? 'on' : 'off')
  const claimed = await wait_for_process_mode(shim, opened.fd)
  if (claimed === null) {
    say('fail server never claimed VT_PROCESS')
    return 1
  }
  const mode = decode_vt_mode(claimed)
  say('mode', mode_text(claimed))
  await report_signal(shim, 'before')
  await report_threads(shim, 'before')
  await print_state(shim, opened.fd, 'before')
  const context = {
    shim,
    fd: opened.fd,
    relay,
    signal: mode.relsig,
    tgkill: (tgid, tid, signo) => tgkill.call(tgid, tid, signo),
    ioctl: (fd, request, value) => ioctl.call(fd, request, value),
  }
  await switch_to(context, 2, 'after-2')
  await switch_to(context, 1, 'after-1')
  await shim.close(opened.fd).catch(the_error)
  say('done')
  return 0
}

const status = await main().catch((error) => {
  say('fail', error?.message ?? String(error))
  return 1
})
if (status !== 0) exit(status)
