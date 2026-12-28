import { stat } from 'rt:io'
import { as_false, as_true, the_error } from '../../src/async.js'
export const WAIT_MS = 15000
export const POLL_MS = 100
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const present = (path) => Promise.resolve().then(() => stat(path)).then(as_true, as_false)
const poll_until = async (path, exists, poll, timeout, has_exited) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await Promise.resolve().then(() => exists(path)).catch(the_error)) return true
    if (has_exited()) return false
    await delay(poll)
  }
  return false
}
export const wait_for = async (path, child = null, options = {}) => {
  let exited = false
  const mark_exited = () => {
    exited = true
  }
  child?.status?.then(mark_exited, mark_exited)
  const timeout = options.timeout ?? WAIT_MS
  const poll = options.poll ?? POLL_MS
  const exists = options.exists ?? present
  return await poll_until(path, exists, poll, timeout, () => exited)
}
