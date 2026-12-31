import { trace } from '../trace.js'
const clock = () => (typeof performance === 'undefined' ? Date.now() : performance.now())
const number = (value) => (Number.isFinite(value) ? value : null)
const span = (from, to) => (from === null || to === null ? 0 : Math.max(0, to - from))
const tenths = (value) => Math.round(value * 10) / 10
export const received = (record, state = null) => {
  record.receivedAt = clock()
  record.client = record.client ?? (state === null ? 0 : state.resources.get(record.pixmap)?.owner ?? 0)
  return record
}
export const started = (record, targetLeadMs = null) => {
  record.startedAt = clock()
  record.targetLeadMs = number(targetLeadMs)
  return record
}
export const ready = (record) => {
  record.readyAt = clock()
  return record
}
export const painted = (record) => {
  record.paintedAt = clock()
  return record
}
export const composed = (record) => {
  record.composedAt = clock()
  return record
}
const late_cause = (record, { lateMs, slipped, startedAt, readyAt, paintedAt, composedAt }) => {
  if (!(lateMs > 0 || slipped > 0)) return ''
  const targetLeadMs = number(record.targetLeadMs)
  if (targetLeadMs === null) return ''
  if (targetLeadMs < 0) return 'queue'
  if (startedAt === null) return 'flip'
  const past = (at) => at !== null && at - startedAt > targetLeadMs
  if (past(readyAt)) return 'fence'
  if (past(paintedAt)) return 'paint'
  if (past(composedAt)) return 'compose'
  return 'flip'
}
export const report_present = (
  state,
  record,
  { mode = 'copy', outcome = 'frame', msc = 0, ust = 0 } = {},
) => {
  if (record.reported === true) return null
  record.reported = true
  const metrics = state.metrics?.present
  if (typeof metrics !== 'function') return null
  const doneAt = clock()
  const receivedAt = number(record.receivedAt), startedAt = number(record.startedAt)
  const readyAt = number(record.readyAt), paintedAt = number(record.paintedAt), composedAt = number(record.composedAt)
  const scheduledMsc = Number(record.scheduledMsc) || 0
  const scheduledUst = Number(record.scheduledUst) || 0
  const slipped = scheduledMsc > 0 && msc > 0 ? Math.max(0, msc - scheduledMsc) : 0
  const lateMs = scheduledUst > 0 && ust > 0 ? Math.max(0, (ust - scheduledUst) / 1000) : 0
  const stages = { lateMs, slipped, startedAt, readyAt, paintedAt, composedAt }
  const sample = {
    at: Date.now(),
    client: Number(record.client) || 0,
    window: Number(record.window) || 0,
    serial: Number(record.serial) || 0,
    mode,
    outcome,
    sampled: record.sampled === true,
    direct: record.direct === true,
    totalMs: span(receivedAt, doneAt),
    queueMs: span(receivedAt, startedAt),
    fenceMs: span(startedAt, readyAt),
    paintMs: span(readyAt, paintedAt),
    composeMs: span(paintedAt, composedAt),
    completeMs: span(composedAt ?? paintedAt, doneAt),
    lateMs,
    slipped,
    lateCause: late_cause(record, stages),
  }
  metrics(sample)
  trace('present', () => ({
    client: sample.client,
    win: sample.window,
    mode: sample.mode,
    out: sample.outcome,
    ms: tenths(sample.totalMs),
    queue: tenths(sample.queueMs),
    fence: tenths(sample.fenceMs),
    paint: tenths(sample.paintMs),
    compose: tenths(sample.composeMs),
    complete: tenths(sample.completeMs),
    late: tenths(sample.lateMs),
    slip: sample.slipped,
    cause: sample.lateCause,
    target: Number(record.targetMsc) || 0,
    sched: scheduledMsc,
    msc: Number(msc) || 0,
  }))
  return null
}
