import { concat_chunks } from './wire_common.js'
export const create_outbox = (prefix) => {
  const queue = []
  let pending = 0
  const push = (bytes, fds = []) => {
    const stored = Array.isArray(fds) ? fds.slice() : []
    queue.push({ bytes, fds: stored, sent: 0, fds_sent: stored.length === 0 })
    pending += bytes.length
    return null
  }
  const drain = (limit = Infinity) => {
    if (typeof limit !== 'number' || Number.isNaN(limit) || limit < 0) {
      return new Error(`${prefix}: invalid drain limit`)
    }
    const chunks = []
    const ancillaries = []
    let produced = 0
    while (queue.length > 0 && produced < limit) {
      const entry = queue[0]
      const take = Math.min(entry.bytes.length - entry.sent, limit - produced)
      if (take <= 0) break
      if (!entry.fds_sent && entry.fds.length > 0) {
        ancillaries.push({ offset: produced, fds: entry.fds.slice() })
        entry.fds_sent = true
      }
      chunks.push(entry.bytes.subarray(entry.sent, entry.sent + take))
      entry.sent += take
      produced += take
      pending -= take
      if (entry.sent >= entry.bytes.length) queue.shift()
    }
    return { bytes: concat_chunks(chunks, produced), ancillaries }
  }
  return { push, drain, pending_bytes: () => pending }
}
