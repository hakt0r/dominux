import { env as runtime_env } from 'rt:io'
import { noop } from '../async.js'
export const text_of = (value) => String(value ?? '').trim()
export const RETRY_MS = 500
export const MAX_RETRY_MS = 30_000
export const wait_signal = (
  signal,
) => (signal?.aborted === true
  ? Promise.resolve()
  : new Promise((resolve) => signal?.addEventListener?.('abort', resolve, { once: true })))
export const wait_tick = (signal, ms) =>
  new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve()
      return
    }
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal?.addEventListener?.('abort', finish, { once: true })
  })
export const wait_event = (signal, bus, timeout = null) => {
  if (signal?.aborted === true) return Promise.resolve('aborted')
  if (bus !== null && bus !== undefined && typeof bus.wait_event === 'function') {
    return Promise.resolve().then(() => bus.wait_event({ timeout, signal })).catch(() => 'event')
  }
  if (timeout === null || timeout === undefined) return wait_signal(signal)
  return wait_tick(signal, timeout)
}
export const run_ticks = async ({ signal = null, bus = null, tick, next_wait = null, closed = null }) => {
  const is_closed = () => (typeof closed === 'function' ? closed() === true : false)
  const bus_now = () => (typeof bus === 'function' ? bus() : bus)
  let reason = null
  while (signal?.aborted !== true && !is_closed()) {
    await Promise.resolve().then(tick).catch(noop)
    if (signal?.aborted === true || is_closed()) break
    const timeout = typeof next_wait === 'function' ? next_wait(reason) : null
    reason = await wait_event(signal, bus_now(), timeout)
  }
}
export const read_var = (ctx, options, key) => {
  const from_options = options.env?.[key]
  if (from_options !== undefined && from_options !== null) return from_options
  const from_ctx = ctx.env?.[key]
  if (from_ctx !== undefined && from_ctx !== null) return from_ctx
  return runtime_env(key)
}
export const retry_delay = (failures) => Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** Math.min(failures, 8))
