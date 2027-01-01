import { waitAny } from 'rt:os'
import { attempt } from '../async.js'
import { create_fd_wait } from './wait.js'
const is_abort = (error) => error?.name === 'AbortError' || error?.code === 'ABORT_ERR'
const linked_abort = (signal) => {
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (signal?.aborted === true) controller.abort()
  else signal?.addEventListener?.('abort', abort, { once: true })
  return { controller, release: () => signal?.removeEventListener?.('abort', abort) }
}
export const tick = async (server, ready = null) => {
  if (server.closed) return { accepted: 0, chunks: 0 }
  const accepted = await server.accept_connections(ready)
  const chunks = await server.drain_connections(ready)
  await server.flush_connections(ready)
  return { accepted, chunks }
}
const fds_of = (server) =>
  typeof server.poll_wait_entries === 'function'
    ? server.poll_wait_entries()
    : (typeof server.poll_fds === 'function' ? server.poll_fds() : [])
const wait_timeout = (server) => {
  if (typeof server.next_deadline !== 'function') return undefined
  const deadline = server.next_deadline()
  if (!Number.isFinite(deadline)) return undefined
  return Math.max(0, Math.ceil(deadline - server.now()))
}
const wait_abort = (signal) =>
  new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve('aborted')
      return
    }
    signal?.addEventListener?.('abort', () => resolve('aborted'), { once: true })
  })
const idle_wait = async (timeout, signal) => {
  if (timeout === undefined) return wait_abort(signal)
  const ready = await attempt(() =>
    waitAny([], { timeout, ...(signal ? { signal } : {}) })
  )
  return ready instanceof Error ? ready : null
}
export const run_loop = async (server, options = {}) => {
  const signal = options.signal ?? null
  const presents = typeof server.poll_wait_entries === 'function' || typeof server.poll_fds === 'function'
  const wait = presents ? create_fd_wait() : null
  let ready = null, wake_current = () => {}
  const wake = () => wake_current()
  if (typeof server.set_wake === 'function') server.set_wake(wake)
  const interruptible = async (run) => {
    const { controller, release } = linked_abort(signal)
    wake_current = () => controller.abort()
    const outcome = await run(controller.signal)
    wake_current = () => {}
    release()
    return outcome
  }
  while (!server.closed && signal?.aborted !== true) {
    await tick(server, ready)
    if (server.closed || signal?.aborted === true) break
    ready = null
    const timeout = wait_timeout(server)
    const fds = wait !== null ? fds_of(server) : []
    if (wait !== null && fds.length > 0) {
      const waited = await interruptible((wait_signal) => wait(fds, timeout, wait_signal))
      if (waited instanceof Map) {
        ready = waited
        continue
      }
      if (signal?.aborted === true || server.closed) break
      continue
    }
    if (typeof server.wait_activity === 'function') {
      const outcome = await interruptible((wait_signal) =>
        attempt(() => server.wait_activity(timeout, wait_signal))
      )
      if (signal?.aborted === true || server.closed) break
      if (outcome instanceof Error && is_abort(outcome)) continue
      if (outcome !== null && outcome !== undefined && !(outcome instanceof Error)) continue
    }
    await interruptible((wait_signal) => idle_wait(timeout, wait_signal))
    if (signal?.aborted === true || server.closed) break
  }
  if (typeof server.set_wake === 'function') server.set_wake(null)
  await server.close()
}
