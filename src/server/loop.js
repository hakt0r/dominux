// loop — one poll, one drain, one flush per tick. No per-event JS wakeups.

import { mkdir, chmod, readFile, writeFile, remove } from 'rt:io'
import { onSignal, SIG, expectBlock } from 'rt:os'
import { FOCUS } from 'rt:x11/server/protocol/opcodes.js'
import { open_log } from '../log.js'
import { create_client, receive, take_output, keep_remainder, close_client, release_client_id } from './connection.js'
import { free_resource } from 'rt:x11/server/resources.js'
import { absolute_position, destroy_subtree } from 'rt:x11/server/windows.js'
import { drawable_destroy, scene_changed } from './drawables.js'
import { mark_damage } from 'rt:x11/server/damage.js'
import { notify_destroy } from 'rt:x11/server/events.js'
import { load_shim } from '../backend/shim.js'
import { primary_head } from '../backend/head-model.js'
import { open_wayland } from '../wayland/index.js'
import { masters_of, repeat_key, sync_pointer_cursor } from './input.js'
import { release_client_grabs } from 'rt:x11/server/grabs.js'
import { trace_refresh } from './trace.js'
import { seat_discovery_wait, start_seat_discovery, stop_seat_discovery, tick_seat_discovery } from './discovery.js'
import { bind_tcp, tcp_host_of, tcp_port_of } from './listen.js'

const POLLIN = 1
const POLLOUT = 4
const POLLERR = 8
const POLLHUP = 16
const READ_CHUNK = 65536
const READ_BUDGET = 8
const MAX_FDS = 16
const IDLE_WAIT_MS = 60000
// The display file is polled, not watched, so an idle server has to wake often
// enough to notice a live scale change. Four wake-ups a second are free.
const SCALE_WAIT_MS = 250
const YIELD_MS = 250
const POLL_INTERRUPTED = -2
// One client may already send 3 ms per tick; the tick as a whole must not. Every
// client still gets one 64 KiB slice first, so nobody starves behind a big reply.
const TICK_FLUSH_MS = 6

export const PHASE = Object.freeze({
  poll: 0,
  accept: 1,
  read: 2,
  wayland_dispatch: 3,
  drain: 4,
  repeat: 5,
  scale: 6,
  present: 7,
  wayland_present: 8,
  damage: 9,
  pump: 10,
  clients: 11,
  reap: 12,
  readback: 13,
})

const PHASE_NAMES = Object.freeze([
  'poll.wait', 'clients.accept', 'clients.read', 'wayland.dispatch', 'display.drain',
  'input.repeat', 'scale.check', 'display.present', 'wayland.present', 'damage.flush',
  'flush.pump', 'flush.client', 'reap', 'flush.readback',
])

const noop = () => {}
const no_wayland = () => null

const MAX_TICK_ERRORS = 64

const error_message = (error) => (error instanceof Error ? error.message : String(error))

export const tick_error_reporter = (log) => {
  const seen = new Set()
  return function report_tick_error(error) {
    const message = error_message(error)
    if (seen.has(message)) return null
    if (seen.size >= MAX_TICK_ERRORS) seen.delete(seen.values().next().value)
    seen.add(message)
    log.error('server', 'tick failed', { message })
    return null
  }
}

// A tick that takes longer than a handful of frames starves input and the
// pointer, so it is worth a log line naming the phase that ate the time.
const SLOW_TICK_MS = 120

const format_timings = (times) => {
  const timings = []
  for (let slot = 0; slot < times.length; slot++) {
    if (times[slot] <= 0) continue
    timings.push([PHASE_NAMES[slot], Math.round(times[slot] * 10) / 10])
  }
  return timings
}

export const woken_of = (entries, count, ready) => {
  const woken = []
  for (let index = 0; index < count; index++) {
    const entry = entries[index]
    const events = ready.get(entry.key ?? entry.fd) ?? 0
    if (events !== 0) woken.push([entry.label, events])
  }
  return woken
}

