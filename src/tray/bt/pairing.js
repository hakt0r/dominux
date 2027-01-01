import { noop, the_error } from '../../async.js'
const PAIR_TIMEOUT_MS = 25000
const JOB_TTL_MS = 8000
const ALREADY_EXISTS = 'org.bluez.Error.AlreadyExists'
const IN_PROGRESS = 'org.bluez.Error.InProgress'
const TRANSIENT = Object.freeze([
  'org.bluez.Error.Failed',
  'org.bluez.Error.InProgress',
  'org.freedesktop.DBus.Error.NoReply',
])
const upstream = (name, detail) => Object.assign(new Error(detail || name), { name })
const timed_out = () => upstream('timeout', 'pairing timed out')
const is_transient = (name) => TRANSIENT.includes(name)
const detail_of = (error) => {
  const text = String(error?.message ?? '')
  const colon = text.indexOf(':')
  return (colon < 0 ? text : text.slice(colon + 1)).trim()
}
const terminal_connect_error = (error) =>
  error?.name === 'org.bluez.Error.Failed' && /^(?:br|le)-connection-/.test(detail_of(error))
const upper = (address) => String(address ?? '').toUpperCase()
export const create_pairer = ({ backend, now = Date.now, timeout = PAIR_TIMEOUT_MS, on_change = noop } = {}) => {
  const jobs = new Map()
  const finish = (job, state, error = '') => {
    if (job.done) return
    job.done = true
    job.state = state
    job.error = error
    job.finished_at = now()
    on_change()
  }
  const fail = (job, error) =>
    finish(job, 'failed', error instanceof Error ? error : error?.name ?? 'org.bluez.Error.Failed')
  const expired = (job) => now() >= job.deadline
  const pair_phase = async (job) => {
    if (job.done) return true
    job.state = 'pairing'
    on_change()
    const result = await backend.pair(job.address)
    if (job.done) return true
    if (!(result instanceof Error)) return true
    if (result.name === ALREADY_EXISTS || backend.device(job.address)?.paired === true) return true
    if (terminal_connect_error(result)) return result
    if (is_transient(result.name) && job.pair_retried === false) {
      job.pair_retried = true
      return pair_phase(job)
    }
    return result
  }
  const connect_phase = async (job) => {
    if (job.done) return undefined
    if (expired(job)) return fail(job, timed_out())
    job.state = 'connecting'
    on_change()
    const result = await backend.connect(job.address)
    if (job.done) return undefined
    if (!(result instanceof Error)) return finish(job, 'connected')
    if (result.name === ALREADY_EXISTS || (result.name === IN_PROGRESS && backend.device(job.address)?.connected === true)) {
      return finish(job, 'connected')
    }
    if (terminal_connect_error(result)) return fail(job, result)
    if (is_transient(result.name) === false || job.retried) return fail(job, result)
    if (backend.device(job.address)?.services_resolved === true) {
      job.retried = true
      return connect_phase(job)
    }
    job.awaiting = true
    on_change()
  }
  const run = async (job) => {
    if (backend.device(job.address)?.connected === true) return finish(job, 'connected')
    const powered = await backend.ensure_powered()
    if (powered instanceof Error) return fail(job, powered)
    if (job.done) return undefined
    if (expired(job)) return fail(job, timed_out())
    if (backend.device(job.address)?.connected === true) return finish(job, 'connected')
    if (backend.device(job.address)?.paired === true) return connect_phase(job)
    if (backend.adapter()?.pairable === false) {
      const pairable = await backend.set_pairable(true)
      if (pairable instanceof Error) return fail(job, pairable)
    }
    const paired = await pair_phase(job)
    if (paired instanceof Error) return fail(job, paired)
    const trusted = await backend.set_trusted(job.address, true)
    if (trusted instanceof Error) return fail(job, trusted)
    return connect_phase(job)
  }
  const start = (address) => {
    const key = upper(address)
    const running = jobs.get(key)
    if (running !== undefined && running.done === false) return running
    const device = backend.device(key)
    if (device === null) return upstream('org.bluez.Error.DoesNotExist', `unknown device ${key}`)
    const at = now()
    const job = {
      address: key,
      state: device.paired === true ? 'connecting' : 'pairing',
      error: '',
      done: false,
      finished_at: 0,
      deadline: at + timeout,
      pair_retried: false,
      retried: false,
      awaiting: false,
    }
    jobs.set(key, job)
    on_change()
    run(job).catch(the_error)
    return job
  }
  const tick = (at = now()) => {
    for (const [key, job] of [...jobs]) {
      if (job.done === false && at >= job.deadline) {
        job.awaiting = false
        fail(job, timed_out())
        continue
      }
      if (job.awaiting && job.retried === false && backend.device(job.address)?.services_resolved === true) {
        job.awaiting = false
        job.retried = true
        connect_phase(job).catch(the_error)
        continue
      }
      if (job.done && at - job.finished_at > JOB_TTL_MS) jobs.delete(key)
    }
  }
  return Object.freeze({
    start,
    tick,
    status: (address) => jobs.get(upper(address)) ?? null,
    forget: (address) => jobs.delete(upper(address)),
  })
}
