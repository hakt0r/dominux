export const hook_poll_timeout = (state, due_of) => {
  const display = state?.backend?.display
  if (display === null || display === undefined || typeof display.poll_timeout !== 'function') return
  const previous = display.poll_timeout
  display.poll_timeout = (target, now_ms) => {
    const requested = previous(target, now_ms)
    const due = due_of(now_ms)
    return Number.isFinite(requested) ? Math.min(requested, due) : due
  }
}
export const hook_flush_readbacks = (state, flush) => {
  const previous = state?.flushReadbacks
  state.flushReadbacks = async (target) => {
    await flush(target)
    return typeof previous === 'function' ? previous(target) : null
  }
}