const entry_at = (entries, index, fd, events, key, label) => {
  const entry = entries[index] ?? (entries[index] = { fd: 0, events: 0, key: null, label: '' })
  entry.fd = fd
  entry.events = events
  entry.key = key
  entry.label = label
  return index + 1
}

// Poll entries are rewritten in place every tick: one object per descriptor,
// not one per descriptor per tick. The pool is never longer than the high-water
// mark of live descriptors.
export const fill_entries = (entries, listeners, state, display, wayland) => {
  let count = 0
  for (const listener of listeners) count = entry_at(entries, count, listener.fd, POLLIN, listener, 'listen')
  for (const client of state.clients) {
    const events = POLLIN | (client.pending.length > 0 ? POLLOUT : 0)
    count = entry_at(entries, count, client.fd, events, client, 'client')
  }
  for (const entry of display.poll_fds ?? []) {
    count = entry_at(entries, count, entry.fd, POLLIN, entry, entry.kind ?? 'display')
  }
  const watch = state?.seatDiscovery ?? null
  const watch_fd = typeof watch?.fd === 'function' ? watch.fd() : -1
  if (Number.isInteger(watch_fd) && watch_fd >= 0) count = entry_at(entries, count, watch_fd, POLLIN, 'seat-uevent', 'seat-uevent')
  if (wayland !== null) count = entry_at(entries, count, wayland.fd, POLLIN, 'wayland', 'wayland')
  return count
}

export const clear_entries = (entries, count) => {
  for (let index = count; index < entries.length; index++) entries[index].key = null
  return null
}

const outer_box = (state, window) => {
  const origin = absolute_position(state, window)
  const width = window.width + window.borderWidth * 2
  const height = window.height + window.borderWidth * 2
  return { x: origin.x - window.borderWidth, y: origin.y - window.borderWidth, width, height }
}

const destroy_window = (state, window, silent = false) => {
  const box = outer_box(state, window)
  if (!silent) notify_destroy(state, window)
  destroy_subtree(state, window, destroy_window)
  drawable_destroy(state, window)
  free_resource(state, window.id)
  mark_damage(state, state.screen.root, box.x, box.y, box.width, box.height)
  scene_changed(state)
}

const socket_path = (display) => `/tmp/.X11-unix/X${display}`
const PEER_BYTES = 4096

const lock_pid = (text) => Number.parseInt(text.trim(), 10)

const lock_is_stale = async (lock, text) => {
  const pid = lock_pid(text)
  if (!Number.isInteger(pid) || pid <= 0) return true
  return (await readFile(`/proc/${pid}/cmdline`).catch(() => null)) === null
}

const prepare_socket = async (config, log, shim) => {
  await mkdir('/tmp/.X11-unix').catch(noop)
  await chmod('/tmp/.X11-unix', 0o1777).catch(noop)
  const lock = `/tmp/.X${config.display}-lock`
  const existing = await readFile(lock, { encoding: 'utf8' }).catch(() => null)
  if (existing !== null && !await lock_is_stale(lock, existing)) {
    throw new Error(`dominux: display :${config.display} is already locked (${lock})`)
  }
  if (existing !== null) await remove(socket_path(config.display)).catch(noop)
  const pid = await shim.getpid()
  await writeFile(lock, `${pid}\n`)
  log.debug('server', 'lock acquired', { lock, pid })
  return { path: socket_path(config.display), lock }
}

const bind_socket = async (shim, path, log) => {
  const fd = await shim.socket_unix()
  if (fd < 0) throw new Error(`dominux: socket(2) failed: ${await shim.strerror(await shim.errno())}`)
  const bound = await shim.bind_unix(fd, path, 0o660)
  if (bound < 0) throw new Error(`dominux: bind(${path}) failed: ${await shim.strerror(await shim.errno())}`)
  if ((await shim.listen(fd, 128)) < 0) throw new Error('dominux: listen(2) failed')
  log.info('server', 'listening', { transport: 'unix', path })
  return fd
}

