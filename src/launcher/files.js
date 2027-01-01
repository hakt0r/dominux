import { env, mkdir, readDir, readFile, remove, rename, stat, writeFile } from 'rt:io'
import { name_of } from './catalogs/entries.js'
import { basename } from './catalogs/files.js'
import { as_empty_array, as_false, as_true, the_null } from '../async.js'
const DEFAULT_IO = Object.freeze({ mkdir, readDir, readFile, remove, rename, stat, writeFile })
const dirname = (path) => {
  const text = String(path ?? '').replace(/\/+$/, ''), cut = text.lastIndexOf('/')
  return cut <= 0 ? '/' : text.slice(0, cut)
}
export const join = (dir, name) => (String(dir).endsWith('/') ? `${dir}${name}` : `${dir}/${name}`)
const as_stat = (io, path) => io.stat(path).catch(the_null)
const exists = async (io, path) => (await as_stat(io, path)) !== null
const list_of = (io, dir) => Promise.resolve().then(() => io.readDir(dir)).catch(as_empty_array)
const copy_tree = async (from, to, io) => {
  if (!await io.mkdir(to).then(as_true, as_false)) return false
  for (const entry of await list_of(io, from)) {
    const name = name_of(entry)
    if (name !== '' && !await copy_entry(join(from, name), join(to, name), io)) return false
  }
  return true
}
export const copy_entry = async (from, to, io = DEFAULT_IO) => {
  if (String(from) === '' || String(to) === '') return false
  const info = await as_stat(io, from)
  if (info === null) return false
  if (info.is_dir === true) return copy_tree(from, to, io)
  const bytes = await io.readFile(from).catch(the_null)
  return bytes === null ? false : io.writeFile(to, bytes).then(as_true, as_false)
}
export const move_entry = async (from, to, io = DEFAULT_IO) => {
  if (await io.rename(from, to).then(as_true, as_false)) return true
  return await copy_entry(from, to, io) ? io.remove(from, { recursive: true }).then(as_true, as_false) : false
}
export const duplicate_entry = (path, io = DEFAULT_IO) => copy_entry(path, `${path} copy`, io)
const valid_name = (name) => {
  const text = String(name ?? '').trim()
  return text !== '' && text !== '.' && text !== '..' && !text.includes('/')
}
export const rename_entry = (path, name, io = DEFAULT_IO) =>
  String(path) === '' || !valid_name(name)
    ? Promise.resolve(false)
    : io.rename(path, join(dirname(path), String(name).trim())).then(as_true, as_false)
const data_home = (read_env = env) => read_env('XDG_DATA_HOME') || `${read_env('HOME') ?? '/'}/.local/share`
const pad = (value) => String(value).padStart(2, '0')
const deletion_date = (now = Date.now) => {
  const date = new Date(Number(now()) || 0)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${
    pad(date.getMinutes())
  }:${pad(date.getSeconds())}`
}
const trashinfo = (path, now = Date.now) =>
  `[Trash Info]\nPath=${encodeURIComponent(path).replace(/%2F/g, '/')}\nDeletionDate=${deletion_date(now)}\n`
const unique_path = async (io, path) => {
  if (!await exists(io, path)) return path
  for (let index = 1; index < 1000; index += 1) {
    const next = `${path}.${index}`
    if (!await exists(io, next)) return next
  }
  return path
}
const prepare_dirs = async (io, root) =>
  await io.mkdir(`${root}/files`).then(as_true, as_false) && io.mkdir(`${root}/info`).then(as_true, as_false)
export const trash_entry = async (path, { io = DEFAULT_IO, dataHome = null, now = Date.now } = {}) => {
  if (String(path) === '') return false
  const root = `${dataHome ?? data_home()}/Trash`
  if (!await prepare_dirs(io, root)) return false
  const target = await unique_path(io, `${root}/files/${basename(path)}`)
  if (!await move_entry(path, target, io)) return false
  return io.writeFile(`${root}/info/${basename(target)}.trashinfo`, trashinfo(path, now)).then(as_true, as_false)
}
export const archive_path = (path) => `${path}.tar.zst`
export const archive_argv = (path) => {
  const text = String(path ?? '')
  return ['tar', '--zstd', '-cf', archive_path(text), '-C', dirname(text), basename(text)]
}
