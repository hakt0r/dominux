import { disconnect as mgmt_disconnect } from './mgmt/ops.js'
import { bluez_error } from './dbus/names.js'
const noop = () => {}
const the_error = (error) => error
const ADDRESS_PATTERN = /^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/i
const normalize_address = (value) => { if (typeof value !== 'string') return null
  const text = value.trim().toUpperCase()
  return ADDRESS_PATTERN.test(text) ? text : null }
const record_of = (input, extra = {}) => typeof input === 'string' ? { address: input, ...extra } : { ...(input ?? {}), ...extra }
const auto_connectable = (record) => record != null && record.connected !== true && record.blocked !== true &&
  (record.trusted === true || record.paired === true)
export const create_connection = ({ index, request, now = Date.now, connect_device = null, auto_connect = true, connect_timeout_ms = 25000, retry_base_ms = 5000, retry_max_ms = 60000, } = {}) => { const pending = new Map()
  const scheduled = new Map()
  const attempts = new Map()
  const reset_attempts = (address) => { attempts.delete(address) }
  const retry_delay = (address) => { const count = attempts.get(address) ?? 0
    attempts.set(address, count + 1)
    return Math.min(retry_max_ms, retry_base_ms * (2 ** count)) }
  const clear_pending = (job, error = null) => { if (job.settled) return
    job.settled = true
    if (pending.get(job.address) === job) pending.delete(job.address)
    job.resolve(error) }
  const resolve_pending = (address, error) => { const job = pending.get(address)
    if (job !== undefined) clear_pending(job, error)
    return job !== undefined }
  const address_of = (input, extra = {}) => normalize_address(record_of(input, extra).address)
  const connect = async (input, extra = {}) => { const record = record_of(input, extra)
    const address = address_of(input, extra)
    if (address === null) return bluez_error('InvalidArguments', 'invalid device address')
    if (record.connected === true) return null
    if (pending.has(address)) return bluez_error('InProgress', 'connection already in progress')
    if (typeof connect_device !== 'function') return null
    const { promise, resolve } = Promise.withResolvers()
    promise.catch(noop)
    const job = { address, resolve, deadline: now() + connect_timeout_ms, settled: false }
    pending.set(address, job)
    const result = await Promise.resolve() .then(() => connect_device({ address, address_type: record.address_type ?? 0, record, auto: false }))
      .catch(the_error)
    if (result instanceof Error) { clear_pending(job, result)
      return promise }
    if (result === 'wait' || result?.wait === true) return promise
    clear_pending(job, null)
    return promise }
  const disconnect = async (input, extra = {}) => { const record = record_of(input, extra)
    const address = address_of(input, extra)
    if (address === null) return bluez_error('InvalidArguments', 'invalid device address')
    scheduled.delete(address)
    resolve_pending(address, bluez_error('Canceled', 'connection canceled'))
    const reply = await request(mgmt_disconnect(index, address, record.address_type ?? 0))
    return reply instanceof Error ? reply : null }
  const schedule_auto = (record, delay) => { if (!auto_connect || typeof connect_device !== 'function' || !auto_connectable(record)) return false
    const address = normalize_address(record?.address)
    if (address === null || scheduled.has(address) || pending.has(address)) return false
    scheduled.set(address, { address, address_type: record.address_type ?? 0, at: now() + delay, record })
    return true }
  const note = (input, record, on_pending) => { const event = record_of(input)
    const address = normalize_address(event.address)
    if (address === null) return null
    resolve_pending(address, on_pending(address))
    return { address, device: record ?? event.record ?? null } }
  const note_connected = (input, record = null) => { const address = address_of(input)
    if (address === null) return null
    resolve_pending(address, null)
    scheduled.delete(address)
    reset_attempts(address)
    return null }
  const note_disconnected = (input, record = null) => { const noted = note(input, record, () => bluez_error('Failed', 'device disconnected'))
    if (noted !== null) schedule_auto(noted.device, 0)
    return null }
  const note_connect_failed = (input, record = null) => { const noted = note(input, record, () => bluez_error('Failed', 'connection failed'))
    if (noted === null) return null
    if (auto_connect && typeof connect_device === 'function' && auto_connectable(noted.device)) { schedule_auto(noted.device, retry_delay(noted.address)) } else { reset_attempts(noted.address) }
    return null }
  const attempt_auto = async (entry) => { if (pending.has(entry.address)) return
    const result = await Promise.resolve()
      .then(() => connect_device({ address: entry.address, address_type: entry.address_type, record: entry.record, auto: true })) .catch(the_error)
    if (result instanceof Error) { schedule_auto(entry.record, retry_delay(entry.address))
      return }
    reset_attempts(entry.address) }
  const tick = async (at = now()) => { for (const job of [...pending.values()]) { if (at >= job.deadline) clear_pending(job, bluez_error('Failed', 'connection timed out')) }
    const due = [...scheduled.values()].filter((entry) => at >= entry.at)
    for (const entry of due) scheduled.delete(entry.address)
    await Promise.all(due.map((entry) => attempt_auto(entry)))
    return due.length }
  const cancel = (address) => { const normalized = normalize_address(address)
    if (normalized === null) return false
    scheduled.delete(normalized)
    return resolve_pending(normalized, bluez_error('Canceled', 'connection canceled')) }
  const close = () => { for (const job of [...pending.values()]) clear_pending(job, bluez_error('Canceled', 'connection manager stopped'))
    scheduled.clear() }
  return { connect, disconnect, note_connected, note_disconnected, note_connect_failed, schedule_auto, auto_connectable, tick, cancel, close, pending: () => pending.size, scheduled: () => [...scheduled.keys()], }
}
