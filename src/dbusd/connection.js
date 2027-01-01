import { create_auth } from './auth.js'
import { create_framer } from './framing.js'
import { release_fd_batch, retain_fd_batch } from './fds.js'
import { format_match, parse_match } from '../dbus/match.js'
import {
  DEFAULT_AUTH_TIMEOUT_MS,
  DEFAULT_MAX_MATCH_RULES,
  DEFAULT_MAX_QUEUE_BYTES,
  DEFAULT_MAX_QUEUE_FDS,
  MAX_AUTH_LINE_BYTES,
  MAX_AUTH_LINES,
} from './limits.js'
import { attempt, noop } from '../async.js'
import { non_negative_int, positive_int } from './util.js'
const as_int = (value) => (Number.isInteger(value) && value >= 0 ? value : null)
const normalize_peer = (value) => {
  if (value === null || value === undefined || value instanceof Error) return { pid: null, uid: null, gid: null }
  if (Array.isArray(value)) return { pid: as_int(value[0]), uid: as_int(value[1]), gid: as_int(value[2]) }
  if (value instanceof Uint8Array && value.length >= 12) {
    const view = new DataView(value.buffer, value.byteOffset, value.byteLength)
    return {
      pid: as_int(view.getInt32(0, true)),
      uid: as_int(view.getInt32(4, true)),
      gid: as_int(view.getInt32(8, true)),
    }
  }
  if (typeof value !== 'object') return { pid: null, uid: null, gid: null }
  return { pid: as_int(value.pid), uid: as_int(value.uid), gid: as_int(value.gid) }
}
const close_transport = (transport) => {
  if (typeof transport?.close !== 'function') return
  const result = transport.close()
  if (result !== null && result !== undefined && typeof result.catch === 'function') result.catch(noop)
}
const canonical_of = (text) => {
  const rule = parse_match(text)
  if (rule instanceof Error) return { error: 'invalid', detail: rule }
  const canonical = format_match(rule)
  return canonical instanceof Error ? { error: 'invalid', detail: canonical } : { canonical, rule }
}
export const create_connection = (options = {}) => {
  const transport = options.transport
  if (transport === null || transport === undefined || typeof transport !== 'object') {
    return new Error('dbusd: connection needs a transport')
  }
  const peer = normalize_peer(options.peer)
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const auth = create_auth({
    guid: options.guid,
    uid: peer.uid,
    allow_anonymous: options.allow_anonymous === true,
    allow_unix_fd: options.allow_unix_fd !== false,
    timeout_ms: non_negative_int(options.timeout_ms, DEFAULT_AUTH_TIMEOUT_MS),
    max_line_bytes: positive_int(options.max_line_bytes, MAX_AUTH_LINE_BYTES),
    max_lines: positive_int(options.max_lines, MAX_AUTH_LINES),
    now,
  })
  if (auth instanceof Error) return auth
  const framer = create_framer({ max_length: options.max_length })
  const max_queue_bytes = positive_int(options.max_queue_bytes, DEFAULT_MAX_QUEUE_BYTES)
  const max_queue_fds = positive_int(options.max_queue_fds, DEFAULT_MAX_QUEUE_FDS)
  const max_match_rules = positive_int(options.max_match_rules, DEFAULT_MAX_MATCH_RULES)
  const queue = []
  const matches = new Map()
  let pending_bytes = 0
  let pending_fds = 0
  let closed = false
  const on_enqueue = typeof options.on_enqueue === 'function' ? options.on_enqueue : noop
  const release_entry_fds = (entry) => {
    if (entry.batch === null || entry.batch === undefined) return
    const batch = entry.batch
    entry.batch = null
    pending_fds = Math.max(0, pending_fds - batch.fds.length)
    release_fd_batch(batch)
  }
  const enqueue = (bytes, batch = null) => {
    if (closed || connection.closing) return false
    if (!(bytes instanceof Uint8Array)) return false
    const fds_count = batch?.fds?.length ?? 0
    if (bytes.length === 0 && fds_count === 0) return true
    if (pending_bytes + bytes.length > max_queue_bytes || pending_fds + fds_count > max_queue_fds) return false
    const owned = fds_count > 0 ? retain_fd_batch(batch) : null
    queue.push({ bytes, offset: 0, batch: owned })
    pending_bytes += bytes.length
    pending_fds += fds_count
    connection.needs_flush = true
    on_enqueue()
    return true
  }
  const flush = async () => {
    if (closed) return null
    while (queue.length > 0) {
      const head = queue[0]
      const chunk = head.bytes.subarray(head.offset)
      const batch = head.offset === 0 ? head.batch : null
      const fds = batch?.fds ?? []
      const result = await attempt(() => (fds.length > 0 ? transport.write(chunk, fds) : transport.write(chunk)))
      if (result instanceof Error) return result
      if (typeof result !== 'number' || result <= 0) return null
      const written = Math.min(result, chunk.length)
      head.offset += written
      pending_bytes -= written
      if (batch !== null) release_entry_fds(head)
      if (head.offset >= head.bytes.length) {
        release_entry_fds(head)
        queue.shift()
      }
    }
    return null
  }
  const add_match = (text) => {
    const parsed = canonical_of(text)
    if (parsed.error !== undefined) return parsed
    const existing = matches.get(parsed.canonical)
    if (existing !== undefined) {
      existing.count += 1
      return { canonical: parsed.canonical }
    }
    if (matches.size >= max_match_rules) return { error: 'limits' }
    matches.set(parsed.canonical, { canonical: parsed.canonical, rule: parsed.rule, count: 1 })
    return { canonical: parsed.canonical }
  }
  const remove_match = (text) => {
    const parsed = canonical_of(text)
    if (parsed.error !== undefined) return parsed
    const existing = matches.get(parsed.canonical)
    if (existing === undefined) return { error: 'missing' }
    existing.count -= 1
    if (existing.count <= 0) matches.delete(parsed.canonical)
    return { canonical: parsed.canonical }
  }
  const close = () => {
    if (closed) return
    closed = true
    for (const entry of queue) release_entry_fds(entry)
    queue.length = 0
    pending_bytes = 0
    pending_fds = 0
    matches.clear()
    connection.owned_names.clear()
    close_transport(transport)
  }
  const connection = {
    id: options.id ?? 0,
    transport,
    peer,
    auth,
    framer,
    now,
    auth_deadline: now() + non_negative_int(options.timeout_ms, DEFAULT_AUTH_TIMEOUT_MS),
    phase: 'auth',
    authenticated: false,
    unix_fd: false,
    auth_guid: null,
    unique_name: null,
    hello_done: false,
    closing: false,
    close_reason: null,
    owned_names: new Set(),
    matches,
    received_fds: [],
    pending_calls: new Map(),
    outgoing_calls: new Set(),
    needs_flush: false,
    monitor: false,
    entering_monitor: false,
    monitor_rules: [],
    max_queue_bytes,
    max_queue_fds,
    max_match_rules,
    enqueue,
    flush,
    add_match,
    remove_match,
    close,
    get closed() {
      return closed
    },
    get pending_bytes() {
      return pending_bytes
    },
    get pending_fds() {
      return pending_fds
    },
    get queued_chunks() {
      return queue.length
    },
    get queued_fds() {
      return queue.reduce((sum, entry) => sum + (entry.batch?.fds?.length ?? 0), 0)
    },
    get match_rules() {
      return [...matches.values()]
    },
    feed_auth: (bytes) => auth.feed(bytes),
  }
  return connection
}
