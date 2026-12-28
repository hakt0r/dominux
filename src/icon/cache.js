export const create_lru = ({ capacity = 128, now = Date.now, ttl_ms = 0 } = {}) => {
  const limit = Math.max(1, Math.trunc(Number(capacity) || 0) || 1)
  const ttl = Math.max(0, Number(ttl_ms) || 0)
  const entries = new Map()
  const expired = (entry) => ttl > 0 && now() - entry.at > ttl
  const get = (key) => {
    const entry = entries.get(key)
    if (entry === undefined) return undefined
    entries.delete(key)
    if (expired(entry)) return undefined
    entries.set(key, entry)
    return entry.value
  }
  const set = (key, value) => {
    entries.delete(key)
    entries.set(key, { value, at: now() })
    while (entries.size > limit) entries.delete(entries.keys().next().value)
    return value
  }
  return Object.freeze({
    get,
    set,
    has: (key) => get(key) !== undefined,
    delete: (key) => entries.delete(key),
    clear: () => entries.clear(),
    get capacity() {
      return limit
    },
    get size() {
      return entries.size
    },
    keys: () => [...entries.keys()],
  })
}
export const create_cache = create_lru
