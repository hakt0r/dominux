import { ERROR_NAMES } from './errors.js'
import { DEFAULT_ACTIVATION_TIMEOUT_MS, DEFAULT_MAX_PENDING_CALLS } from './limits.js'
import { noop } from '../async.js'
import { positive_int } from './util.js'
export const create_pending_calls = (options = {}) => {
  const queue = new Map()
  const timeout_ms = positive_int(options.timeout_ms, DEFAULT_ACTIVATION_TIMEOUT_MS)
  const max_entries = positive_int(options.max_entries, DEFAULT_MAX_PENDING_CALLS)
  const on_flush = typeof options.on_flush === 'function' ? options.on_flush : noop
  const on_fail = typeof options.on_fail === 'function' ? options.on_fail : noop
  let next_id = 1
  let total = 0
  const detach = (name, entry) => {
    if (!entry.done) {
      entry.done = true
      total = Math.max(0, total - 1)
      if (entry.timer !== null) clearTimeout(entry.timer)
      entry.timer = null
    }
    const list = queue.get(name)
    if (list === undefined) return
    const index = list.indexOf(entry)
    if (index >= 0) list.splice(index, 1)
    if (list.length === 0) queue.delete(name)
  }
  const drain = (name, action) => {
    const list = queue.get(name)
    if (list === undefined) return 0
    queue.delete(name)
    let count = 0
    for (const entry of [...list]) {
      if (entry.done) continue
      detach(name, entry)
      action(entry, name)
      count += 1
    }
    return count
  }
  const enqueue = (name, data) => {
    if (total >= max_entries) return false
    const entry = { ...data, id: next_id, done: false, timer: null }
    next_id += 1
    total += 1
    entry.timer = setTimeout(() => {
      detach(name, entry)
      on_fail(entry, name, ERROR_NAMES.NoReply, `timed out waiting for ${name} to start`)
    }, timeout_ms)
    const list = queue.get(name) ?? []
    list.push(entry)
    queue.set(name, list)
    return true
  }
  const fail = (name, errorName, text) => drain(name, (entry, key) => on_fail(entry, key, errorName, text))
  const close = () => {
    for (const name of [...queue.keys()]) fail(name, ERROR_NAMES.NoReply, 'bus is closing')
  }
  return {
    enqueue,
    flush: (name) => drain(name, on_flush),
    fail,
    close,
    has: (name) => queue.has(name),
    get pending() {
      return total
    },
  }
}
