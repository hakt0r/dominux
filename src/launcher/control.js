import { fileSignal, mkdir, readFile, remove, rename, writeFile } from 'rt:io'
import { as_false, as_true, noop, the_null } from '../async.js'
const BEAT_MS = 2000, STALE_MS = 8000
const beat_path = (path) => `${path}.beat`, temp_path = (path) => `${path}.tmp`
const dirname = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const verb_of = (text) => String(text ?? '').trim().split(' ').pop()
const read_text = (read, path) => read(path, { encoding: 'utf8' }).catch(the_null)
const open_watch = (watch, path) => {
  if (typeof watch !== 'function') return null
  try {
    return watch(path)
  } catch {
    return null
  }
}
const subscribe_watch = (signal, notify) => {
  if (signal === null || signal === undefined || typeof signal.subscribe !== 'function') return null
  try {
    return signal.subscribe(notify)
  } catch {
    return null
  }
}
export const send_command = async (
  path,
  command,
  { now = Date.now, read = readFile, write = writeFile, move = rename } = {},
) => {
  const beat = Number(String((await read_text(read, beat_path(path))) ?? '').trim())
  if (!Number.isFinite(beat) || beat <= 0 || now() - beat > STALE_MS) return false
  const temp = temp_path(path)
  if ((await write(temp, `${now()} ${command}\n`).then(as_true, as_false)) === false) return false
  return move(temp, path).then(as_true, as_false)
}
export const open_control = async (
  path,
  { now = Date.now, read = readFile, write = writeFile, remove: unlink = remove, make = mkdir, watch } = {},
) => {
  await make(dirname(path)).catch(noop)
  const watch_of = watch === undefined ? (read === readFile && write === writeFile ? fileSignal : null) : watch
  let last = await read_text(read, path), beat_at = 0
  let watcher = null, changed = false, pending = null
  const notify = () => {
    changed = true
    if (pending === null) return
    const finish = pending
    pending = null
    finish(true)
  }
  const arm = () => {
    if (watcher !== null) return
    const signal = open_watch(watch_of, path)
    if (signal === null) {
      watcher = false
      return
    }
    watcher = { signal, off: subscribe_watch(signal, notify) }
  }
  const beat = async () => {
    if (now() - beat_at < BEAT_MS) return
    beat_at = now()
    await write(beat_path(path), `${beat_at}\n`).catch(noop)
  }
  const take = async () => {
    await beat()
    changed = false
    const text = await read_text(read, path)
    if (text === null || text === '' || text === last) return null
    last = text
    return verb_of(text)
  }
  const wait = (ms) => {
    if (changed) {
      changed = false
      return Promise.resolve(true)
    }
    arm()
    if (changed) {
      changed = false
      return Promise.resolve(true)
    }
    const { promise, resolve } = Promise.withResolvers()
    if (watcher === false) {
      setTimeout(() => resolve(false), Math.max(0, ms))
      return promise
    }
    let timer = 0
    const finish = (value) => {
      if (timer !== 0) clearTimeout(timer)
      if (pending === finish) pending = null
      if (value === true) changed = false
      resolve(value)
    }
    pending = finish
    timer = setTimeout(() => finish(false), Math.max(0, ms))
    return promise
  }
  const close = async () => {
    if (pending !== null) {
      const finish = pending
      pending = null
      finish(false)
    }
    if (watcher !== null && watcher !== false) {
      if (typeof watcher.off === 'function') watcher.off()
      if (typeof watcher.signal?.dispose === 'function') watcher.signal.dispose()
    }
    watcher = null
    await unlink(path).catch(noop)
    await unlink(beat_path(path)).catch(noop)
    await unlink(temp_path(path)).catch(noop)
  }
  return { read: take, wait, close }
}
