import { tracing } from 'rt:io'
const LIMIT = 512
const clock = () => (typeof performance === 'undefined' ? Date.now() : performance.now())
const entries = []
let enabled = false
let next = 0
export const trace_refresh = () => (enabled = tracing() === true)
const fields_of = (fields) => (typeof fields === 'function' ? fields() : fields)
export const trace = (category, fields) => {
  const entry = { t: Math.round(clock() * 10) / 10, cat: category, ...fields_of(fields) }
  if (entries.length < LIMIT) entries.push(entry)
  else entries[next] = entry
  next = (next + 1) % LIMIT
  if (enabled === true) console.log(`TRACE ${category} ${JSON.stringify(entry)}`)
  return null
}
export const recent_traces = (count = 120, category = '') => {
  const all = entries.length < LIMIT ? entries : [...entries.slice(next), ...entries.slice(0, next)]
  const wanted = category === '' || category == null
    ? all
    : all.filter((entry) => entry.cat === category)
  return wanted.slice(-Math.max(1, Math.trunc(Number(count) || 1)))
}
export const clear_traces = () => {
  entries.length = 0
  next = 0
  return null
}
