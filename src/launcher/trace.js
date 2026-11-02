// trace — opt-in phase timings for the launcher's own start-up. Off unless
// DOMINUX_LAUNCHER_TRACE=1, so nothing is measured or printed in normal use.
// Each call reports the time since the previous mark, not since boot.

import { env } from 'rt:io'

const enabled = () => env('DOMINUX_LAUNCHER_TRACE') === '1'

export const create_trace = ({ on = enabled(), clock = () => performance.now() } = {}) => {
  let last = clock()
  const mark = (label) => {
    const now = clock()
    const delta = now - last
    last = now
    if (on) console.error(`launcher: ${label} ${delta.toFixed(1)} ms`)
  }
  mark.reset = () => {
    last = clock()
  }
  return mark
}
