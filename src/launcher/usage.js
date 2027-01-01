import { readFile, writeFile } from 'rt:io'
import { as_false, as_true, the_null } from '../async.js'
import { parse_json } from './json.js'
const MAX_ENTRIES = 2000, PRUNE_AGE_MS = 90 * 86400000
const entry_of = (raw) => {
  const count = Math.floor(Number(raw?.count)), at = Number(raw?.at)
  return !Number.isFinite(count) || count <= 0 ? null : Object.freeze({ count, at: Number.isFinite(at) ? at : 0 })
}
export const parse_usage = (text) => {
  const raw = parse_json(text), entries = {}
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return entries
  for (const [key, value] of Object.entries(raw)) {
    const entry = entry_of(value)
    if (entry !== null) entries[key] = entry
  }
  return entries
}
const recency = (left, right) => right[1].count - left[1].count || right[1].at - left[1].at
export const serialize_usage = (entries, now = Date.now()) => {
  const kept = Object.entries(entries).filter(([, entry]) => now - entry.at <= PRUNE_AGE_MS).sort(recency).slice(
    0,
    MAX_ENTRIES,
  )
  return `${JSON.stringify(Object.fromEntries(kept))}\n`
}
export const create_usage = ({ entries = {}, clock = () => Date.now() } = {}) => {
  const table = new Map(Object.entries(entries))
  return {
    get: (key) => table.get(key) ?? null,
    bump(key, at = Number(clock()) || 0) {
      const count = (table.get(key)?.count ?? 0) + 1
      table.set(String(key), Object.freeze({ count, at }))
      return count
    },
    clear() {
      table.clear()
      return true
    },
    get size() {
      return table.size
    },
    snapshot: () => Object.fromEntries(table),
  }
}
export const read_usage = async (path) => {
  const text = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  return text === null ? {} : parse_usage(text)
}
export const save_usage = async (path, entries, now = Date.now()) =>
  writeFile(path, serialize_usage(entries, now)).then(as_true, as_false)
