// desktop — find application entries under the XDG data dirs, apply the
// precedence the spec requires and turn them into object records. The parsing
// is desktop-entry.js; this file owns paths, scanning and the payload.

import { env, readDir, readFile } from 'rt:io'
import { create_object } from '../model.js'
import { entries_of, is_dir, name_of } from './entries.js'
import { desktop_entry, parse_desktop, split_exec, visible_in } from './desktop-entry.js'

const MAX_DEPTH = 3
const the_null = () => null
const the_empty = () => []

const as_list = (path) => Promise.resolve().then(() => readDir(path)).catch(the_empty)
const as_text = (path) => readFile(path, { encoding: 'utf8' }).catch(the_null)

export const data_dirs = (read_env = env) => {
  const home = read_env('HOME') ?? '/'
  const own = read_env('XDG_DATA_HOME') ?? `${home}/.local/share`
  const system = String(read_env('XDG_DATA_DIRS') ?? '/usr/local/share:/usr/share')
    .split(':')
    .filter((dir) => dir !== '')
  return [own, ...system]
}

export const application_dirs = (read_env = env) => data_dirs(read_env).map((dir) => `${dir}/applications`)

export const session_locale = (read_env = env) =>
  read_env('LC_ALL') || read_env('LC_MESSAGES') || read_env('LANG') || ''

const descend = (name) => !name.startsWith('.')

const walk = async (dir, depth) => {
  const found = []
  for (const entry of entries_of(await as_list(dir))) {
    const name = name_of(entry)
    if (name === '' || name.startsWith('.')) continue
    if (is_dir(entry) || (typeof entry === 'string' && !name.includes('.'))) {
      if (depth > 0) {
        const nested = await walk(`${dir}/${name}`, depth - 1)
        found.push(...nested.map((inner) => `${name}/${inner}`))
      }
      continue
    }
    if (descend(name) && name.endsWith('.desktop')) found.push(name)
  }
  return found
}

export const desktop_id = (name) => String(name).replace(/\//g, '-')

export const to_object = (entry) =>
  create_object({
    id: `app:${entry.id}`,
    type: 'application',
    label: entry.name,
    detail: entry.genericName || entry.comment,
    icon: entry.icon,
    keywords: [...entry.keywords, ...entry.categories, entry.genericName],
    source: 'desktop',
    payload: Object.freeze({
      path: entry.path,
      exec: entry.exec,
      argv: Object.freeze(split_exec(entry.exec)),
      terminal: entry.terminal,
      workingDir: entry.workingDir,
      tryExec: entry.tryExec,
      actions: entry.actions,
    }),
  })

export const scan_desktop = async ({
  dirs = application_dirs(),
  read = as_text,
  list = walk,
  locale = session_locale(),
  current = null,
} = {}) => {
  const chosen = new Map()
  for (const dir of dirs) {
    for (const name of await list(dir, MAX_DEPTH)) {
      const id = desktop_id(name)
      if (!chosen.has(id)) chosen.set(id, `${dir}/${name}`)
    }
  }
  const objects = []
  for (const [id, path] of chosen) {
    const text = await read(path)
    if (text === null) continue
    const entry = desktop_entry(parse_desktop(text), { id, path, locale })
    if (entry === null || entry.hidden || entry.noDisplay || !visible_in(entry, current)) continue
    const object = to_object(entry)
    if (object !== null) objects.push(object)
  }
  return objects
}
