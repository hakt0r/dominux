import { waitAny } from 'rt:os'
import { attempt } from '../async.js'
const READ_EVENTS = 1 | 8 | 16 | 0x2000
const MAX_FDS = 512
const normalize = (fds) => {
  const seen = new Map()
  for (const item of fds) {
    const fd = item !== null && typeof item === 'object' ? item.fd : item
    if (!Number.isInteger(fd) || fd < 0) continue
    const events = item !== null && typeof item === 'object' && Number.isFinite(item.events)
      ? item.events
      : READ_EVENTS
    seen.set(fd, (seen.get(fd) ?? 0) | events)
    if (seen.size >= MAX_FDS) break
  }
  return [...seen].map(([fd, events]) => ({ fd, events }))
}
export const create_fd_wait = () => async (fds, timeout_ms, signal = null) => {
  const entries = normalize(fds)
  if (entries.length === 0) return null
  const settings = signal ? { signal } : {}
  if (timeout_ms !== undefined && timeout_ms !== null && Number.isFinite(timeout_ms)) {
    settings.timeout = Math.max(0, Math.ceil(Number(timeout_ms)))
  }
  const ready = await attempt(() => waitAny(entries, settings))
  if (ready instanceof Error) return ready
  return new Map(ready.map((entry) => [entry.fd, entry.events]))
}
