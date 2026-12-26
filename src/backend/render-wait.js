// render-wait — the serialized renderer fence wait shared by the single-head
// prime path and the multi-head per-head blit path.

import { flush_renderer, settle, settle_ready } from './vk/submit.js'

const the_error = (error) => error

const has_ops = (renderer) => Array.isArray(renderer.ops) && renderer.ops.length > 0

const wait_rendered = (renderer) =>
  has_ops(renderer) ? flush_renderer(renderer, { wait: true }) : settle(renderer)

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