export const prepare_listeners = async (config, log, shim) => {
  const transports = Array.isArray(config.listen) ? config.listen : ['unix']
  if (transports.length === 0) throw new Error('dominux: no listen transport selected')
  const tcpHost = transports.includes('tcp') ? tcp_host_of(config) : null
  const tcpPort = transports.includes('tcp') ? tcp_port_of(config) : null
  const listeners = []
  let lock = null
  let unixPath = null
  if (transports.includes('unix')) {
    const prepared = await prepare_socket(config, log, shim)
    lock = prepared.lock
    unixPath = prepared.path
    listeners.push({ fd: await bind_socket(shim, unixPath, log), transport: 'unix', name: unixPath })
  }
  if (transports.includes('tcp')) {
    listeners.push({ ...await bind_tcp(shim, tcpHost, tcpPort, log), transport: 'tcp' })
  }
  return { listeners, lock, unixPath }
}

export { bind_tcp, tcp_host_of, tcp_port_of }

const write_pollfds = async (shim, block, bytes, view, entries, count) => {
  for (let index = 0; index < count; index++) {
    const entry = entries[index]
    view.setInt32(index * 8, entry.fd, true)
    view.setInt16(index * 8 + 4, entry.events, true)
    view.setInt16(index * 8 + 6, 0, true)
  }
  await shim.write_bytes(block, bytes)
  return count * 8
}

const read_revents = async (shim, block, count, revents) => {
  const bytes = await shim.read_bytes(block, count * 8)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let index = 0; index < count; index++) revents[index] = view.getInt16(index * 8 + 6, true)
  return revents
}

const peer_address = async (shim, fd) => {
  const block = await shim.alloc(PEER_BYTES)
  const kind = await shim.peer_addr(fd, block, PEER_BYTES)
  const text = kind > 0 ? await shim.cstring(block) : ''
  await shim.free(block)
  return text
}

const accept_all = async (state, shim, listener, log) => {
  for (;;) {
    const fd = await shim.accept(listener.fd)
    if (fd < 0) break
    const address = listener.transport === 'tcp' ? await peer_address(shim, fd) : ''
    if (listener.transport === 'tcp') await shim.set_nodelay(fd)
    const client = create_client(state, fd, address, listener.transport)
    if (client === null) {
      await shim.close(fd)
      continue
    }
    log.debug('client', 'accepted', { id: client.id, fd, transport: listener.transport, address })
  }
}

const take_fds = async (shim, fd_block) => {
  const bytes = await shim.read_bytes(fd_block, MAX_FDS * 4)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const fds = []
  for (let i = 0; i < MAX_FDS; i++) {
    const fd = view.getInt32(i * 4, true)
    if (fd >= 0) fds.push(fd)
  }
  return fds
}

// Contract: 0 is EOF and nothing else. -1 is EAGAIN, positive is bytes read;
// a chunk-limited drain returns its byte count, never a bare 0.
const maybe_read = async (state, shim, client, buffer, fd_block) => {
  let drained = 0
  for (let reads = 0; reads < READ_BUDGET; reads++) {
    const got = await shim.recv_fds(client.fd, buffer, READ_CHUNK, fd_block, MAX_FDS)
    if (got < 0) return drained > 0 ? drained : -1
    if (got === 0) return drained > 0 ? drained : 0
    const bytes = await shim.read_bytes(buffer, got)
    const fds = await take_fds(shim, fd_block)
    receive(state, client, bytes, fds)
    drained += got
  }
  return drained
}

const close_fds = async (shim, fds) => {
  for (const fd of fds ?? []) {
    if (!(fd >= 0)) continue
    await Promise.resolve().then(() => shim.close(fd)).catch(noop)
  }
}

const keyboard_pairs = (state) => {
  const masters = masters_of(state)
  return masters instanceof Map && masters.size > 0 ? [...masters.values()] : [null]
}

