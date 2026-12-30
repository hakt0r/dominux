import { chmod, mkdir, readDir, readFile, remove, rename, writeFile } from 'rt:io'
import { noop, the_error } from '../async.js'

const PREFIX = 'inspect-'
const SUFFIX = '.json'
let serial = 0

export const write_snapshot = async (base, name, record, io = {}) => {
  const write = io.write ?? writeFile
  const move = io.rename ?? rename
  const remove_file = io.remove ?? remove
  const make = io.mkdir ?? mkdir
  await Promise.resolve().then(() => make(base)).catch(noop)
  if (String(base).startsWith('/dev/shm/')) {
    await Promise.resolve().then(() => chmod(base, 0o1777)).catch(noop)
  }
  serial += 1
  const path = `${base}/${name}`
  const temp = `${path}.${process_id()}.${serial}.tmp`
  const written = await Promise.resolve().then(() => write(temp, `${JSON.stringify(record)}\n`)).catch(the_error)
  if (written instanceof Error) {
    await Promise.resolve().then(() => remove_file(temp)).catch(noop)
    return false
  }
  const moved = await Promise.resolve().then(() => move(temp, path)).catch(the_error)
  if (moved instanceof Error) {
    await Promise.resolve().then(() => remove_file(temp)).catch(noop)
    return false
  }
  return true
}

const process_id = () => {
  const pid = globalThis.process?.pid
  return Number.isInteger(pid) ? pid : 0
}

export const remove_snapshot = (base, name, io = {}) => {
  const remove_file = io.remove ?? remove
  return Promise.resolve().then(() => remove_file(`${base}/${name}`)).catch(noop)
}

export const read_snapshots = async (base, io = {}) => {
  const list = io.readDir ?? readDir
  const read = io.readFile ?? readFile
  const entries = await Promise.resolve().then(() => list(base)).catch(() => [])
  const names = (Array.isArray(entries) ? entries : [])
    .map((entry) => (typeof entry === 'string' ? entry : entry?.name))
    .filter((name) => typeof name === 'string' && name.startsWith(PREFIX) && name.endsWith(SUFFIX))
    .sort()
  const records = []
  for (const name of names) {
    const text = await Promise.resolve().then(() => read(`${base}/${name}`, { encoding: 'utf8' })).catch(() => null)
    if (typeof text !== 'string') continue
    let parsed = null
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = null
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    records.push(parsed)
  }
  return records
}

export const create_writer = (
  { base, name, intervalMs = 1000, now = Date.now, write = write_snapshot, remove_file = remove_snapshot, build } = {},
) => {
  let last_at = now()
  let writing = false
  const flush = async (at = now()) => {
    if (writing || typeof build !== 'function') return false
    writing = true
    last_at = at
    try {
      return await write(base, name, build(at))
    } catch {
      return false
    } finally {
      writing = false
    }
  }
  const maybe = (at = now()) => {
    if (at - last_at < intervalMs) return null
    last_at = at
    return flush(at)
  }
  const close = async (at = now()) => {
    await flush(at)
    return remove_file(base, name)
  }
  return { maybe, flush, close }
}
