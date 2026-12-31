import { remove } from 'rt:io'
import { expectBlock, onSignal, SIG } from 'rt:os'
import { noop, the_null } from '../../async.js'
import { open_log } from '../../log.js'
import { load_shim } from '../../backend/shim.js'
import { open_wayland } from '../../wayland/index.js'
import { close_client } from '../connection.js'
import { seat_discovery_wait, start_seat_discovery, stop_seat_discovery } from '../discovery.js'
import { trace, trace_refresh } from '../trace.js'
import { tick_error_reporter } from './errors.js'
import { accept_all, flush_client, maybe_read } from './io.js'
import { prepare_listeners } from './listeners.js'
import { build_phases, PHASE, PHASE_NAMES } from './phases.js'
import {
  clear_entries,
  fill_entries,
  POLL_INTERRUPTED,
  POLLERR,
  POLLHUP,
  POLLIN,
  read_revents,
  woken_of,
  write_pollfds,
} from './poll.js'
import { destroy_window, reap } from './reap.js'
import { repeat_timeout } from './repeat.js'
import { IDLE_WAIT_MS, MAX_FDS, READ_CHUNK, SCALE_WAIT_MS, SLOW_TICK_MS, TICK_FLUSH_MS, YIELD_MS } from './constants.js'
const format_timings = (times) => {
  const timings = []
  for (let slot = 0; slot < times.length; slot++) {
    if (times[slot] > 0) timings.push([PHASE_NAMES[slot], Math.round(times[slot] * 10) / 10])
  }
  return timings
}
const poll_timeout_of = (display, state, now) => {
  const requested = display.poll_timeout?.(state, now)
  return Number.isFinite(requested) ? Math.max(0, Math.min(IDLE_WAIT_MS, Math.floor(requested))) : IDLE_WAIT_MS
}
const yield_engine = () => new Promise((resolve) => setTimeout(resolve, 0))
export const serve = async (state, display, config) => {
  const log = open_log(config.logLevel, config.logFile)
  const report_tick_error = tick_error_reporter(log), shim = await load_shim()
  const wayland = await open_wayland(state, config).catch(the_null)
  const { listeners, lock, unixPath } = await prepare_listeners(config, log, shim)
  await start_seat_discovery(state, config, { log: (message) => log.debug('seat', message) }).catch(noop)
  const buffer = await shim.alloc(READ_CHUNK), fd_block = await shim.alloc(MAX_FDS * 4)
  let poll_block = await shim.alloc(64 * 8), poll_capacity = 64
  const stop = onSignal(SIG.SIGTERM), interrupt = onSignal(SIG.SIGINT)
  state.running = true
  let interrupted = false
  const poll_entries = [], revents = [], ready = new Map(), phase_ms = new Float64Array(PHASE_NAMES.length)
  let poll_bytes = new Uint8Array(poll_capacity * 8), poll_view = new DataView(poll_bytes.buffer)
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
      const timeout = Math.min(
        poll_timeout_of(display, state, tickStart),
        repeat_timeout(state, tickStart),
        scale_wait,
        watch_wait,
      )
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
      const now_tick = Date.now(), waited = phase_ms[PHASE.poll], ms = now_tick - tickStart
      const work = ms - waited, slow_tick = work >= SLOW_TICK_MS || waited > timeout + SLOW_TICK_MS
      state.metrics?.tick?.({
        at: now_tick,
        work,
        waited,
        phases: phase_ms,
        clients: state.clients.length,
        presents: state.presents?.length ?? 0,
        busy,
        slow: slow_tick,
      })
      if (slow_tick) {
        trace('slow-tick', { ms, wait: waited, work, timeout, clients: state.clients.length, presents: state.presents?.length ?? 0 })
        log.warn('loop', 'slow tick', {
          ms,
          wait: waited,
          work,
          timeout,
          clients: state.clients.length,
          presents: state.presents?.length ?? 0,
          busy,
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
    if (state.fdBlockCache?.block != null) await shim.free(state.fdBlockCache.block).catch(noop)
    if (wayland !== null) await wayland.stop().catch(noop)
    if (unixPath !== null) await remove(unixPath).catch(noop)
    if (lock !== null) await remove(lock).catch(noop)
    await stop_seat_discovery(state).catch(noop)
    await display.close()
    state.splash?.dismiss?.('shutdown')
    state.bootfeed?.stop?.()
    await state.metrics?.close?.().catch(noop)
    log.info('server', 'stopped')
  }
}
