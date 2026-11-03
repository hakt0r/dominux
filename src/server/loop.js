// loop — one poll, one drain, one flush per tick. No per-event JS wakeups.

import { mkdir, chmod, readFile, writeFile, remove } from 'rt:io'
import { onSignal, SIG, expectBlock } from 'rt:os'
import { create_log } from '../log.js'
import { create_client, receive, take_output, keep_remainder, close_client, release_client_id } from './connection.js'
import { free_resource } from 'rt:x11/server/resources.js'
import { absolute_position, destroy_subtree } from 'rt:x11/server/windows.js'
import { drawable_destroy } from './drawables.js'
import { mark_damage } from 'rt:x11/server/damage.js'
import { notify_destroy } from 'rt:x11/server/events.js'
import { load_shim } from '../backend/shim.js'
import { open_wayland } from '../wayland/index.js'
import { repeat_key, sync_pointer_cursor } from './input.js'
import { release_client_grabs } from 'rt:x11/server/grabs.js'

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

export const guard_tick = (report, work) => Promise.resolve().then(work).catch(report)

// A tick that takes longer than a handful of frames starves input and the
// pointer, so it is worth a log line naming the phase that ate the time.
const SLOW_TICK_MS = 120

const timed_phase = async (timings, name, work) => {
  const started = Date.now()
  const result = await work()
  timings.push([name, Date.now() - started])
  return result
}

const woken_of = (entries, ready) =>
  entries
    .map((entry) => [entry.label, ready.get(entry.key ?? entry.fd) ?? 0])
    .filter(([, revents]) => revents !== 0)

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
}

const socket_path = (display) => `/tmp/.X11-unix/X${display}`
const TCP_PORT_BASE = 6000
const PEER_BYTES = 4096

const tcp_port = (config) => {
  const port = config.tcpPort ?? TCP_PORT_BASE + config.display
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`dominux: invalid TCP port: ${port}`)
  return port
}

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

const bind_tcp = async (shim, port, log) => {
  const fd = await shim.socket_tcp()
  if (fd < 0) throw new Error(`dominux: socket(AF_INET) failed: ${await shim.strerror(await shim.errno())}`)
  if ((await shim.bind_tcp(fd, port)) < 0) {
    throw new Error(`dominux: bind tcp :${port} failed: ${await shim.strerror(await shim.errno())}`)
  }
  if ((await shim.listen(fd, 128)) < 0) throw new Error('dominux: listen(2) failed on tcp')
  log.info('server', 'listening', { transport: 'tcp', port })
  return fd
}

const prepare_listeners = async (config, log, shim) => {
  const transports = Array.isArray(config.listen) ? config.listen : ['unix']
  if (transports.length === 0) throw new Error('dominux: no listen transport selected')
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
    const port = tcp_port(config)
    listeners.push({ fd: await bind_tcp(shim, port, log), transport: 'tcp', name: `:${port}` })
  }
  return { listeners, lock, unixPath }
}

const write_pollfds = async (shim, block, entries) => {
  const bytes = new Uint8Array(entries.length * 8)
  const view = new DataView(bytes.buffer)
  entries.forEach((entry, index) => {
    view.setInt32(index * 8, entry.fd, true)
    view.setInt16(index * 8 + 4, entry.events, true)
    view.setInt16(index * 8 + 6, 0, true)
  })
  await shim.write_bytes(block, bytes)
  return bytes.length
}

const read_revents = async (shim, block, count) => {
  const bytes = await shim.read_bytes(block, count * 8)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return Array.from({ length: count }, (_, index) => view.getInt16(index * 8 + 6, true))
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
  for (const fd of fds) await shim.close(fd).catch(noop)
}

