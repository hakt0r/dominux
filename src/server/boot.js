import { readFile } from 'rt:io'
import { available as systemd_available, status as systemd_status, units as systemd_units } from 'rt:systemd'
import { count_states } from '../backend/journal.js'

export const RING_LINES = 200
export const POLL_MS = 1000
export const ACTIVITY_LINES = 40
export const ACTIVITY_CAP = 0.9
export const SYSTEMD_CAP = 0.98
export const HOST_PATH = '/proc/sys/kernel/hostname'
export const KERNEL_PATH = '/proc/sys/kernel/osrelease'
export const UPTIME_PATH = '/proc/uptime'

const STATE_LABEL = Object.freeze({
  initializing: '',
  starting: '',
  startup: '',
  running: 'ready',
  degraded: 'degraded',
  maintenance: 'maintenance',
  stopping: 'stopping',
  offline: 'offline',
})

const JOB_VERB = Object.freeze({
  start: 'Starting',
  stop: 'Stopping',
  restart: 'Restarting',
  reload: 'Reloading',
  isolate: 'Starting',
})

const KERNEL_LINE = /^(\[\s*\d+\.\d+\]|Linux version\b)/

const clamp01 = (value) => Math.max(0, Math.min(1, Number(value) || 0))
const count_of = (value) => Math.max(0, Math.floor(Number(value) || 0))
const trim_text = (value) => String(value ?? '').replace(/\s+$/, '').trim()
const is_blank = (line) => String(line ?? '').trim() === ''
const the_empty = () => ''
const the_null = () => null

export const label_of = (state) => STATE_LABEL[state] ?? String(state || '')

export const progress_of = ({ state = '', active = 0, activating = 0, jobs = 0 } = {}) => {
  if (state === 'running' || state === 'degraded') return 1
  if (state === 'offline' || state === 'stopping') return 0
  const done = count_of(active)
  const pending = done + count_of(activating) + count_of(jobs)
  if (pending === 0) return 0
  return Math.min(SYSTEMD_CAP, done / pending)
}

export const normalise_line = (text) =>
  String(text ?? '')
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .trim()

export const parse_uptime = (text) => {
  const seconds = Number(String(text ?? '').trim().split(/\s+/)[0])
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 0
}

export const create_line_ring = (limit = RING_LINES) => {
  const max = Math.max(1, Math.floor(limit))
  const entries = []
  let sequence = 0

  const push = (text) => {
    const line = normalise_line(text)
    if (line === '') return null
    entries.push(line)
    if (entries.length > max) entries.splice(0, entries.length - max)
    sequence += 1
    return line
  }

  return {
    push,
    get size() {
      return entries.length
    },
    get seq() {
      return sequence
    },
    lines() {
      return entries.slice()
    },
  }
}

const job_count = (jobs) => (Array.isArray(jobs) ? jobs.length : 0)

const probe = (fn) => {
  try {
    const value = fn()
    return value instanceof Error ? null : value
  } catch {
    return null
  }
}

const safe_available = (probe_fn) => probe(probe_fn) === true

const activity_of = (seq, lines, cap) => Math.min(cap, Math.max(0, seq) / Math.max(1, lines))

const unit_list = (units) => (Array.isArray(units?.units) ? units.units : [])

const job_line = (jobs) => {
  const list = Array.isArray(jobs) ? jobs : []
  const job = list.find((entry) => entry?.state === 'running') ?? list[0]
  if (job === undefined || job === null || String(job.unit ?? '') === '') return ''
  if (job.state === 'failed') return `Failed ${job.unit}`
  return `${JOB_VERB[job.kind] ?? 'Starting'} ${job.unit}`
}

const activating_line = (units) => {
  const unit = unit_list(units).find((entry) => entry?.active === 'activating' || entry?.active === 'reloading')
  return unit === undefined ? '' : `Starting ${unit.name}`
}

