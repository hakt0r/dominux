// Opt-in absolute millisecond marks and a small ring for the inspect snapshot.
import { env } from 'rt:io'
const enabled = env('DOMINUX_BAR_TRACE') === '1'
const LIMIT = 64
const events = []
const clock = () => (typeof performance === 'undefined' ? Date.now() : performance.now())
export const now = () => clock()
export const mark = (label, detail = '') => {
  const at = clock()
  if (events.length >= LIMIT) events.shift()
  events.push({ at: Math.round(at * 10) / 10, label: String(label), detail: String(detail) })
  if (!enabled) return
  console.error(`dominux timing: ${at.toFixed(2)} ${label}${detail === '' ? '' : ` ${detail}`}`)
}
export const recent_marks = (count = 12) => events.slice(-Math.max(1, Math.trunc(Number(count) || 1)))