const pump_repeat = (state, now) => {
  const keyboard = state.input.keyboard
  if (!keyboard.repeatEnabled) {
    state.input.repeatTimers.clear()
    return
  }
  const interval = 1000 / keyboard.repeatRate
  for (const [keycode, due] of state.input.repeatTimers) {
    if (!state.input.keysDown.has(keycode)) {
      state.input.repeatTimers.delete(keycode)
      continue
    }
    if (now < due) continue
    repeat_key(state, keycode)
    state.input.repeatTimers.set(keycode, now + interval)
  }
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
  client.outFds = []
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
// and time and the remainder waits for the next POLLOUT.
const write_output = async (shim, client, buffer, output) => {
  const deadline = Date.now() + FLUSH_BUDGET_MS
  let sent = 0
  while (sent < output.bytes.length && !over_budget(deadline, sent)) {
    const written = await send_output(shim, client, buffer, output, sent)
    if (written <= 0) break
    sent += written
  }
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

export const flush_client = async (state, shim, client, buffer, log) => {
  const output = take_ready(client)
  if (output === null) {
    client.stalledSince = 0
    return
  }
  const sent = await write_output(shim, client, buffer, output)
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
  for (const record of owned) {
    if (record.id === state.screen.root) continue
    if (record.type === 'window') destroy_window(state, record)
    else free_resource(state, record.id)
  }
}

const reap = async (state, shim, log) => {
  const closed = state.clients.filter((client) => client.closed)
  for (const client of closed) {
    release_client_id(state, client.id)
    release_client_grabs(state, client)
    free_client(state, client)
    await shim.close(client.fd).catch(noop)
    state.clients = state.clients.filter((other) => other !== client)
    log.debug('client', 'closed', { id: client.id })
  }
  if (closed.length > 0) sync_pointer_cursor(state)
}

const poll_timeout_of = (display, state, now) => {
  const requested = display.poll_timeout?.(state, now)
  if (!Number.isFinite(requested)) return IDLE_WAIT_MS
  return Math.max(0, Math.min(IDLE_WAIT_MS, Math.floor(requested)))
}

const repeat_timeout = (state, now) => {
  let next = IDLE_WAIT_MS
  for (const due of state.input.repeatTimers.values()) next = Math.min(next, due - now)
  return Math.max(0, Math.floor(next))
}

const yield_engine = () => new Promise((resolve) => setTimeout(resolve, 0))

export const serve = async (state, display, config) => {
  const log = create_log(config.logLevel)
  const report_tick_error = tick_error_reporter(log)
  const shim = await load_shim()
  const wayland = await open_wayland(state, config).catch(no_wayland)
  const { listeners, lock, unixPath } = await prepare_listeners(config, log, shim)
  const buffer = await shim.alloc(READ_CHUNK)
  const fd_block = await shim.alloc(MAX_FDS * 4)
  let poll_block = await shim.alloc(64 * 8)
  let poll_capacity = 64
  const stop = onSignal(SIG.SIGTERM)
  const interrupt = onSignal(SIG.SIGINT)
  state.running = true

  const poll_once = async (entries, timeout) => {
    if (entries.length > poll_capacity) {
      await shim.free(poll_block)
      poll_capacity = Math.max(entries.length * 2, 64)
      poll_block = await shim.alloc(poll_capacity * 8)
    }
    const count = await write_pollfds(shim, poll_block, entries)
    expectBlock(timeout)
    const ready = await shim.poll(poll_block, entries.length, timeout)
    if (ready <= 0) return new Map()
    const revents = await read_revents(shim, poll_block, entries.length)
    const by_fd = new Map()
    entries.forEach((entry, index) => by_fd.set(entry.key ?? entry.fd, revents[index]))
    return by_fd
  }

  try {
    let lastYield = Date.now()
    while (state.running && stop.value === 0 && interrupt.value === 0) {
      const tickStart = Date.now()
      const timings = []
      const entries = listeners.map((listener) => ({ fd: listener.fd, events: POLLIN, key: listener, label: 'listen' }))
      for (const client of state.clients) {
        entries.push({ fd: client.fd, events: POLLIN | (client.pending.length > 0 ? POLLOUT : 0), key: client, label: 'client' })
      }
      for (const entry of display.poll_fds ?? []) entries.push({ fd: entry.fd, events: POLLIN, key: entry, label: entry.kind ?? 'display' })
      if (wayland !== null) entries.push({ fd: wayland.fd, events: POLLIN, key: 'wayland', label: 'wayland' })
      const now = Date.now()
      const scale_wait = state.scaleTick === undefined ? IDLE_WAIT_MS : SCALE_WAIT_MS
      const timeout = Math.min(poll_timeout_of(display, state, now), repeat_timeout(state, now), scale_wait)
      const ready = await timed_phase(timings, 'poll.wait', () => poll_once(entries, timeout))
      const busy = ready.size > 0
      const woken = woken_of(entries, ready)

      await timed_phase(timings, 'clients.accept', async () => {
        for (const listener of listeners) {
          if (((ready.get(listener) ?? 0) & POLLIN) !== 0) await accept_all(state, shim, listener, log)
        }
      })

      await timed_phase(timings, 'clients.read', async () => {
        for (const client of [...state.clients]) {
          const revents = ready.get(client) ?? 0
          if (revents === 0) continue
          if ((revents & POLLIN) !== 0) {
            const drained = await maybe_read(state, shim, client, buffer, fd_block)
            if (drained === 0) client.closed = true
          }
          if ((revents & (POLLERR | POLLHUP)) !== 0) client.closed = true
        }
      })

      if (wayland !== null) await guard_tick(report_tick_error, () => timed_phase(timings, 'wayland.dispatch', () => wayland.dispatch(state)))
      await guard_tick(report_tick_error, () => timed_phase(timings, 'display.drain', () => display.drain(state)))
      await guard_tick(report_tick_error, () => pump_repeat(state, Date.now()))
      await guard_tick(report_tick_error, () => timed_phase(timings, 'scale.check', () => state.scaleTick?.()))
      await guard_tick(report_tick_error, () => timed_phase(timings, 'display.present', () => display.present(state)))
      if (wayland !== null) await guard_tick(report_tick_error, () => timed_phase(timings, 'wayland.present', () => wayland.present?.()))
      await guard_tick(report_tick_error, () => timed_phase(timings, 'damage.flush', () => state.damageFlush?.(state)))
      await guard_tick(report_tick_error, () => timed_phase(timings, 'flush.pump', () => state.flushReadbacks?.(state)))

      for (const client of state.clients) {
        if (!client.closed) await timed_phase(timings, 'flush.client', () => flush_client(state, shim, client, buffer, log))
      }
      await timed_phase(timings, 'reap', () => reap(state, shim, log))

      const waited = timings.find(([name]) => name === 'poll.wait')?.[1] ?? 0
      const ms = Date.now() - tickStart
      const work = ms - waited
      // Time spent parked until a client sends something is the client's, not
      // the server's. A tick is slow when the work after the wake is, or when
      // the wake itself ran past the timeout it declared.
      if (work >= SLOW_TICK_MS || waited > timeout + SLOW_TICK_MS) {
        log.warn('loop', 'slow tick', { ms, wait: waited, work, timeout, clients: state.clients.length, presents: state.presents?.length ?? 0, busy, woken, timings })
      }

      if (busy && Date.now() - lastYield >= YIELD_MS) {
        lastYield = Date.now()
        await yield_engine()
      }
    }
  } finally {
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
    await display.close()
    log.info('server', 'stopped')
  }
}
