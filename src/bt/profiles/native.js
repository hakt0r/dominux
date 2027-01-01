import { DXBT } from '../../backend/bt.js'
import { FD, waitAny, waitFd } from 'rt:os'
import { attempt } from '../../async.js'
export const is_again = (error) => error?.code === DXBT.AGAIN
export const ok_or_error = (result, what, prefix = 'bt') => {
  if (result instanceof Error) return result
  const value = typeof result === 'bigint' ? Number(result) : result
  if (typeof value === 'number' && value < 0) {
    const error = new Error(`${prefix}: ${what} failed (${value})`)
    error.code = value
    return error
  }
  return null
}
export const native_invoke = (native, prefix = 'bt') => async (name, ...args) => {
  if (native === null || native === undefined || typeof native[name] !== 'function') {
    return new Error(`${prefix}: native ${name} is unavailable`)
  }
  return attempt(() => native[name](...args))
}
export const wait_ready = (fd, events = FD.READABLE, timeout_ms = null) => {
  const settings = {}
  if (Number.isFinite(timeout_ms) && timeout_ms > 0) settings.timeout = Math.max(1, Math.ceil(timeout_ms))
  return waitFd(fd, events, settings).then(
    () => true,
    () => false,
  )
}
export const wait_fd = (fd, timeout_ms = null) => (events = FD.READABLE, ms = timeout_ms) =>
  wait_ready(fd, events, ms)
export const channel_wait = (channel, timeout_ms = null) => {
  const fd = Number(channel?.fd ?? channel?.channel?.fd)
  if (!Number.isInteger(fd) || fd < 0) {
    return async (events, ms = timeout_ms) => {
      if (!Number.isFinite(ms) || ms <= 0) return false
      const ready = await attempt(() => waitAny([], { timeout: Math.max(1, Math.ceil(ms)) }))
      return Array.isArray(ready) && ready.length > 0
    }
  }
  const wait = wait_fd(fd, timeout_ms)
  return (events = FD.READABLE, ms = timeout_ms) => wait(events, ms)
}
export const native_wait = async (native, timeout_ms = null) => {
  if (native !== null && typeof native.dispatch === 'function') {
    if (typeof native.fd === 'function') {
      const fd = await attempt(() => native.fd())
      if (Number.isInteger(fd) && fd >= 0) {
        await wait_ready(fd, FD.READABLE, timeout_ms)
        await attempt(() => native.dispatch(0))
        return
      }
    }
    if (Number.isFinite(timeout_ms) && timeout_ms > 0) {
      await attempt(() => waitAny([], { timeout: Math.max(1, Math.ceil(timeout_ms)) }))
    } else await Promise.resolve()
    await attempt(() => native.dispatch(0))
    return
  }
  await Promise.resolve()
}
