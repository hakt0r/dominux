// Opt-in absolute millisecond marks for the popup open chain, sharing one clock.
import { env } from 'rt:io'
const enabled = env('DOMINUX_BAR_TRACE') === '1'
const clock = () => (typeof performance === 'undefined' ? Date.now() : performance.now())
export const now = () => clock()
export const mark = (label, detail = '') => {
  if (!enabled) return
  console.error(`dominux timing: ${clock().toFixed(2)} ${label}${detail === '' ? '' : ` ${detail}`}`)
}
