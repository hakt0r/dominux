// loop — the service pump: one ticking task drains X events, damage captures,
// proxy input, clipboard selections and injection connections without
// overlapping ticks.

const the_error = (error) => error
const DEFAULT_INTERVAL_MS = 50

export const create_loop = (options = {}) => {
  const interval_ms = Number.isInteger(options.interval_ms) && options.interval_ms > 0
    ? options.interval_ms
    : DEFAULT_INTERVAL_MS
  const task = typeof options.task === 'function' ? options.task : () => ({ ok: true })
  const on_error = typeof options.on_error === 'function' ? options.on_error : null
  const state = {
    running: false,
    closed: false,
    ticking: false,
    timer: null,
    ticks: 0,
    errors: 0,
    last_error: null,
    current: Promise.resolve(),
  }

  const tick = async () => {
    if (!state.running || state.ticking) return { ok: true, skipped: true }
    state.ticking = true
    let result = null
    try {
      result = await Promise.resolve().then(task)
      if (result instanceof Error) {
        state.errors += 1
        state.last_error = result.message
        if (on_error !== null) on_error(result)
        return { ok: false, errors: [result.message] }
      }
      if (result?.ok === false) {
        state.errors += 1
        state.last_error = result.errors?.[0] ?? 'mesh loop task failed'
        if (on_error !== null) on_error(new Error(state.last_error))
      } else {
        state.last_error = null
      }
      state.ticks += 1
      return result ?? { ok: true }
    } catch (error) {
      const wrapped = error instanceof Error ? error : new Error(String(error))
      state.errors += 1
      state.last_error = wrapped.message
      if (on_error !== null) on_error(wrapped)
      return { ok: false, errors: [wrapped.message] }
    } finally {
      state.ticking = false
    }
  }

  const start = () => {
    if (state.running) return { ok: true, interval_ms }
    state.running = true
    state.closed = false
    state.timer = setInterval(() => {
      if (state.ticking) return
      state.current = tick().catch(the_error)
    }, interval_ms)
    return { ok: true, interval_ms }
  }

  const stop = async () => {
    if (!state.running && state.timer === null) {
      state.closed = true
      return { ok: true }
    }
    state.running = false
    state.closed = true
    if (state.timer !== null) clearInterval(state.timer)
    state.timer = null
    await Promise.race([
      state.current,
      new Promise((resolve) => setTimeout(resolve, Math.max(interval_ms * 2, 50))),
    ]).catch(the_error)
    return { ok: true }
  }

  return {
    interval_ms,
    start,
    stop,
    tick,
    status: () => ({
      running: state.running,
      closed: state.closed,
      interval_ms,
      ticks: state.ticks,
      errors: state.errors,
      last_error: state.last_error,
    }),
  }
}
