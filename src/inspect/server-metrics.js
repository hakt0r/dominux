import { create_series } from './series.js'
import { create_present_metrics } from './present-metrics.js'
import { create_writer, remove_snapshot, write_snapshot } from './snapshot.js'
import { inspect_base, inspect_name } from './paths.js'
import { recent_traces } from '../server/trace.js'

const DEFAULT_INTERVAL_MS = 1000
const round = (value, digits = 2) => {
  if (!Number.isFinite(value)) return 0
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}
const head_of = (name) => ({
  name,
  primary: false,
  periodMs: 0,
  flips: 0,
  windowFlips: 0,
  dropped: 0,
  windowDropped: 0,
  idle: 0,
  windowIdle: 0,
  lastAt: 0,
  width: 0,
  height: 0,
  intervals: create_series(120),
})

export const create_server_metrics = (
  {
    base = inspect_base(),
    pid = 0,
    display = 0,
    version = '',
    phaseNames = [],
    intervalMs = DEFAULT_INTERVAL_MS,
    now = Date.now,
    write = write_snapshot,
    traces = recent_traces,
  } = {},
) => {
  const name = inspect_name('server')
  const startedAt = now()
  const phases = Array.isArray(phaseNames) ? phaseNames : []
  const phaseCount = phases.length
  const phaseSum = new Float64Array(phaseCount)
  const phaseMax = new Float64Array(phaseCount)
  const phaseLast = new Float64Array(phaseCount)
  const tickIntervals = create_series(240)
  const workSeries = create_series(240)
  const pollSeries = create_series(240)
  const composeSeries = create_series(120)
  const present = create_present_metrics({ size: 240, now })
  const heads = new Map()
  let windowStart = startedAt
  let lastTickAt = 0
  let ticks = 0
  let slow = 0
  let windowTicks = 0
  let windowSlow = 0
  let clientCount = 0
  let presentQueue = 0
  let busy = false
  let composeCount = 0
  let composeWindow = 0
  let damageRects = 0
  let damageWindow = 0
  let lastCompose = { ms: 0, rects: 0, heads: 0, at: 0 }
  let windowFlips = 0
  let windowDropped = 0
  let windowIdle = 0

  const reset_window = () => {
    phaseSum.fill(0)
    phaseMax.fill(0)
    windowTicks = 0
    windowSlow = 0
    composeWindow = 0
    damageWindow = 0
    windowFlips = 0
    windowDropped = 0
    windowIdle = 0
    for (const head of heads.values()) {
      head.windowFlips = 0
      head.windowDropped = 0
      head.windowIdle = 0
    }
    present.reset()
  }

  const build = (at = now()) => {
    const elapsed = Math.max(1, at - windowStart)
    const phase_entries = {}
    for (let index = 0; index < phaseCount; index++) {
      phase_entries[phases[index]] = {
        avgMs: round(phaseSum[index] / Math.max(1, windowTicks)),
        maxMs: round(phaseMax[index]),
        lastMs: round(phaseLast[index]),
      }
    }
    const work = workSeries.stats()
    const poll = pollSeries.stats()
    const compose = composeSeries.stats()
    const head_list = [...heads.values()].map((head) => {
      const intervals = head.intervals.stats()
      return {
        name: head.name,
        primary: head.primary,
        width: head.width,
        height: head.height,
        refreshHz: head.periodMs > 0 ? round(1000 / head.periodMs, 2) : 0,
        periodMs: round(head.periodMs),
        fps: round(intervals.avg > 0 ? 1000 / intervals.avg : 0, 1),
        intervalMs: round(intervals.avg),
        p95Ms: round(intervals.p95),
        maxMs: round(intervals.max),
        dropped: head.dropped,
        windowDropped: head.windowDropped,
        idle: head.idle,
        windowIdle: head.windowIdle,
        flips: head.flips,
        windowFlips: head.windowFlips,
        lastFlipAt: head.lastAt,
        live: head.lastAt > 0 && at - head.lastAt < 1500,
        historyMs: head.intervals.list().slice(-60).map((value) => round(value, 1)),
      }
    })
    return {
      schema: 1,
      kind: 'server',
      pid,
      version,
      display,
      startedAt,
      updatedAt: at,
      tick: {
        count: ticks,
        fps: round((windowTicks * 1000) / elapsed, 1),
        intervalMs: round(tickIntervals.stats().avg),
        workMs: round(work.avg),
        workMaxMs: round(work.max),
        pollMs: round(poll.avg),
        slow,
        slowWindow: windowSlow,
        clients: clientCount,
        presents: presentQueue,
        busy,
      },
      phases: phase_entries,
      compose: {
        frames: composeCount,
        fps: round((composeWindow * 1000) / elapsed, 1),
        ms: round(compose.last),
        avgMs: round(compose.avg),
        maxMs: round(compose.max),
        rects: lastCompose.rects,
        totalRects: damageRects,
        avgRects: round(damageWindow / Math.max(1, composeWindow)),
        heads: lastCompose.heads,
        lastAt: lastCompose.at,
      },
      heads: head_list,
      present: present.build(at),
      trace: traces(120),
      dropped: windowDropped,
      idle: windowIdle,
      totalFlips: [...heads.values()].reduce((sum, head) => sum + head.flips, 0),
      windowFlips,
    }
  }

  const capture = (at = now()) => {
    const snapshot = build(at)
    windowStart = at
    reset_window()
    return snapshot
  }

  const writer = create_writer({
    base,
    name,
    intervalMs,
    now,
    write,
    build: capture,
    remove_file: remove_snapshot,
  })
  const flush_maybe = (at) => {
    const pending = writer.maybe(at)
    if (pending !== null && typeof pending.catch === 'function') pending.catch(() => false)
  }

  return {
    build,
    tick(sample = {}) {
      const at = Number.isFinite(sample.at) ? sample.at : now()
      if (lastTickAt > 0) tickIntervals.push(at - lastTickAt)
      lastTickAt = at
      ticks += 1
      windowTicks += 1
      workSeries.push(sample.work ?? 0)
      pollSeries.push(sample.waited ?? 0)
      const times = sample.phases
      if (times) {
        for (let index = 0; index < phaseCount; index++) {
          const value = Number(times[index]) || 0
          phaseSum[index] += value
          phaseLast[index] = value
          if (value > phaseMax[index]) phaseMax[index] = value
        }
      }
      if (sample.slow === true) {
        slow += 1
        windowSlow += 1
      }
      clientCount = Math.max(0, Math.trunc(Number(sample.clients) || 0))
      presentQueue = Math.max(0, Math.trunc(Number(sample.presents) || 0))
      busy = sample.busy === true
      flush_maybe(at)
    },
    compose(sample = {}) {
      const at = Number.isFinite(sample.at) ? sample.at : now()
      const ms = Number(sample.ms) || 0
      const rects = Math.max(0, Math.trunc(Number(sample.rects) || 0))
      composeCount += 1
      composeWindow += 1
      damageRects += rects
      damageWindow += rects
      composeSeries.push(ms)
      lastCompose = { ms, rects, heads: Math.max(0, Math.trunc(Number(sample.heads) || 0)), at }
      flush_maybe(at)
    },
    present(sample = {}) {
      present.push(sample)
      flush_maybe(now())
      return null
    },
    flip(name, sample = {}) {
      const at = Number.isFinite(sample.at) ? sample.at : now()
      const key = String(name ?? 'primary')
      let head = heads.get(key)
      if (head === undefined) {
        head = head_of(key)
        heads.set(key, head)
      }
      if (Number.isFinite(sample.periodMs) && sample.periodMs > 0) head.periodMs = sample.periodMs
      if (Number.isFinite(sample.width) && sample.width > 0) head.width = Math.trunc(sample.width)
      if (Number.isFinite(sample.height) && sample.height > 0) head.height = Math.trunc(sample.height)
      if (typeof sample.primary === 'boolean') head.primary = sample.primary
      const waitMs = Number(sample.waitMs)
      const missed = Number.isFinite(waitMs) && waitMs > 0 && head.periodMs > 0
        ? Math.max(0, Math.round(waitMs / head.periodMs) - 1)
        : 0
      let extra = 0
      if (head.lastAt > 0) {
        const delta = at - head.lastAt
        if (delta >= 0) {
          head.intervals.push(delta)
          if (head.periodMs > 0) extra = Math.max(0, Math.round(delta / head.periodMs) - 1)
        }
      }
      const idle = Math.max(0, extra - missed)
      head.idle += idle
      head.windowIdle += idle
      windowIdle += idle
      head.dropped += missed
      head.windowDropped += missed
      windowDropped += missed
      head.lastAt = at
      head.flips += 1
      head.windowFlips += 1
      windowFlips += 1
      flush_maybe(at)
    },
    snapshot(at = now()) {
      return build(at)
    },
    flush(at = now()) {
      return writer.flush(at)
    },
    close() {
      return writer.close()
    },
  }
}
