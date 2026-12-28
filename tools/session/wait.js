// wait — poll until a path exists or the child that should create it exits.
import { stat } from 'rt:io'
export const WAIT_MS = 15000, POLL_MS = 100
const the_error = (error) => error, delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const present = (path) => Promise.resolve().then(() => stat(path)).then(() => true, () => false)
export const wait_for = async (path, child = null, options = {}) => {
  let exited = false
  child?.status?.then(() => { exited = true }, () => { exited = true })
  const timeout = options.timeout ?? WAIT_MS, poll = options.poll ?? POLL_MS, exists = options.exists ?? present, deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await Promise.resolve().then(() => exists(path)).catch(the_error)) return true
    if (exited) return false
    await delay(poll)
  }
  return false
}