const repeat_timers_of = (state, pair) => {
  const keyboard = pair === null || pair === undefined ? state.input.keyboard : pair.keyboard
  return keyboard?.repeatTimers ?? (pair === null || pair === undefined ? state.input.repeatTimers ?? null : null)
}

const repeat_keyboard = (state, pair, now) => {
  const keyboard = pair === null || pair === undefined ? state.input.keyboard : pair.keyboard
  const timers = repeat_timers_of(state, pair)
  if (timers === null) return
  if (keyboard.repeatEnabled === false) {
    timers.clear()
    return
  }
  const keysDown = keyboard.keysDown ?? state.input.keysDown
  const interval = 1000 / keyboard.repeatRate
  for (const [keycode, due] of timers) {
    if (keysDown !== undefined && !keysDown.has(keycode)) {
      timers.delete(keycode)
      continue
    }
    if (now < due) continue
    repeat_key(state, keycode, now, pair)
    timers.set(keycode, now + interval)
  }
}

const pump_repeat = (state, now) => {
  for (const pair of keyboard_pairs(state)) repeat_keyboard(state, pair, now)
}

const CLIENT_OUTPUT_LIMIT = 32 * 1024 * 1024
const CLIENT_STALL_MS = 10000
const FLUSH_BUDGET_BYTES = 1024 * 1024
const FLUSH_BUDGET_MS = 3

// A client that stops reading must not pin the server's memory or its grabs: keep
// the unsent bytes, and close the connection once it is clearly not coming back.
const stall_check = async (client, output, sent, shim, log) => {
  if (sent === output.bytes.length) {
    client.stalledSince = 0
    return
  }
  if (sent > 0) {
    client.stalledSince = Date.now()
    return
  }
  if (!(client.stalledSince > 0)) client.stalledSince = Date.now()
  const waited = Date.now() - client.stalledSince
  if (client.pending.length <= CLIENT_OUTPUT_LIMIT && waited < CLIENT_STALL_MS) return
  await close_fds(shim, client.outFds)
  await close_fds(shim, client.fds)
  client.outFds = []
  client.fds = []
  client.pending = new Uint8Array(0)
  client.closed = true
  log.warn('client', 'output stalled, closing', { id: client.id, pending: output.bytes.length, ms: waited })
}

const take_ready = (client) => {
  if (client.pending.length > 0 && client.out.length === 0 && client.outFds.length === 0) {
    return { bytes: client.pending, fds: [] }
  }
  return take_output(client)
}

const over_budget = (deadline, sent) => sent >= FLUSH_BUDGET_BYTES || Date.now() >= deadline

const slice_budget = (until) => Math.min(Date.now() + FLUSH_BUDGET_MS, until)

const send_output = async (shim, client, buffer, output, sent) => {
  const slice = output.bytes.subarray(sent, sent + READ_CHUNK)
  await shim.write_bytes(buffer, slice)
  if (output.fds.length > 0 && sent === 0) {
    return shim.send_fds(client.fd, buffer, slice.length, await fd_block_of(shim, output.fds), output.fds.length)
  }
  return shim.send(client.fd, buffer, slice.length)
}

// A large reply (a full-screen GetImage is ~20 MB) must not drain in one tick:
// each 64 KiB slice costs a copy and a syscall, so the write is capped by bytes
// and time and the remainder waits for the next POLLOUT. One slice is always
// sent, even past the tick budget, so no client waits behind another's reply.
const write_output = async (shim, client, buffer, output, until = Infinity) => {
  if (output.bytes.length === 0) return 0
  const deadline = slice_budget(until)
  let sent = 0
  do {
    const written = await send_output(shim, client, buffer, output, sent)
    if (written <= 0) break
    sent += written
  } while (sent < output.bytes.length && !over_budget(deadline, sent))
  return sent
}

const settle_output = async (client, output, sent, shim, log) => {
  if (sent > 0) {
    await close_fds(shim, output.fds)
    client.outFds = []
  } else {
    client.outFds = output.fds
  }
  keep_remainder(client, output.bytes, sent)
  await stall_check(client, output, sent, shim, log)
}

