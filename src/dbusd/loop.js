import { create_fd_wait } from './wait.js'
const sleep_ms = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export const tick = async (server, ready = null) => {
  if (server.closed) return { accepted: 0, chunks: 0 }
  const accepted = await server.accept_connections(ready)
  const chunks = await server.drain_connections(ready)
  await server.flush_connections()
  return { accepted, chunks }
}
const fds_of = (server) => (typeof server.poll_fds === 'function' ? server.poll_fds() : [])
const YIELD_EVERY = 4
export const run_loop = async (server, options = {}) => {
  const interval = Number.isFinite(options.interval_ms) && options.interval_ms >= 0 ? options.interval_ms : 25
  const injected = typeof options.sleep === 'function' ? options.sleep : null
  const wait = injected === null && typeof server.poll_fds === 'function' ? create_fd_wait() : null
  let ready = null, passes = 0
  while (!server.closed && options.signal?.aborted !== true) {
    await tick(server, ready)
    if (server.closed || options.signal?.aborted === true) break
    ready = null
    if (wait !== null) {
      const next = await wait(fds_of(server), interval)
      if (next !== null) {
        ready = next
        passes += 1
        if (passes >= YIELD_EVERY) {
          passes = 0
          await sleep_ms(0)
        }
        continue
      }
    }
    await (injected ?? sleep_ms)(interval)
  }
  await server.close()
}
