// walk — the shared, bounded, cooperative filesystem walk behind the `files`
// and `media` catalogs. It yields to the event loop between directories and
// every few hundred entries, so a big Pictures folder never stalls a keystroke.

import { env, readFile, readDir, stat } from 'rt:io'
import { entries_of, name_of } from './entries.js'

const USER_NAMES = Object.freeze(['Desktop', 'Documents', 'Downloads', 'Music', 'Pictures', 'Videos'])
const USER_KEYS = Object.freeze({
  DESKTOP: 'Desktop',
  DOCUMENTS: 'Documents',
  DOWNLOAD: 'Downloads',
  MUSIC: 'Music',
  PICTURES: 'Pictures',
  VIDEOS: 'Videos',
})
const USER_LINE = /^\s*XDG_([A-Z]+)_DIR\s*=\s*"?([^"]*)"?\s*$/
const YIELD_EVERY = 256
const the_null = () => null
const the_empty = () => []

const SKIP_DIRS = Object.freeze(new Set(['.git', 'node_modules', '__pycache__']))

const as_list = (path) => Promise.resolve().then(() => readDir(path)).catch(the_empty)
const as_stat = (path) => stat(path).catch(the_null)
const as_text = (path) => readFile(path, { encoding: 'utf8' }).catch(the_null)

export const user_dirs_path = (read_env = env) => `${read_env('HOME') ?? '/'}/.config/user-dirs.dirs`

const expand = (value, home) =>
  String(value)
    .replace(/^\$HOME(?=\/|$)/, home)
    .replace(/^~(?=\/|$)/, home)

export const parse_user_dirs = (text, home = '/') => {
  const found = new Map()
  for (const line of String(text ?? '').split('\n')) {
    const match = USER_LINE.exec(line)
    if (match === null) continue
    const name = USER_KEYS[match[1]]
    if (name === undefined) continue
    found.set(name, expand(match[2], home))
  }
  return Object.freeze(USER_NAMES.map((name) => found.get(name) ?? `${home}/${name}`))
}

export const read_user_dirs = async ({ path = user_dirs_path(), read = as_text, home = '/' } = {}) => {
  const text = await read(path).catch(the_null)
  return parse_user_dirs(text, home)
}

const kind_of = (entry) => {
  if (typeof entry === 'string') return 'file'
  if (entry?.kind === 'dir') return 'dir'
  if (entry?.kind === 'file') return 'file'
  return 'other'
}

const path_of = (entry, dir, name) => String(entry?.path ?? `${dir}/${name}`)

const resolved_kind = async (kind, path, inspect) => {
  if (kind === 'dir') return { kind, info: null }
  const info = await inspect(path).catch(the_null)
  if (kind === 'file') return { kind, info }
  if (info?.is_dir === true) return { kind: 'dir', info }
  if (info?.is_file === true) return { kind: 'file', info }
  return { kind: 'other', info }
}

const as_list_of = (list, dir) => Promise.resolve().then(() => list(dir)).catch(the_empty)

const descend = async (dir, depth, state) => {
  const listed = entries_of(await as_list_of(state.list, dir))
  for (const entry of listed) {
    if (state.left <= 0) return
    const name = name_of(entry)
    if (name === '' || name.startsWith('.') || SKIP_DIRS.has(name)) continue
    const path = path_of(entry, dir, name)
    state.left -= 1
    state.count += 1
    const resolved = await resolved_kind(kind_of(entry), path, state.inspect)
    if (resolved.kind === 'other') continue
    state.entries.push({
      path,
      name,
      kind: resolved.kind,
      size: Number(resolved.info?.size) || 0,
    })
    if (resolved.kind === 'dir' && depth > 0) await descend(path, depth - 1, state)
    if (state.count % state.yieldEvery === 0) await Promise.resolve()
  }
  await Promise.resolve()
}

export const walk_roots = async ({
  roots = [],
  depth = 4,
  limit = 4000,
  list = as_list,
  inspect = as_stat,
  yieldEvery = YIELD_EVERY,
} = {}) => {
  const entries = []
  for (const root of roots) {
    const state = { left: limit, count: 0, entries, list, inspect, yieldEvery }
    await descend(String(root), depth, state)
  }
  return entries
}
