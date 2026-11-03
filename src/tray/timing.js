// timing — opt-in absolute millisecond marks for the popup open chain. Off
// unless DOMINUX_BAR_TRACE=1; every mark shares one clock so a click, its
// document, the accepted frame and the present can be subtracted by eye.

import { env } from 'rt:io'

const enabled = env('DOMINUX_BAR_TRACE') === '1'
const clock = () => (typeof performance === 'undefined' ? Date.now() : performance.now())

export const now = () => clock()

export const mark = (label, detail = '') => {
  if (!enabled) return
  const suffix = detail === '' ? '' : ` ${detail}`
  console.error(`dominux timing: ${clock().toFixed(2)} ${label}${suffix}`)
}
