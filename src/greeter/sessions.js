import { readDir, readFile } from 'rt:io'
import { CONFIG_DIR } from '../../tools/cli/paths.js'
import { BUILTIN, normalize_profile, profile_names } from '../../tools/session/profile.js'
import { attempt, the_error, the_null } from '../async.js'
const SYSTEM_CONFIG = '/etc/dominux'
const builtin_sessions = () =>
  profile_names().map((name) => ({
    name,
    label: BUILTIN[name].label,
    description: BUILTIN[name].description,
  }))
const user_config = (user) =>
  typeof user?.home === 'string' && user.home.startsWith('/') ? `${user.home}/.config/dominux` : null
const config_dirs = (users) =>
  [...new Set([SYSTEM_CONFIG, CONFIG_DIR, ...users.map(user_config)].filter((dir) => dir !== null))]
const profile_names_in = async (dir) => {
  const entries = await Promise.resolve().then(() => readDir(`${dir}/sessions`)).catch(the_error)
  if (!Array.isArray(entries)) return []
  return entries
    .map((entry) => entry?.name)
    .filter((name) => typeof name === 'string' && name.endsWith('.json'))
    .map((name) => name.slice(0, -'.json'.length))
}
const read_custom = async (dir, name) => {
  const text = await readFile(`${dir}/sessions/${name}.json`, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return null
  const parsed = await attempt(() => JSON.parse(text))
  if (parsed instanceof Error || parsed === null || typeof parsed !== 'object') return null
  const profile = normalize_profile(parsed, name)
  return { name, label: profile.label, description: profile.description }
}
const collect = async (merged, dir) => {
  for (const name of await profile_names_in(dir)) {
    const profile = await read_custom(dir, name)
    if (profile !== null) merged.set(name, profile)
  }
}
const ordered = (merged) => {
  const builtin = profile_names()
  const extra = [...merged.keys()].filter((name) => !builtin.includes(name)).sort()
  return [...builtin, ...extra].map((name) => merged.get(name)).filter((entry) => entry !== undefined)
}
export const load_sessions = async ({ users = [] } = {}) => {
  const merged = new Map(builtin_sessions().map((entry) => [entry.name, entry]))
  for (const dir of config_dirs(users)) await collect(merged, dir)
  return ordered(merged)
}
