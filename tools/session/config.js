import { mkdir, readFile, writeFile } from 'rt:io'
import { CONFIG_DIR, STATE_DIR } from '../cli/paths.js'
import { flag_set } from '../cli/layout.js'
import { DEFAULT_SESSION, read_profile } from '../session/profile.js'
import { DEFAULT_CONFIG as DEFAULT_BAR_CONFIG } from '../../src/bar/config.js'
import { exists } from '../session/display-lock.js'
import { attempt, the_null } from '../../src/async.js'
const CONFIG = `${CONFIG_DIR}/session.json`
const BAR_CONFIG = `${CONFIG_DIR}/bar.json`
const DBUS_CHOICES = Object.freeze(['builtin', 'external'])
const PREFERENCES = ['inherit', 'builtin', 'system', 'bundle']
const DEFAULTS = Object.freeze({
  display: 1,
  noauth: true,
  nested: false,
  headless: false,
  refresh: null,
  dpi: null,
  session: DEFAULT_SESSION,
  wm: null,
  apps: null,
  serverArgs: [],
})
const parse_json = (text) => attempt(() => JSON.parse(text))
export const load_config = async () => {
  const text = await readFile(CONFIG, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return { ...DEFAULTS }
  const parsed = await parse_json(text)
  if (parsed instanceof Error) throw new Error(`${CONFIG} is not valid JSON: ${parsed.message}`)
  return { ...DEFAULTS, ...parsed }
}
export const ensure_config = async (config, flags) => {
  if (flags.dryRun) return
  await mkdir(CONFIG_DIR)
  await mkdir(STATE_DIR)
  if (!await exists(CONFIG)) await writeFile(CONFIG, JSON.stringify(config, null, 2) + '\n')
}
const profile_name_of = (config, flags) =>
  flags.session !== undefined ? String(flags.session) : String(config.session ?? DEFAULT_SESSION)
const profile_explicit = (config, flags) =>
  flags.session !== undefined || (config.session !== undefined && config.session !== DEFAULT_SESSION)
const apply_overrides = (profile, config, flags) => {
  const explicit = profile_explicit(config, flags)
  if (flags.wm !== undefined) profile.wm = String(flags.wm)
  else if (!explicit && typeof config.wm === 'string' && config.wm !== '') profile.wm = config.wm
  if (flags.apps !== undefined) profile.apps = String(flags.apps).split(',').map((app) => app.trim()).filter(Boolean)
  else if (!explicit && Array.isArray(config.apps)) profile.apps = config.apps.map(String)
  return profile
}
export const profile_for = async (config, flags) => {
  const profile = await read_profile(CONFIG_DIR, profile_name_of(config, flags))
  return apply_overrides(profile, config, flags)
}
export const preference = (flags) => PREFERENCES.find((choice) => flag_set(flags, choice)) ?? null
export const dbus_flag_choice = (flags) => {
  if (flags?.dbus === undefined || flags?.dbus === null || flags?.dbus === '') return null
  const value = String(flags.dbus)
  if (!DBUS_CHOICES.includes(value)) {
    return new Error(`invalid --dbus value ${JSON.stringify(value)}; use builtin or external`)
  }
  return value
}
export const flag_service_choices = (flags) => {
  const choice = dbus_flag_choice(flags)
  if (choice instanceof Error) return choice
  if (choice === null) return {}
  return { dbus: choice === 'external' ? 'system' : choice }
}
export const ensure_bar_config = async () => {
  if (await exists(BAR_CONFIG)) return
  await writeFile(BAR_CONFIG, JSON.stringify(DEFAULT_BAR_CONFIG, null, 2) + '\n')
}
