import { mkdir, readFile, remove, rename, writeFile } from 'rt:io'
const BEAT_MS = 2000, STALE_MS = 8000
const the_null = () => null, the_true = () => true, the_false = () => false, the_noop = () => {}
const beat_path = (path) => `${path}.beat`, temp_path = (path) => `${path}.tmp`
const dirname = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const verb_of = (text) => String(text ?? '').trim().split(' ').pop()
const read_text = (read, path) => read(path, { encoding: 'utf8' }).catch(the_null)
export const send_command = async (path, command, { now = Date.now, read = readFile, write = writeFile, move = rename } = {}) => { const beat = Number(String((await read_text(read, beat_path(path))) ?? '').trim())
  if (!Number.isFinite(beat) || beat <= 0 || now() - beat > STALE_MS) return false; const temp = temp_path(path)
  if ((await write(temp, `${now()} ${command}\n`).then(the_true, the_false)) === false) return false
  return move(temp, path).then(the_true, the_false) }; export const open_control = async ( path, { now = Date.now, read = readFile, write = writeFile, remove: unlink = remove, make = mkdir } = {}, ) => { await make(dirname(path)).catch(the_noop)
  let last = await read_text(read, path), beat_at = 0; const beat = async () => { if (now() - beat_at < BEAT_MS) return
    beat_at = now()
    await write(beat_path(path), `${beat_at}\n`).catch(the_noop)
  }; const take = async () => { await beat(); const text = await read_text(read, path)
    if (text === null || text === '' || text === last) return null; last = text; return verb_of(text) }
  const close = async () => { await unlink(path).catch(the_noop); await unlink(beat_path(path)).catch(the_noop)
    await unlink(temp_path(path)).catch(the_noop) }; return { read: take, close } }
