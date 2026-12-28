import { appendFile } from 'rt:io'
import { noop } from '../../src/async.js'
import { paint, RESET } from './ansi.js'
const CSI = '\x1b['
const CLEAR_LINE = `${CSI}2K\r`
const RENDER_MS = 100
const WARMUP_MS = 250
const STALL_MS = 2000
const ACCENT = '#22d3ee'
const DIM = '#7c7c9c'
const MIN_BAR = 8
const MAX_BAR = 28
const STATS = 46
let queue = Promise.resolve()
const emit = (text) => {
  queue = queue.then(() => appendFile('/dev/stdout', text)).catch(noop)
  return queue
}
const seed_filter = (filter, sample) => {
  filter.started = true
  filter.value = sample
  return filter.value
}
const smooth_filter = (filter, sample, dt) => {
  filter.covariance += filter.process * Math.max(0, dt)
  const gain = filter.covariance / (filter.covariance + filter.measurement)
  filter.value += gain * (sample - filter.value)
  filter.covariance *= 1 - gain
  return filter.value
}
export class Kalman {
  constructor({ process = 2.5e11, measurement = 4e12, initial = 0 } = {}) {
    this.process = process
    this.measurement = measurement
    this.value = initial
    this.covariance = measurement
    this.started = initial !== 0
  }
  update(sample, dt) {
    if (!Number.isFinite(sample) || sample < 0) return this.value
    if (!this.started) return seed_filter(this, sample)
    return smooth_filter(this, sample, dt)
  }
}
const UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
const DECIMAL_BELOW = 10
export const format_bytes = (bytes) => {
  let value = Math.max(0, Number(bytes) || 0)
  let unit = 0
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit += 1
  }
  const digits = unit === 0 ? 0 : value < DECIMAL_BELOW ? 1 : 0
  return `${value.toFixed(digits)} ${UNITS[unit]}`
}
const two_digits = (value) => String(value).padStart(2, '0')
export const format_eta = (seconds) => {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--'
  const total = Math.round(seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = total % 60
  return hours > 0
    ? `${hours}:${two_digits(minutes)}:${two_digits(rest)}`
    : `${two_digits(minutes)}:${two_digits(rest)}`
}
const bar_of = (fraction, width) => {
  const label = Math.max(MIN_BAR, Math.min(MAX_BAR, width - STATS))
  const filled = Math.round(Math.max(0, Math.min(1, fraction)) * label)
  return `${paint('█'.repeat(filled), { color: ACCENT })}${paint('░'.repeat(label - filled), { color: DIM })}`
}
const line_of = ({ label, received, total, speed, remaining, width }) => {
  const fraction = total > 0 ? received / total : 0
  const percent = total > 0 ? `${String(Math.floor(fraction * 100)).padStart(3)}%` : '   ?'
  const eta = remaining === null ? '--:--' : format_eta(remaining)
  const amount = total > 0 ? `${format_bytes(received)}/${format_bytes(total)}` : format_bytes(received)
  const stats = `${percent}  ${format_bytes(speed)}/s  ETA ${eta}  ${amount}`
  return `${label}  ${bar_of(fraction, width)}  ${paint(stats, { color: DIM })}`
}
const progress_state = (session) => {
  const filtered = session.speed.value
  const remaining = session.known > 0 && filtered > 1
    ? Math.max(0, (session.known - session.received) / filtered)
    : null
  return {
    label: session.label,
    received: session.received,
    total: session.known,
    speed: filtered,
    remaining,
    width: session.width,
  }
}
const plain_line = (session, force) => {
  const fraction = session.known > 0 ? session.received / session.known : 0
  const milestone = Math.floor(fraction * 10)
  if (milestone >= 10) return null
  if (!force && milestone <= session.last_milestone) return null
  session.last_milestone = milestone
  return `${line_of(progress_state(session))}\n`
}
const tty_line = (session, force, now) => {
  if (!force && now - session.last_render < RENDER_MS) return null
  session.last_render = now
  const waiting = now - session.last > STALL_MS
  const line = line_of(progress_state(session))
  const text = waiting ? `${line}  ${paint('waiting…', { color: DIM })}` : line
  return `${CLEAR_LINE}${text}`
}
const render_progress = (session, force) => {
  if (session.finished) return
  const now = Date.now()
  const text = session.tty ? tty_line(session, force, now) : plain_line(session, force)
  if (text !== null) emit(text)
}
const finish_progress = (session, final = session.received) => {
  if (session.finished) return
  session.received = final
  session.finished = true
  const prefix = session.tty ? CLEAR_LINE : ''
  emit(`${prefix}${line_of(progress_state(session))}\n`)
  emit(RESET)
}
const update_progress = (session, next) => {
  const now = Date.now()
  const dt = Math.max(0.001, (now - session.last) / 1000)
  const sample = Math.max(0, next - session.received) / dt
  session.received = next
  session.last = now
  if (now - session.started >= WARMUP_MS) session.speed.update(sample, dt)
  render_progress(session, false)
}
const abort_progress = (session) => {
  if (session.finished) return
  session.finished = true
  if (session.tty) emit(`${CLEAR_LINE}${RESET}`)
}
const retry_progress = (session, message) => {
  if (session.finished) return
  emit(`${CLEAR_LINE}${paint(`${session.label}: ${message}; retrying`, { color: DIM })}\n`)
  session.received = 0
  session.last = Date.now()
  session.last_render = 0
  session.last_milestone = -1
  session.speed = new Kalman()
}
const fail_progress = (session, message) => {
  if (session.finished) return
  session.finished = true
  if (session.tty) emit(CLEAR_LINE)
  emit(`${session.label}: ${message}\n`)
}
const set_total = (session, next) => {
  if (session.known === 0 && next > 0) session.known = next
}
export const create_progress = ({ label = 'download', total = 0, tty = false, width = 80 } = {}) => {
  const started = Date.now()
  const session = {
    label,
    tty,
    width,
    known: Math.max(0, Number(total) || 0),
    received: 0,
    speed: new Kalman(),
    started,
    last: started,
    last_render: 0,
    last_milestone: -1,
    finished: false,
  }
  return {
    set_total: (next) => set_total(session, next),
    update: (next) => update_progress(session, next),
    done: (final = session.received) => finish_progress(session, final),
    abort: () => abort_progress(session),
    retry: (message) => retry_progress(session, message),
    fail: (message) => fail_progress(session, message),
  }
}
