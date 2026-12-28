// hotplug — injectable sysfs card scan with debounce that triggers service rescans.

import { readDir, readFile } from 'rt:io'

export const HOTPLUG_INTERVAL_MS = 2000
const CARD_NAME = /^card(\d+)$/
const the_error = (error) => error
const the_empty = () => []
const the_null = () => null
const decoder = new TextDecoder()

const read_text = async (io, path) => {
  const read = typeof io.readFile === 'function' ? io.readFile : readFile
  const raw = await Promise.resolve().then(() => read(path, { encoding: 'utf8' })).catch(the_null)
  if (raw === null || raw === undefined) return null
  return typeof raw === 'string' ? raw : decoder.decode(raw)
}

export const scan_sysfs_sound = async (options = {}) => {
  const io = options.io ?? { readDir, readFile }
  const root = typeof options.root === 'string' && options.root !== '' ? options.root : '/sys/class/sound'
  const list = typeof io.readDir === 'function' ? io.readDir : readDir
  const entries = await Promise.resolve().then(() => list(root)).catch(the_empty)
  const names = Array.isArray(entries) ? entries : []
  const cards = []
  for (const entry of names) {
    const match = CARD_NAME.exec(String(entry))
    if (match === null) continue
    const id = await read_text(io, `${root}/${match[0]}/id`)
    cards.push({ card: Number(match[1]), id: typeof id === 'string' ? id.trim() : '' })
  }
  return cards.sort((left, right) => left.card - right.card)
}

export const create_hotplug = (options = {}) => {
  const interval_ms = Number.isFinite(options.interval_ms) && options.interval_ms >= 0
    ? options.interval_ms
    : HOTPLUG_INTERVAL_MS
  const scan = typeof options.scan === 'function'
    ? options.scan
    : () => scan_sysfs_sound(options)
  let signature = null
  let checked_at = null
  let pending = false

  const poll = async (service, now = Date.now()) => {
    if (pending) return null
    if (checked_at !== null && now - checked_at < interval_ms) return null
    checked_at = now
    pending = true
    const found = await Promise.resolve().then(() => scan({ service, now })).catch(the_error)
    pending = false
    if (found instanceof Error || found === null || found === undefined) return null
    const next = JSON.stringify(found)
    if (signature === null) {
      signature = next
      return null
    }
    if (next === signature) return null
    signature = next
    const rescan = typeof service?.rescan === 'function' ? service.rescan : null
    return rescan === null ? null : Promise.resolve().then(() => rescan()).catch(the_error)
  }

  return { interval_ms, poll, signature: () => signature }
}
