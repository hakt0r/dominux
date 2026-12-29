import { the_error } from '../../async.js'
import { has_props, text_of as text } from '../value.js'
import { label_of } from './format.js'
import { prop_value } from './model.js'
import { read_platform_profile } from './sysfs.js'
export const PROFILES_SERVICE = 'net.hadess.PowerProfiles'
export const PROFILES_PATH = '/net/hadess/PowerProfiles'
export const PROFILES_IFACE = 'net.hadess.PowerProfiles'
const PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties'
const PROFILE_LABELS = Object.freeze({
  'power-saver': 'Power saver',
  'low-power': 'Low power',
  balanced: 'Balanced',
  performance: 'Performance',
  quiet: 'Quiet',
})
const profile_label = (id) => PROFILE_LABELS[id] ?? label_of(id)
const words = (value) => String(value ?? '').split(/\s+/).filter((word) => word !== '')
const profile_id = (entry) => {
  const named = prop_value(entry, 'Profile')
  const id = named === undefined ? prop_value(entry, 'profile') : named
  return text(id)
}
const profiles_of = (value) =>
  Array.isArray(value)
    ? value.map((entry) => {
      const id = profile_id(entry)
      return id === '' ? null : { id, label: profile_label(id) }
    }).filter((profile) => profile !== null)
    : []
const unavailable = () => ({ available: false, source: 'none', active: '', profiles: [], readonly: true })
const from_props = (props) => ({
  available: true,
  source: 'daemon',
  active: text(prop_value(props, 'ActiveProfile')),
  profiles: profiles_of(prop_value(props, 'Profiles')),
  readonly: false,
})
const from_sysfs = (fallback) => {
  const choices = Array.isArray(fallback.choices) ? fallback.choices : words(fallback.choices)
  const ids = choices.length > 0 ? choices : words(fallback.current)
  return {
    available: true,
    source: 'sysfs',
    active: text(fallback.current),
    profiles: ids.map((id) => ({ id, label: profile_label(id) })),
    readonly: fallback.writable === false,
  }
}
export const read_profiles = async (bus, options = {}) => {
  const props = bus === null
    ? null
    : await bus.get_all_properties({ destination: PROFILES_SERVICE, path: PROFILES_PATH, interface: PROFILES_IFACE })
      .catch(the_error)
  if (!(props instanceof Error) && has_props(props)) return from_props(props)
  const fallback = await Promise.resolve().then(() => (options.read_fallback ?? read_platform_profile)()).catch(
    the_error,
  )
  return fallback instanceof Error || fallback === null ? unavailable() : from_sysfs(fallback)
}
const set_daemon_profile = async (bus, id) => {
  if (bus === null) return new Error('power profiles unavailable')
  const reply = await bus.set_property({
    destination: PROFILES_SERVICE,
    path: PROFILES_PATH,
    interface: PROFILES_IFACE,
    name: 'ActiveProfile',
    signature: 's',
    value: id,
  }).catch(the_error)
  return reply instanceof Error ? reply : null
}
const set_sysfs_profile = async (id, write) => {
  if (typeof write !== 'function') return new Error('power profiles are read-only')
  const outcome = await Promise.resolve().then(() => write(id)).catch(the_error)
  return outcome instanceof Error ? outcome : null
}
export const set_profile = async (bus, id, profiles, options = {}) => {
  if (profiles === null || !profiles.available) return new Error('power profiles unavailable')
  if (!profiles.profiles.some((profile) => profile.id === id)) return new Error(`unknown profile: ${id}`)
  if (profiles.readonly) return new Error('power profiles are read-only')
  if (profiles.source === 'daemon') return set_daemon_profile(bus, id)
  if (profiles.source === 'sysfs') return set_sysfs_profile(id, options.write)
  return new Error('power profiles are read-only')
}
export const watch_profiles = (bus, handler) =>
  bus.on({ type: 'signal', path: PROFILES_PATH, interface: PROPERTIES_IFACE, member: 'PropertiesChanged' }, handler)
