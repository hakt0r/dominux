// usage — how often a key was chosen and when. The ranking blend reads it, so
// this is the launcher's memory. The table is pure; the file is one load/save.

import { readFile, writeFile } from 'rt:io'

const MAX_ENTRIES = 2000
const PRUNE_AGE_MS = 90 * 86400000
const the_null = () => null
const the_true = () => true
const the_false = () => false

const parse_json = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const entry_of = (raw) => {
  const count = Math.floor(Number(raw?.count))
  const at = Number(raw?.at)
  if (!Number.isFinite(count) || count <= 0) return null
  return Object.freeze({ count, at: Number.isFinite(at) ? at : 0 })
}

export const parse_usage = (text) => {
  const raw = parse_json(text)
  const entries = {}
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return entries
  for (const [key, value] of Object.entries(raw)) {
    const entry = entry_of(value)
    if (entry !== null) entries[key] = entry
  }
  return entries
}

const recency = (left, right) => right[1].count - left[1].count || right[1].at - left[1].at

export const serialize_usage = (entries, now = Date.now()) => {
  const kept = Object.entries(entries)
    .filter(([, entry]) => now - entry.at <= PRUNE_AGE_MS)
    .sort(recency)
    .slice(0, MAX_ENTRIES)
  return `${JSON.stringify(Object.fromEntries(kept))}\n`
}

export const create_usage = ({ entries = {}, clock = () => Date.now() } = {}) => {
  const table = new Map(Object.entries(entries))
  return {
    get: (key) => table.get(key) ?? null,
    bump(key, at = Number(clock()) || 0) {
      const previous = table.get(key)
      const count = (previous?.count ?? 0) + 1
      table.set(String(key), Object.freeze({ count, at }))
      return count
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
  writeFile(path, serialize_usage(entries, now)).then(the_true, the_false)
