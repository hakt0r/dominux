import { flush_renderer, settle, settle_ready, settle_within } from './vk/submit.js'
import { the_error } from '../async.js'
const PRIME_WAIT_NS = 20_000_000n
const has_ops = (renderer) => Array.isArray(renderer.ops) && renderer.ops.length > 0
const wait_rendered = (renderer) => has_ops(renderer) ? flush_renderer(renderer, { wait: true }) : settle(renderer)
export const serialized = (renderer, task) => {
  const serial = renderer.serial ?? Promise.resolve()
  const run = serial.then(task, task)
  renderer.serial = run.then(() => undefined, () => undefined)
  return run
}
export const wait_renderer = (renderer) => serialized(renderer, () => wait_rendered(renderer))
const prime_settle = async (renderer) => {
  const settled = await settle_ready(renderer).catch(the_error)
  if (!(settled instanceof Error)) return settled
  await settle(renderer)
  return true
}
const prime_ready_body = async (renderer) => {
  if (renderer.pending === true && (await prime_settle(renderer)) !== true) return false
  if (!has_ops(renderer)) return true
  const flushed = await flush_renderer(renderer, { wait: false })
  if (flushed instanceof Error) return flushed
  return prime_settle(renderer)
}
export const prime_ready = (renderer) => serialized(renderer, () => prime_ready_body(renderer))
const prime_wait_body = async (renderer, timeout) => {
  const ready = await prime_ready_body(renderer)
  if (ready !== false) return ready
  const settled = await settle_within(renderer, timeout).catch(the_error)
  if (settled instanceof Error) return settled
  return settled === true ? prime_ready_body(renderer) : false
}
export const prime_wait = (renderer, timeout = PRIME_WAIT_NS) =>
  serialized(renderer, () => prime_wait_body(renderer, timeout))
