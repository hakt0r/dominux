// profile — an editable session description: which window manager, which
// components and which apps. The built-ins are defaults, not a cage: the first
// session writes them to ~/.config/dominux/sessions/<name>.json and never
// overwrites an existing file.

import { readFile, writeFile, mkdir, readDir, stat } from 'rt:io'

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

export const normalize_profile = (value, name = DEFAULT_SESSION) => {
  const base = { ...(BUILTIN[name] ?? BUILTIN[DEFAULT_SESSION]), ...(value ?? {}) }
  const components = Array.isArray(base.components) ? base.components.map(String) : []
  const apps = Array.isArray(base.apps) ? base.apps.map(String) : []
  return {
    name: String(base.name ?? name),
    label: String(base.label ?? base.name ?? name),
    description: String(base.description ?? ''),
    wm: String(base.wm ?? 'i3'),
    theme: String(base.theme ?? 'dominux'),
    bar: base.bar !== false,
    components: [...new Set(components)],
    apps,
    env: typeof base.env === 'object' && base.env !== null ? { ...base.env } : {},
    services: normalize_services(base.services),
  }
}

export const session_dir = (config_dir) => `${config_dir}/sessions`
export const session_path = (config_dir, name) => `${session_dir(config_dir)}/${name}.json`

const exists = (path) => Promise.resolve().then(() => stat(path)).then(() => true, () => false)
const the_null = () => null
const the_error = (error) => error
const as_empty = () => []
const list_dir = (path) => Promise.resolve().then(() => readDir(path)).catch(as_empty)

export const read_profile = async (config_dir, name) => {
  const text = await readFile(session_path(config_dir, name), { encoding: 'utf8' }).catch(the_null)
  if (text === null) {
    if (BUILTIN[name] === undefined) throw new Error(`unknown session profile: ${name}`)
    return normalize_profile(null, name)
  }
  const parsed = await Promise.resolve().then(() => JSON.parse(text)).catch(the_error)
  if (parsed instanceof Error) throw new Error(`${session_path(config_dir, name)} is not valid JSON: ${parsed.message}`)
  return normalize_profile(parsed, name)
}

export const ensure_profiles = async (config_dir) => {
  await mkdir(session_dir(config_dir))
  for (const [name, profile] of Object.entries(BUILTIN)) {
    const path = session_path(config_dir, name)
    if (await exists(path)) continue
    await writeFile(path, JSON.stringify(profile, null, 2) + '\n')
  }
}

export const list_profiles = async (config_dir) => {
  const names = new Set(profile_names())
  const entries = await list_dir(session_dir(config_dir))
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      if (entry.name.endsWith('.json')) names.add(entry.name.slice(0, -'.json'.length))
    }
  }
  const profiles = []
  for (const name of [...names].sort()) profiles.push(await read_profile(config_dir, name))
  return profiles
}
