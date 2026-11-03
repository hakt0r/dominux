// trace — verbose, signal-switched logging. The jsrex runtime toggles it with
// SIGUSR1/SIGUSR2, so a diagnosis costs no rebuild and no output when off. The
// flag is cached once per loop tick: a disabled call site is one boolean check.

import { tracing } from 'rt:io'

let enabled = false

export const trace_refresh = () => {
  enabled = tracing() === true
  return enabled
}

export const trace = (category, fields) => {
  if (enabled !== true) return null
  const value = typeof fields === 'function' ? fields() : fields
  console.log(`TRACE ${category} ${JSON.stringify(value)}`)
  return null
}
