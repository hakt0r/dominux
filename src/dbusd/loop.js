const sleep_ms = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export const tick = async (server) => {
  if (server.closed) return { accepted: 0, chunks: 0 }
  const accepted = await server.accept_connections()
  const chunks = await server.drain_connections()
  await server.flush_connections()
  return { accepted, chunks }
}

export const run_loop = async (server, options = {}) => {
  const signal = options.signal
  const interval = Number.isFinite(options.interval_ms) && options.interval_ms >= 0 ? options.interval_ms : 5
  const sleep = typeof options.sleep === 'function' ? options.sleep : sleep_ms
  while (!server.closed && signal?.aborted !== true) {
    await tick(server)
    if (server.closed || signal?.aborted === true) break
    await sleep(interval)
  }
  await server.close()
}
