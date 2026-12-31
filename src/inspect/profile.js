const DEFAULT_MS = 3000
const DEFAULT_PORT = 9229
const DEFAULT_LIMIT = 20
const noop = () => {}
const the_error = (error) => error
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const round = (value, digits = 1) => {
  if (!Number.isFinite(value)) return 0
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}

export const parse_endpoint = (text = '') => {
  const value = String(text ?? '').trim()
  const match = /^(?:([^:]+):)?(\d+)$/.exec(value)
  if (match === null && value !== '') return new Error(`dominux: invalid inspector endpoint '${value}' (use HOST:PORT)`)
  return { host: match?.[1] ?? '127.0.0.1', port: Number(match?.[2] ?? DEFAULT_PORT) }
}

export const summarize_profile = (profile, { limit = DEFAULT_LIMIT } = {}) => {
  const nodes = new Map((profile?.nodes ?? []).map((node) => [node.id, node]))
  const self = new Map()
  const samples = Array.isArray(profile?.samples) ? profile.samples : []
  const deltas = Array.isArray(profile?.timeDeltas) ? profile.timeDeltas : []
  let total = 0
  for (let index = 0; index < samples.length; index++) {
    const node = nodes.get(samples[index])
    const delta = Number(deltas[index]) || 0
    total += delta
    if (node === undefined) continue
    const frame = node.callFrame ?? {}
    const url = String(frame.url ?? ''), line = Number(frame.lineNumber) + 1
    const name = String(frame.functionName ?? '') || (url === '' ? '(native)' : '(anonymous)')
    const key = `${name} ${url}:${line}`
    const entry = self.get(key) ?? { name, url, line, selfUs: 0 }
    entry.selfUs += delta
    self.set(key, entry)
  }
  const rows = [...self.values()]
    .sort((left, right) => right.selfUs - left.selfUs)
    .slice(0, Math.max(1, Math.trunc(Number(limit) || DEFAULT_LIMIT)))
    .map((entry) => ({
      name: entry.name,
      url: entry.url,
      line: entry.line,
      selfMs: round(entry.selfUs / 1000),
      pct: total > 0 ? round((entry.selfUs * 100) / total) : 0,
    }))
  return { totalMs: round(total / 1000), samples: samples.length, rows }
}

const connect_cdp = async (url) => {
  const socket = new WebSocket(url)
  await socket.ready
  const pending = new Map()
  let closed = false
  let next = 1
  const fail = (error) => {
    closed = true
    for (const entry of pending.values()) entry.reject(error)
    pending.clear()
  }
  const read = async () => {
    for (;;) {
      const frame = await socket.recv()
      if (frame.type === 'close') return fail(new Error('the inspector connection closed'))
      let message = null
      try {
        message = JSON.parse(frame.data)
      } catch {
        continue
      }
      const entry = pending.get(message?.id)
      if (entry === undefined) continue
      pending.delete(message.id)
      if (message.error) entry.reject(new Error(message.error.message ?? 'CDP error'))
      else entry.resolve(message.result ?? {})
    }
  }
  read().catch(the_error)
  const send = async (method, params = {}) => {
    if (closed) return Promise.reject(new Error('the inspector connection is closed'))
    const id = next++
    const reply = Promise.withResolvers()
    reply.promise.catch(noop)
    pending.set(id, reply)
    const sent = await Promise.resolve(socket.send(JSON.stringify({ id, method, params }))).catch(the_error)
    if (sent instanceof Error) {
      pending.delete(id)
      return Promise.reject(sent)
    }
    return reply.promise
  }
  return {
    send,
    close: () => socket.close(1000, 'done').catch(noop),
  }
}
const target_url = async ({ host, port }) => {
  const listed = await fetch(`http://${host}:${port}/json/list`).then((response) => response.json()).catch(the_error)
  if (listed instanceof Error) return new Error(`no inspector at ${host}:${port}: ${listed.message}`)
  const target = (Array.isArray(listed) ? listed : []).find((entry) => typeof entry?.webSocketDebuggerUrl === 'string')
  return target === undefined ? new Error(`no debuggable target at ${host}:${port}`) : target.webSocketDebuggerUrl
}
export const collect_profile = async ({ host = '127.0.0.1', port = DEFAULT_PORT, ms = DEFAULT_MS } = {}) => {
  const url = await target_url({ host, port })
  if (url instanceof Error) return url
  const session = await connect_cdp(url).catch(the_error)
  if (session instanceof Error) return new Error(`cannot attach to the inspector: ${session.message}`)
  try {
    await session.send('Profiler.enable')
    await session.send('Profiler.setSamplingInterval', { interval: 200 })
    await session.send('Profiler.start')
    await sleep(Math.max(100, Number(ms) || DEFAULT_MS))
    const stopped = await session.send('Profiler.stop')
    return stopped?.profile ?? new Error('the inspector returned no profile')
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error))
  } finally {
    await session.close()
  }
}
export const profile_text = (result, { endpoint = '', ms = DEFAULT_MS } = {}) => {
  const lines = [`profile ${ms}ms  ${endpoint}  total ${round(result.totalMs, 1)} ms  samples ${result.samples}`]
  for (const row of result.rows) {
    const place = row.url === '' ? '' : ` ${row.url}:${row.line}`
    lines.push(`  ${row.pct.toFixed(1).padStart(5)}%  ${String(row.selfMs.toFixed(1)).padStart(8)} ms  ${row.name}${place}`)
  }
  return lines.join('\n')
}
export const run_profile = async (flags = {}) => {
  const ms = flags.profile === true ? DEFAULT_MS : Math.max(100, Math.trunc(Number(flags.profile) || DEFAULT_MS))
  const endpoint = parse_endpoint(flags.port ?? '')
  if (endpoint instanceof Error) return endpoint
  const profile = await collect_profile({ ...endpoint, ms })
  if (profile instanceof Error) return profile
  const summary = summarize_profile(profile)
  return {
    ...summary,
    ms,
    host: endpoint.host,
    port: endpoint.port,
    text: profile_text(summary, { endpoint: `${endpoint.host}:${endpoint.port}`, ms }),
  }
}
