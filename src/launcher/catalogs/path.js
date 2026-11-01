// path — the executables on $PATH, plus the user's own bin directories. Names
// are deduped in search order, so the first executable on the path wins.

import { env, readDir, stat } from 'rt:io'
import { create_object } from '../model.js'
import { entries_of, name_of } from './entries.js'

const EXECUTABLE = 0o111
const NAME = /^[A-Za-z0-9][A-Za-z0-9._+:-]*$/
const the_empty = () => []
const the_null = () => null

const as_list = (path) => Promise.resolve().then(() => readDir(path)).catch(the_empty)
const as_stat = (path) => stat(path).catch(the_null)

export const search_dirs = (read_env = env) => {
  const home = read_env('HOME') ?? '/'
  const from_path = String(read_env('PATH') ?? '/usr/local/bin:/usr/bin:/bin')
    .split(':')
    .filter((dir) => dir !== '')
  return [...from_path, `${home}/.local/bin`, `${home}/bin`]
}

export const is_executable = (info) =>
  info !== null && info !== undefined && info.is_file === true && (Number(info.mode) & EXECUTABLE) !== 0

export const scan_path = async ({ dirs = search_dirs(), list = as_list, inspect = as_stat } = {}) => {
  const seen = new Set()
  const objects = []
  for (const dir of dirs) {
    for (const entry of entries_of(await list(dir))) {
      const name = name_of(entry)
      if (seen.has(name) || !NAME.test(name)) continue
      const path = `${dir}/${name}`
      if (!is_executable(await inspect(path))) continue
      seen.add(name)
      const object = create_object({
        id: `cmd:${name}`,
        type: 'command',
        label: name,
        detail: dir,
        source: 'path',
        payload: Object.freeze({ path, name }),
      })
      if (object !== null) objects.push(object)
    }
  }
  return objects
}
