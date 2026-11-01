// progress — one-line TUI for long downloads: bar, Kalman-filtered speed and
// ETA. On a non-tty it prints a line every tenth instead of redrawing.

import { appendFile } from 'rt:io'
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
const the_noop = () => {}

let queue = Promise.resolve()
const emit = (text) => {
  queue = queue.then(() => appendFile('/dev/stdout', text)).catch(the_noop)
  return queue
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
    if (!this.started) {
      this.started = true
      this.value = sample
      return this.value
    }
    this.covariance += this.process * Math.max(0, dt)
    const gain = this.covariance / (this.covariance + this.measurement)
    this.value += gain * (sample - this.value)
    this.covariance *= 1 - gain
    return this.value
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

export const format_eta = (seconds) => {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--'
  const total = Math.round(seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = total % 60
  const pad = (value) => String(value).padStart(2, '0')
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${pad(minutes)}:${pad(rest)}`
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

export const create_progress = ({ label = 'download', total = 0, tty = false, width = 80 } = {}) => {
  const started = Date.now()
  let speed = new Kalman()
  let received = 0
  let known = Math.max(0, Number(total) || 0)
  let last = started
  let last_render = 0
  let last_milestone = -1
  let finished = false

  const state = () => {
    const now = Date.now()
    const filtered = speed.value
    const remaining = known > 0 && filtered > 1 ? Math.max(0, (known - received) / filtered) : null
    return { label, received, total: known, speed: filtered, remaining, width }
  }

  const render = (force) => {
    if (finished) return
    const now = Date.now()
    if (!tty) {
      const fraction = known > 0 ? received / known : 0
      const milestone = Math.floor(fraction * 10)
      if (milestone >= 10) return
      if (!force && milestone <= last_milestone) return
      last_milestone = milestone
      emit(`${line_of(state())}\n`)
      return
    }
    if (!force && now - last_render < RENDER_MS) return
    last_render = now
    const waiting = now - last > STALL_MS
    const text = waiting ? `${line_of(state())}  ${paint('waiting…', { color: DIM })}` : line_of(state())
    emit(`${CLEAR_LINE}${text}`)
  }

  const finish = (final = received) => {
    if (finished) return
    received = final
    finished = true
    if (tty) {
      emit(`${CLEAR_LINE}${line_of(state())}\n`)
    } else {
      emit(`${line_of(state())}\n`)
    }
    emit(RESET)
  }

  return {
    set_total(next) {
      if (known === 0 && next > 0) known = next
    },
    update(next) {
      const now = Date.now()
      const dt = Math.max(0.001, (now - last) / 1000)
      const sample = Math.max(0, next - received) / dt
      received = next
      last = now
      if (now - started >= WARMUP_MS) speed.update(sample, dt)
      render(false)
    },
    done: finish,
    abort() {
      if (finished) return
      finished = true
      if (tty) emit(`${CLEAR_LINE}${RESET}`)
    },
    retry(message) {
      if (finished) return
      emit(`${CLEAR_LINE}${paint(`${label}: ${message}; retrying`, { color: DIM })}\n`)
      received = 0
      last = Date.now()
      last_render = 0
      last_milestone = -1
      speed = new Kalman()
    },
    fail(message) {
      if (finished) return
      finished = true
      if (tty) emit(CLEAR_LINE)
      emit(`${label}: ${message}\n`)
    },
  }
}
