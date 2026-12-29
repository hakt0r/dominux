import { the_error } from '../../async.js'
import { label_of } from './format.js'
import { read_cpufreq } from './sysfs.js'
const GOVERNOR_LABELS = Object.freeze({
  performance: 'Performance',
  powersave: 'Powersave',
  schedutil: 'Schedutil',
  ondemand: 'Ondemand',
  conservative: 'Conservative',
  userspace: 'Userspace',
})
const governor_label = (id) => GOVERNOR_LABELS[id] ?? label_of(id)
const unique = (values) => [...new Set(values.filter((value) => value !== ''))]
export const unavailable_governors = (error = '') => ({
  available: false,
  source: 'none',
  active: '',
  governors: [],
  policies: [],
  readonly: true,
  error,
})
const from_sysfs = (raw) => {
  const available = Array.isArray(raw.available) ? raw.available : []
  const ids = available.length > 0 ? available : unique(raw.policies.map((entry) => entry.current))
  return {
    available: true,
    source: 'sysfs',
    active: typeof raw.active === 'string' ? raw.active : '',
    governors: ids.map((id) => ({ id, label: governor_label(id) })),
    policies: raw.policies.map((entry) => ({ policy: entry.policy, active: entry.current })),
    readonly: raw.writable === false,
    error: '',
  }
}
export const read_governors = async (options = {}) => {
  const reader = typeof options.read_fallback === 'function' ? options.read_fallback : () => read_cpufreq(options)
  const raw = await Promise.resolve().then(reader).catch(the_error)
  if (raw instanceof Error) return unavailable_governors(raw.message)
  if (raw === null || raw === undefined || !Array.isArray(raw.policies) || raw.policies.length === 0) {
    return unavailable_governors()
  }
  return from_sysfs(raw)
}
export const set_governor = async (id, governors, options = {}) => {
  if (governors === null || !governors.available) return new Error('CPU governors unavailable')
  if (!governors.governors.some((governor) => governor.id === id)) return new Error(`unknown governor: ${id}`)
  if (governors.readonly || typeof options.write !== 'function') return new Error('CPU governors are read-only')
  const outcome = await Promise.resolve().then(() => options.write(id)).catch(the_error)
  return outcome instanceof Error ? outcome : null
}

