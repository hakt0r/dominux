import { mkdir, readFile, remove, rename, writeFile } from 'rt:io'
import { as_false, as_true, noop, the_null } from '../async.js'
const BEAT_MS = 2000, STALE_MS = 8000
const beat_path = (path) => `${path}.beat`, temp_path = (path) => `${path}.tmp`
const dirname = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const verb_of = (text) => String(text ?? '').trim().split(' ').pop()
const read_text = (read, path) => read(path, { encoding: 'utf8' }).catch(the_null)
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
  { now = Date.now, read = readFile, write = writeFile, remove: unlink = remove, make = mkdir } = {},
) => {
  await make(dirname(path)).catch(noop)
  let last = await read_text(read, path), beat_at = 0
  const beat = async () => {
    if (now() - beat_at < BEAT_MS) return
    beat_at = now()
    await write(beat_path(path), `${beat_at}\n`).catch(noop)
  }
  const take = async () => {
    await beat()
    const text = await read_text(read, path)
    if (text === null || text === '' || text === last) return null
    last = text
    return verb_of(text)
  }
  const close = async () => {
    await unlink(path).catch(noop)
    await unlink(beat_path(path)).catch(noop)
    await unlink(temp_path(path)).catch(noop)
  }
  return { read: take, close }
}