export const flush_client = async (state, shim, client, buffer, log, until = Infinity) => {
  const output = take_ready(client)
  if (output === null) {
    client.stalledSince = 0
    return
  }
  const sent = await write_output(shim, client, buffer, output, until)
  await settle_output(client, output, sent, shim, log)
}

const fd_block_cache = { block: null }
const fd_block_of = async (shim, fds) => {
  if (fd_block_cache.block === null) fd_block_cache.block = await shim.alloc(64 * 4)
  const bytes = new Uint8Array(fds.length * 4)
  const view = new DataView(bytes.buffer)
  fds.forEach((fd, index) => view.setInt32(index * 4, fd, true))
  await shim.write_bytes(fd_block_cache.block, bytes)
  return fd_block_cache.block
}

const free_client = (state, client) => {
  const owned = [...state.resources.values()].filter((record) => record.owner === client.id)
  const retained = client?.closeDownMode === 1 || client?.closeDownMode === 2
  for (const record of owned) {
    if (record.id === state.screen.root) continue
    if (record.type === 'window') {
      if (!retained) destroy_window(state, record)
      else record.owner = 0
      continue
    }
    if (record.type === 'pixmap' && !retained) drawable_destroy(state, record)
    free_resource(state, record.id)
  }
}

export const reap = async (state, shim, log) => {
  const closed = state.clients.filter((client) => client.closed)
  for (const client of closed) {
    release_client_id(state, client.id)
    release_client_grabs(state, client)
    free_client(state, client)
    await close_fds(shim, client.outFds)
    await close_fds(shim, client.fds)
    client.outFds = []
    client.fds = []
    await Promise.resolve().then(() => shim.close(client.fd)).catch(noop)
    state.clients = state.clients.filter((other) => other !== client)
    log.debug('client', 'closed', { id: client.id })
  }
  if (closed.length > 0) {
    for (const pair of keyboard_pairs(state)) sync_pointer_cursor(state, undefined, pair)
  }
}

const poll_timeout_of = (display, state, now) => {
  const requested = display.poll_timeout?.(state, now)
  if (!Number.isFinite(requested)) return IDLE_WAIT_MS
  return Math.max(0, Math.min(IDLE_WAIT_MS, Math.floor(requested)))
}

const repeat_timeout = (state, now) => {
  let next = IDLE_WAIT_MS
  for (const pair of keyboard_pairs(state)) {
    const timers = repeat_timers_of(state, pair)
    if (timers === null) continue
    for (const due of timers.values()) next = Math.min(next, due - now)
  }
  return Math.max(0, Math.floor(next))
}

const yield_engine = () => new Promise((resolve) => setTimeout(resolve, 0))

const readback_pending = (state) => (state.pendingReadbacks?.length ?? 0) > 0

const screen_box = (state) => {
  const head = primary_head(state.backend)
  if (head !== null && head !== undefined && head.width > 0 && head.height > 0) {
    return { x: head.x ?? 0, y: head.y ?? 0, width: head.width, height: head.height }
  }
  return { x: 0, y: 0, width: state.screen.width, height: state.screen.height }
}

const splash_damage = (state) => {
  const splash = state.splash
  if (splash === null || splash === undefined) return null
  splash.tick?.(Date.now())
  if (splash.version === state.splashDamageVersion) return null
  state.splashDamageVersion = splash.version
  const backend = state.backend
  if (backend === null || backend === undefined || backend.headless === true) return null
  if (Array.isArray(state.pendingDamage) === false) return null
  const box = screen_box(state)
  state.pendingDamage.push({ drawable: state.screen.root, ...box })
  state.flushRequested = true
  return null
}

const captures_keys = (state) => state.splash?.captures_keys?.() === true

