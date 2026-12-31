import { create_series } from './series.js'

const DEFAULT_RECENT = 16
const CAUSES = new Set(['queue', 'fence', 'paint', 'compose', 'flip'])
const round = (value, digits = 2) => {
  if (!Number.isFinite(value)) return 0
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}
const cause_of = (value) => (CAUSES.has(value) ? value : '')
const series_of = (size) => ({
  total: create_series(size),
  queue: create_series(size),
  fence: create_series(size),
  paint: create_series(size),
  compose: create_series(size),
  complete: create_series(size),
  late: create_series(size),
})
const stats_of = (series) => {
  const stats = series.stats()
  return { avgMs: round(stats.avg), p95Ms: round(stats.p95), maxMs: round(stats.max), lastMs: round(stats.last) }
}
const latency_of = (series) => ({
  total: stats_of(series.total),
  queue: stats_of(series.queue),
  fence: stats_of(series.fence),
  paint: stats_of(series.paint),
  compose: stats_of(series.compose),
  complete: stats_of(series.complete),
  late: stats_of(series.late),
})
const client_of = (id, size) => ({
  id,
  series: series_of(size),
  count: 0,
  windowCount: 0,
  flip: 0,
  copy: 0,
  sampled: 0,
  late: 0,
  windowLate: 0,
  lateFence: 0,
  windowLateFence: 0,
  lateServer: 0,
  windowLateServer: 0,
  slipped: 0,
  windowSlipped: 0,
  lastMode: '',
  lastCause: '',
  lastAt: 0,
})
const mode_of = (sample) => (sample.mode === 'flip' ? 'flip' : sample.mode === 'copy' ? 'copy' : 'none')
const push_sample = (series, sample) => {
  series.total.push(sample.totalMs)
  series.queue.push(sample.queueMs)
  series.fence.push(sample.fenceMs)
  series.paint.push(sample.paintMs)
  series.compose.push(sample.composeMs)
  series.complete.push(sample.completeMs)
  series.late.push(sample.lateMs)
}

export const create_present_metrics = ({ size = 240, recentLimit = DEFAULT_RECENT, now = Date.now } = {}) => {
  const all = series_of(size)
  const recent = []
  const clients = new Map()
  let total = 0
  let windowTotal = 0
  let late = 0
  let windowLate = 0
  let lateFence = 0
  let windowLateFence = 0
  let lateServer = 0
  let windowLateServer = 0
  let slipped = 0
  let windowSlipped = 0
  let expired = 0
  let missing = 0
  const modes = { direct: 0, sampled: 0, copy: 0 }

  const client_record = (id) => {
    const key = String(id ?? 0)
    let entry = clients.get(key)
    if (entry === undefined) {
      entry = client_of(key, size)
      clients.set(key, entry)
    }
    return entry
  }

  const build = (at = now()) => {
    const entries = [...clients.values()]
      .sort((left, right) => right.count - left.count || String(left.id).localeCompare(String(right.id)))
      .map((entry) => ({
        id: entry.id,
        count: entry.count,
        windowCount: entry.windowCount,
        flip: entry.flip,
        copy: entry.copy,
        sampled: entry.sampled,
        late: entry.late,
        windowLate: entry.windowLate,
        lateFence: entry.lateFence,
        windowLateFence: entry.windowLateFence,
        lateServer: entry.lateServer,
        windowLateServer: entry.windowLateServer,
        slipped: entry.slipped,
        windowSlipped: entry.windowSlipped,
        lastMode: entry.lastMode,
        lastCause: entry.lastCause,
        lastAt: entry.lastAt,
        latency: latency_of(entry.series),
      }))
    return {
      count: total,
      windowCount: windowTotal,
      modes,
      expired,
      missing,
      late,
      windowLate,
      lateFence,
      windowLateFence,
      lateServer,
      windowLateServer,
      slipped,
      windowSlipped,
      latency: latency_of(all),
      clients: entries,
      recent: recent.map((entry) => ({ ...entry, ageMs: Math.max(0, at - entry.at) })),
    }
  }

  const reset = () => {
    windowTotal = 0
    windowLate = 0
    windowLateFence = 0
    windowLateServer = 0
    windowSlipped = 0
    for (const entry of clients.values()) {
      entry.windowCount = 0
      entry.windowLate = 0
      entry.windowLateFence = 0
      entry.windowLateServer = 0
      entry.windowSlipped = 0
    }
  }

  return {
    push(sample = {}) {
      const at = Number.isFinite(sample.at) ? sample.at : now()
      const totalMs = Math.max(0, Number(sample.totalMs) || 0)
      const queueMs = Math.max(0, Number(sample.queueMs) || 0)
      const fenceMs = Math.max(0, Number(sample.fenceMs) || 0)
      const paintMs = Math.max(0, Number(sample.paintMs) || 0)
      const composeMs = Math.max(0, Number(sample.composeMs) || 0)
      const completeMs = Math.max(0, Number(sample.completeMs) || 0)
      const lateMs = Math.max(0, Number(sample.lateMs) || 0)
      const slip = Math.max(0, Math.trunc(Number(sample.slipped) || 0))
      const cause = cause_of(sample.lateCause)
      const entry = {
        at,
        client: String(sample.client ?? 0),
        window: Number(sample.window) || 0,
        serial: Number(sample.serial) || 0,
        mode: mode_of(sample),
        outcome: String(sample.outcome ?? 'frame'),
        totalMs: round(totalMs),
        queueMs: round(queueMs),
        fenceMs: round(fenceMs),
        paintMs: round(paintMs),
        composeMs: round(composeMs),
        completeMs: round(completeMs),
        lateMs: round(lateMs),
        slipped: slip,
        lateCause: cause,
      }
      total += 1
      windowTotal += 1
      const delivered = sample.outcome !== 'expired' && sample.outcome !== 'missing'
      if (sample.outcome === 'expired') expired += 1
      if (sample.outcome === 'missing') missing += 1
      if (delivered && sample.mode === 'copy') modes.copy += 1
      else if (delivered && sample.mode === 'flip') modes[sample.direct === true ? 'direct' : 'sampled'] += 1
      push_sample(all, entry)
      const client = client_record(entry.client)
      push_sample(client.series, entry)
      client.count += 1
      client.windowCount += 1
      client.lastMode = entry.mode
      client.lastAt = at
      if (cause !== '') client.lastCause = cause
      if (delivered && entry.mode === 'copy') client.copy += 1
      else if (delivered && entry.mode === 'flip') client.flip += 1
      if (sample.sampled === true) client.sampled += 1
      if (lateMs > 0) {
        late += 1
        windowLate += 1
        client.late += 1
        client.windowLate += 1
      }
      if (slip > 0) {
        slipped += slip
        windowSlipped += slip
        client.slipped += slip
        client.windowSlipped += slip
      }
      if (cause === 'fence') {
        lateFence += 1
        windowLateFence += 1
        client.lateFence += 1
        client.windowLateFence += 1
      } else if (cause !== '') {
        lateServer += 1
        windowLateServer += 1
        client.lateServer += 1
        client.windowLateServer += 1
      }
      if (recent.length >= recentLimit) recent.shift()
      recent.push(entry)
      return null
    },
    build,
    reset,
    snapshot(at = now()) {
      return build(at)
    },
  }
}
