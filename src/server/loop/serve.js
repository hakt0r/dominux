import { closeFd, remove } from 'rt:io'
import { onSignal, SIG, waitAny } from 'rt:os'
import { effect } from 'rt:signals'
import { noop, the_null } from '../../async.js'
import { open_log } from '../../log.js'
import { open_wayland } from '../../wayland/index.js'
import { close_client } from '../connection.js'
import { seat_discovery_wait, start_seat_discovery, stop_seat_discovery } from '../discovery.js'
import { trace, trace_refresh } from '../trace.js'
import { tick_error_reporter } from './errors.js'
import { accept_all, check_stalled, flush_client, flush_due, has_output, maybe_read } from './io.js'
import { prepare_listeners } from './listeners.js'
import { build_phases, PHASE, PHASE_NAMES } from './phases.js'
import {
  clear_entries,
  fill_entries,
  POLLERR,
  POLLHUP,
  POLLIN,
  wait_entries,
  woken_of,
} from './poll.js'
import { close_transport, destroy_window, reap } from './reap.js'
import { repeat_timeout } from './repeat.js'
import { IDLE_WAIT_MS, SLOW_TICK_MS, TICK_FLUSH_MS } from './constants.js'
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
const close_listener = async (listener) => {
  if (listener.listener && typeof listener.listener.close === 'function') {
    await Promise.resolve().then(() => listener.listener.close()).catch(noop)
    return
  }
  if (listener.fd >= 0) await Promise.resolve().then(() => closeFd(listener.fd)).catch(noop)
}
const wake_watcher = (source, wake) => {
  if (source === null || source === undefined || typeof source !== 'object') return noop
  let first = true
  return effect(() => {
    source.value
    if (first) {
      first = false
      return
    }
    wake()
  })
}
const SPLASH_WAIT_MS = 250
export const serve = async (state, display, config) => {
  const log = open_log(config.logLevel, config.logFile)
  const report_tick_error = tick_error_reporter(log)
  const wayland = await open_wayland(state, config).catch(the_null)
  const { listeners, lock, unixPath } = await prepare_listeners(config, log)
  await start_seat_discovery(state, config, { log: (message) => log.debug('seat', message) }).catch(noop)
  const stop = onSignal(SIG.SIGTERM), interrupt = onSignal(SIG.SIGINT)
  let wake_current = noop, pending_wake = false
  const wake = () => {
    pending_wake = true
    wake_current()
  }
  const stop_watch = effect(() => {
    if (Number(stop.value ?? 0) + Number(interrupt.value ?? 0) > 0) wake()
  })
  const wake_watches = [
    wake_watcher(state.scaleWake, wake),
    wake_watcher(display?.vt?.wake_signal, wake),
  ]
  state.running = true
  const poll_entries = [], ready = new Map(), phase_ms = new Float64Array(PHASE_NAMES.length)
  const phases = build_phases(state, display, wayland)
  try {
    while (state.running && stop.value === 0 && interrupt.value === 0) {
      trace_refresh()
      const tickStart = Date.now()
      phase_ms.fill(0)
      const count = fill_entries(poll_entries, listeners, state, display, wayland)
      clear_entries(poll_entries, count)
      const splash_wait = state.splash?.active === true ? SPLASH_WAIT_MS : IDLE_WAIT_MS
      const discovery_wait = seat_discovery_wait(state, tickStart)
      const watch_wait = discovery_wait === null ? IDLE_WAIT_MS : Math.max(0, discovery_wait)
      const timeout = pending_wake ? 0 : Math.min(
        poll_timeout_of(display, state, tickStart),
        repeat_timeout(state, tickStart),
        splash_wait,
        watch_wait,
      )
      pending_wake = false
      const pending_before = new Set(state.clients.filter((client) => client.pending.length > 0))
      const controller = new AbortController()
      wake_current = () => controller.abort()
      const wait_started = Date.now()
      await wait_entries(waitAny, poll_entries, count, timeout, controller.signal, ready)
      wake_current = noop
      pending_wake = false
      phase_ms[PHASE.poll] = Date.now() - wait_started
      const busy = ready.size > 0
      let started = Date.now()
      for (const listener of listeners) {
        if (((ready.get(listener) ?? 0) & POLLIN) !== 0) await accept_all(state, listener, log)
      }
      phase_ms[PHASE.accept] = Date.now() - started
      started = Date.now()
      for (const client of state.clients) {
        const events = ready.get(client) ?? 0
        if (events === 0) continue
        if ((events & POLLIN) !== 0) {
          const drained = await maybe_read(state, client, events)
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
        const events = ready.get(client) ?? 0
        if (flush_due(client, pending_before.has(client), events)) {
          await flush_client(state, client, log, flush_until)
        } else if (!client.closed && has_output(client)) {
          await check_stalled(client, log)
        }
      }
      phase_ms[PHASE.clients] = Date.now() - started
      started = Date.now()
      await reap(state, log)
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
    }
  } finally {
    stop_watch()
    for (const stop_extra of wake_watches) stop_extra()
    stop.dispose?.()
    interrupt.dispose?.()
    for (const client of [...state.clients]) {
      close_client(state, client, destroy_window)
      await close_transport(client)
    }
    await reap(state, log)
    for (const listener of listeners) await close_listener(listener)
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
