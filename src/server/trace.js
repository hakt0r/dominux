import { tracing } from 'rt:io'
let enabled = false
export const trace_refresh = () => (enabled = tracing() === true)
export const trace = (category, fields) => {
  if (enabled !== true) return null
  console.log(`TRACE ${category} ${JSON.stringify(typeof fields === 'function' ? fields() : fields)}`)
  return null
}