const last_line = (lines) => {
  const list = Array.isArray(lines) ? lines : []
  let last = ''
  for (let index = list.length - 1; index >= 0; index--) {
    if (is_blank(list[index])) continue
    if (last === '') last = list[index]
    if (!KERNEL_LINE.test(list[index])) return list[index]
  }
  return last
}

const current_of = ({ mode, ready, state, lines, units, jobs }) => {
  if (ready === true) return 'ready'
  if (mode === 'systemd') {
    return job_line(jobs) || activating_line(units) || last_line(lines) || label_of(state)
  }
  return last_line(lines)
}

const read_text = (read, path) =>
  Promise.resolve()
    .then(() => read(path, { encoding: 'utf8' }))
    .then((value) => (value instanceof Error ? '' : value))
    .catch(the_empty)

export const create_boot = ({
  now = () => Date.now(),
  status = systemd_status,
  units = systemd_units,
  available = systemd_available,
  read = readFile,
  limit = RING_LINES,
  poll_ms = POLL_MS,
  activity_lines = ACTIVITY_LINES,
  activity_cap = ACTIVITY_CAP,
  started_at = null,
} = {}) => {
  const ring = create_line_ring(limit)
  const systemd = safe_available(available)
  const mode = systemd ? 'systemd' : 'console'
  const created = Number.isFinite(started_at) ? started_at : now()
  let state = systemd ? 'starting' : 'console'
  let progress = 0
  let units_state = { units: [], active: 0, activating: 0 }
  let jobs_state = []
  let info = { host: '', kernel: '', uptime: 0 }
  let lastPoll = -Infinity
  let lastInfo = -Infinity
  let dismissed = false
  let ready = false
  let reason = null

  const snapshot = (t = now()) => {
    const lines = ring.lines()
    const activity = activity_of(ring.seq, activity_lines, activity_cap)
    const value = ready === true ? 1 : systemd ? progress : activity
    const current = current_of({ mode, ready, state, lines, units: units_state, jobs: jobs_state })
    return {
      mode,
      lines,
      seq: ring.seq,
      progress: clamp01(value),
      label: current,
      current,
      elapsed: Math.max(0, (Number(t) - created) / 1000),
      state,
      host: info.host,
      kernel: info.kernel,
      uptime: info.uptime,
    }
  }

  const units_snapshot = () => units_state

  const refresh_info = (t) => {
    if (t - lastInfo < poll_ms) return null
    lastInfo = t
    Promise.all([read_text(read, HOST_PATH), read_text(read, KERNEL_PATH), read_text(read, UPTIME_PATH)])
      .then(([host, kernel, uptime]) => {
        info = { host: trim_text(host), kernel: trim_text(kernel), uptime: parse_uptime(uptime) }
        return null
      })
      .catch(the_null)
    return null
  }

  const apply = (manager) => {
    const counted = probe(units)
    if (counted !== null) units_state = count_states(counted)
    jobs_state = Array.isArray(manager?.jobs) ? manager.jobs : []
    if (manager !== null && manager !== undefined) state = String(manager.state ?? state)
    progress = progress_of({
      state,
      active: units_state.active,
      activating: units_state.activating,
      jobs: job_count(jobs_state),
    })
    return null
  }

  const poll = () => {
    const manager = probe(status)
    if (manager === null) return null
    return apply(manager)
  }

  const update = (t = now()) => {
    if (dismissed === false) {
      refresh_info(t)
      if (systemd === true && t - lastPoll >= poll_ms) {
        lastPoll = t
        poll()
      }
    }
    return snapshot(t)
  }

  const push = (line) => {
    if (dismissed === true) return null
    return ring.push(line)
  }

  const dismiss = (why = 'dismissed') => {
    if (dismissed === true) return true
    dismissed = true
    reason = why
    return true
  }

  const mark_ready = () => {
    ready = true
    progress = 1
    return dismiss('ready')
  }

  return {
    update,
    snapshot,
    push,
    units_snapshot,
    dismiss,
    ready: mark_ready,
    get dismissed() {
      return dismissed
    },
    get reason() {
      return reason
    },
    get mode() {
      return mode
    },
  }
}
