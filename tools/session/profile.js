import { mkdir, readDir, readFile, stat, writeFile } from 'rt:io'
import { as_empty_array, as_false, as_true, attempt, the_null } from '../../src/async.js'
export const DEFAULT_SESSION = 'dominux'
export const BUILTIN = Object.freeze({
  dominux: {
    name: 'dominux',
    label: 'dominux (i3)',
    description: 'i3, the dominux theme, the bundled launcher and terminal, and the full session bus.',
    wm: 'i3',
    theme: 'dominux',
    bar: true,
    components: ['wm', 'launcher', 'terminal', 'dbus', 'sound', 'portal', 'secrets', 'wallpaper'],
    apps: [],
    env: {},
    services: {},
  },
  minimal: {
    name: 'minimal',
    label: 'minimal',
    description: 'i3 and a terminal. No session bus, no sound server; nested sessions inherit the host ones.',
    wm: 'i3',
    theme: 'dominux',
    bar: true,
    components: ['wm', 'terminal', 'wallpaper'],
    apps: [],
    env: {},
    services: {},
  },
  bare: {
    name: 'bare',
    label: 'bare server',
    description: 'The X server alone. Useful for probes, screenshots and hand-driven clients.',
    wm: 'none',
    theme: 'dominux',
    bar: false,
    components: ['wallpaper'],
    apps: [],
    env: {},
    services: {},
  },
})
export const profile_names = () => Object.keys(BUILTIN)
const normalize_services = (value) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out = {}
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw === 'string' && raw !== '') out[key] = raw
    else if (raw === false) out[key] = 'off'
  }
  return out
}
const string_list = (value) => (Array.isArray(value) ? value.map(String) : [])
const profile_env = (base) => (typeof base.env === 'object' && base.env !== null ? { ...base.env } : {})
export const normalize_profile = (value, name = DEFAULT_SESSION) => {
  const base = { ...(BUILTIN[name] ?? BUILTIN[DEFAULT_SESSION]), ...(value ?? {}) }
  return {
    name: String(base.name ?? name),
    label: String(base.label ?? base.name ?? name),
    description: String(base.description ?? ''),
    wm: String(base.wm ?? 'i3'),
    theme: String(base.theme ?? 'dominux'),
    bar: base.bar !== false,
    components: [...new Set(string_list(base.components))],
    apps: string_list(base.apps),
    env: profile_env(base),
    services: normalize_services(base.services),
  }
}
export const session_dir = (config_dir) => `${config_dir}/sessions`
export const session_path = (config_dir, name) => `${session_dir(config_dir)}/${name}.json`
const exists = (path) => Promise.resolve().then(() => stat(path)).then(as_true, as_false)
const list_dir = (path) => Promise.resolve().then(() => readDir(path)).catch(as_empty_array)
const parse_json = (text) => attempt(() => JSON.parse(text))
export const read_profile = async (config_dir, name) => {
  const text = await readFile(session_path(config_dir, name), { encoding: 'utf8' }).catch(the_null)
  if (text !== null) {
    const parsed = await parse_json(text)
    if (parsed instanceof Error) {
      throw new Error(`${session_path(config_dir, name)} is not valid JSON: ${parsed.message}`)
    }
    return normalize_profile(parsed, name)
  }
  if (BUILTIN[name] === undefined) throw new Error(`unknown session profile: ${name}`)
  return normalize_profile(null, name)
}
const write_default_profile = async (config_dir, name, profile) => {
  const path = session_path(config_dir, name)
  if (!await exists(path)) await writeFile(path, JSON.stringify(profile, null, 2) + '\n')
}
export const ensure_profiles = async (config_dir) => {
  await mkdir(session_dir(config_dir))
  for (const [name, profile] of Object.entries(BUILTIN)) {
    await write_default_profile(config_dir, name, profile)
  }
}
const profile_names_in = async (config_dir) => {
  const names = new Set(profile_names())
  const entries = await list_dir(session_dir(config_dir))
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      if (entry.name.endsWith('.json')) names.add(entry.name.slice(0, -'.json'.length))
    }
  }
  return [...names].sort()
}
export const list_profiles = async (config_dir) => {
  const names = await profile_names_in(config_dir)
  const profiles = []
  for (const name of names) profiles.push(await read_profile(config_dir, name))
  return profiles
}
