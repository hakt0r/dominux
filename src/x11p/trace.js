import { env } from 'rt:io'
export const tracing = env('DOMINUX_BAR_TRACE') === '1'
export const make_trace = (prefix) => (label) => {
  if (tracing) console.error(`${prefix} ${label}`)
}
