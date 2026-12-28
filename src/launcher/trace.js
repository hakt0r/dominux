import { env } from 'rt:io'
const enabled = () => env('DOMINUX_LAUNCHER_TRACE') === '1'
export const create_trace = ({ on = enabled(), clock = () => performance.now() } = {}) => {
  let last = clock()
  const mark = (label) => {
    const now = clock(), delta = now - last
    last = now
    if (on) console.error(`launcher: ${label} ${delta.toFixed(1)} ms`)
  }
  mark.reset = () => {
    last = clock()
  }
  return mark
}
