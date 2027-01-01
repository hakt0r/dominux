import { attempt } from '../async.js'
const is_abort = (error) => error?.name === 'AbortError' || error?.code === 'ABORT_ERR'
export const create_loop = (options = {}) => {
  const task = typeof options.task === 'function' ? options.task : () => ({ ok: true })
  const wait = typeof options.wait === 'function' ? options.wait : null
  const on_error = typeof options.on_error === 'function' ? options.on_error : null
  const state = {
    running: false,
    closed: false,
    ticking: false,
    controller: null,
    ticks: 0,
    errors: 0,
    last_error: null,
    current: Promise.resolve(),
  }
  const report = (error) => {
    const wrapped = error instanceof Error ? error : new Error(String(error))
    state.errors += 1
    state.last_error = wrapped.message
    if (on_error !== null) on_error(wrapped)
    return wrapped
  }
  const tick = async () => {
    if (!state.running || state.ticking) return { ok: true, skipped: true }
    state.ticking = true
    try {
      const result = await attempt(task)
      if (result instanceof Error) return { ok: false, errors: [report(result).message] }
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
      return { ok: false, errors: [report(error).message] }
    } finally {
      state.ticking = false
    }
  }
  const run = async (signal) => {
    await tick()
    while (state.running && !state.closed && signal.aborted !== true) {
      if (wait === null) break
      const outcome = await attempt(() => wait(signal))
      if (!state.running || state.closed || signal.aborted === true) break
      if (outcome instanceof Error) {
        if (is_abort(outcome)) break
        report(outcome)
        continue
      }
      await tick()
    }
  }
  const start = () => {
    if (state.running) return { ok: true }
    state.running = true
    state.closed = false
    const controller = new AbortController()
    state.controller = controller
    const current = run(controller.signal).catch((error) => {
      if (is_abort(error)) return null
      report(error)
      return null
    }).finally(() => {
      if (state.controller === controller) state.controller = null
    })
    state.current = current
    return { ok: true }
  }
  const stop = async () => {
    if (!state.running && state.controller === null) {
      state.closed = true
      return { ok: true }
    }
    state.running = false
    state.closed = true
    const controller = state.controller
    state.controller = null
    if (controller !== null) controller.abort()
    await attempt(() => state.current).catch(() => null)
    return { ok: true }
  }
  return {
    start,
    stop,
    tick,
    status: () => ({
      running: state.running,
      closed: state.closed,
      ticks: state.ticks,
      errors: state.errors,
      last_error: state.last_error,
    }),
  }
}