const drain_phase = async (state, display) => {
  await tick_seat_discovery(state)
  if (!captures_keys(state)) return display.drain(state)
  const keyboard = state.input.keyboard
  const focus = keyboard.focus
  const seat = state.waylandSeat
  keyboard.focus = FOCUS.None
  state.waylandSeat = null
  try {
    return await display.drain(state)
  } finally {
    keyboard.focus = focus
    state.waylandSeat = seat
  }
}

// A present becomes damage when its deadline is pumped. Running that before the
// compositor turns it into a frame in the same tick, inside the half period
// `present_lead` reserves; after the composer it waited a whole tick and usually
// a whole vblank. Readbacks keep a late slot: they must read the frame the
// composer builds this tick, not the previous one.
export const build_phases = (state, display, wayland) => {
  const pump_phase = () => state.flushReadbacks?.(state)
  const early_pump = () => readback_pending(state) ? null : pump_phase()
  const late_readback = () => readback_pending(state) ? pump_phase() : null
  const phases = []
  if (wayland !== null) phases.push({ slot: PHASE.wayland_dispatch, run: () => wayland.dispatch(state) })
  phases.push(
    { slot: PHASE.drain, run: () => drain_phase(state, display) },
    { slot: PHASE.repeat, run: () => pump_repeat(state, Date.now()) },
    { slot: PHASE.scale, run: () => state.scaleTick?.(state) },
    { slot: PHASE.pump, run: early_pump },
    { slot: PHASE.present, run: () => { splash_damage(state); return display.present(state) } },
  )
  if (wayland !== null) phases.push({ slot: PHASE.wayland_present, run: () => wayland.present?.() })
  phases.push(
    { slot: PHASE.damage, run: () => state.damageFlush?.(state) },
    { slot: PHASE.readback, run: late_readback },
  )
  return phases
}

export const serve = async (state, display, config) => {
  const log = open_log(config.logLevel, config.logFile)
  const report_tick_error = tick_error_reporter(log)
  const shim = await load_shim()
  const wayland = await open_wayland(state, config).catch(no_wayland)
  const { listeners, lock, unixPath } = await prepare_listeners(config, log, shim)
  await start_seat_discovery(state, config, { log: (message) => log.debug('seat', message) }).catch(noop)
  const buffer = await shim.alloc(READ_CHUNK)
  const fd_block = await shim.alloc(MAX_FDS * 4)
  let poll_block = await shim.alloc(64 * 8)
  let poll_capacity = 64
  const stop = onSignal(SIG.SIGTERM)
  const interrupt = onSignal(SIG.SIGINT)
  state.running = true
  let interrupted = false

  const poll_entries = []
  const revents = []
  const ready = new Map()
  const phase_ms = new Float64Array(PHASE_NAMES.length)
  let poll_bytes = new Uint8Array(poll_capacity * 8)
  let poll_view = new DataView(poll_bytes.buffer)

  const poll_once = async (entries, count, timeout) => {
    if (count > poll_capacity) {
      await shim.free(poll_block)
      poll_capacity = Math.max(count * 2, 64)
      poll_block = await shim.alloc(poll_capacity * 8)
      poll_bytes = new Uint8Array(poll_capacity * 8)
      poll_view = new DataView(poll_bytes.buffer)
    }
    await write_pollfds(shim, poll_block, poll_bytes, poll_view, entries, count)
    expectBlock(timeout)
    const signalled = await shim.poll(poll_block, count, timeout)
    ready.clear()
    if (signalled === POLL_INTERRUPTED) interrupted = true
    if (signalled <= 0) return ready
    if (revents.length < count) revents.length = count
    await read_revents(shim, poll_block, count, revents)
    for (let index = 0; index < count; index++) {
      const entry = entries[index]
      ready.set(entry.key ?? entry.fd, revents[index])
    }
    return ready
  }

  // Phase closures and the timing array are built once: a tick then does no
  // bookkeeping allocation at all, and only a slow tick formats the breakdown.
  const phases = build_phases(state, display, wayland)

  try {
    let lastYield = Date.now()
    while (state.running && stop.value === 0 && interrupt.value === 0) {
      trace_refresh()
      const tickStart = Date.now()
      phase_ms.fill(0)
      const count = fill_entries(poll_entries, listeners, state, display, wayland)
      clear_entries(poll_entries, count)
      const scale_wait = state.scaleTick === undefined ? IDLE_WAIT_MS : SCALE_WAIT_MS
      const discovery_wait = seat_discovery_wait(state, tickStart)
      const watch_wait = discovery_wait === null ? IDLE_WAIT_MS : Math.max(0, discovery_wait)
      const timeout = Math.min(poll_timeout_of(display, state, tickStart), repeat_timeout(state, tickStart), scale_wait, watch_wait)
      const wait_started = Date.now()
      interrupted = false
      await poll_once(poll_entries, count, timeout)
      phase_ms[PHASE.poll] = Date.now() - wait_started
      const busy = ready.size > 0
      if (interrupted === true) {
        lastYield = Date.now()
        await yield_engine()
      }

      let started = Date.now()
      for (const listener of listeners) {
        if (((ready.get(listener) ?? 0) & POLLIN) !== 0) await accept_all(state, shim, listener, log)
      }
      phase_ms[PHASE.accept] = Date.now() - started

      started = Date.now()
      for (const client of state.clients) {
        const events = ready.get(client) ?? 0
        if (events === 0) continue
        if ((events & POLLIN) !== 0) {
          const drained = await maybe_read(state, shim, client, buffer, fd_block)
          if (drained === 0) client.closed = true
        }
        if ((events & (POLLERR | POLLHUP)) !== 0) client.closed = true
      }
      phase_ms[PHASE.read] = Date.now() - started

      for (const phase of phases) {
        started = Date.now()
        try {
          await phase.run()
        } catch (error) {
          report_tick_error(error)
        }
        phase_ms[phase.slot] = Date.now() - started
      }

      started = Date.now()
      const flush_until = started + TICK_FLUSH_MS
      for (const client of state.clients) {
        if (!client.closed) await flush_client(state, shim, client, buffer, log, flush_until)
      }
      phase_ms[PHASE.clients] = Date.now() - started

      started = Date.now()
      await reap(state, shim, log)
      phase_ms[PHASE.reap] = Date.now() - started

      const waited = phase_ms[PHASE.poll]
      const ms = Date.now() - tickStart
      const work = ms - waited
      // Time spent parked until a client sends something is the client's, not
      // the server's. A tick is slow when the work after the wake is, or when
      // the wake itself ran past the timeout it declared.
      if (work >= SLOW_TICK_MS || waited > timeout + SLOW_TICK_MS) {
        log.warn('loop', 'slow tick', {
          ms, wait: waited, work, timeout, clients: state.clients.length,
          presents: state.presents?.length ?? 0, busy,
          woken: woken_of(poll_entries, count, ready),
          timings: format_timings(phase_ms),
        })
      }

      if (Date.now() - lastYield >= YIELD_MS) {
        lastYield = Date.now()
        await yield_engine()
      }
    }
  } finally {
    stop.dispose?.()
    interrupt.dispose?.()
    for (const client of [...state.clients]) close_client(state, client, destroy_window)
    await reap(state, shim, log)
    for (const listener of listeners) await shim.close(listener.fd).catch(noop)
    await shim.free(buffer).catch(noop)
    await shim.free(fd_block).catch(noop)
    await shim.free(poll_block).catch(noop)
    if (fd_block_cache.block !== null) await shim.free(fd_block_cache.block).catch(noop)
    if (wayland !== null) await wayland.stop().catch(noop)
    if (unixPath !== null) await remove(unixPath).catch(noop)
    if (lock !== null) await remove(lock).catch(noop)
    await stop_seat_discovery(state).catch(noop)
    await display.close()
    state.splash?.dismiss?.('shutdown')
    state.bootfeed?.stop?.()
    log.info('server', 'stopped')
  }
}
