import { label_of } from './format.js'
import { prop_value } from './model.js'
import { read_platform_profile } from './sysfs.js'

export const PROFILES_SERVICE = 'net.hadess.PowerProfiles'
export const PROFILES_PATH = '/net/hadess/PowerProfiles'
export const PROFILES_IFACE = 'net.hadess.PowerProfiles'
export const PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties'

const PROFILE_KEY = 'profile'
const ACTIVE_KEY = 'ActiveProfile'
const LIST_KEY = 'Profiles'
const PROFILE_LABELS = Object.freeze({
  'power-saver': 'Power saver',
  balanced: 'Balanced',
  performance: 'Performance',
})

const the_error = (error) => error
const text = (value) => String(value ?? '').trim()

const profile_label = (id) => PROFILE_LABELS[id] ?? label_of(id)

const profile_of = (entry) => {
  const id = text(prop_value(entry, PROFILE_KEY))
  return id === '' ? null : { id, label: profile_label(id) }
}

const profiles_of = (value) =>
  Array.isArray(value) ? value.map(profile_of).filter((profile) => profile !== null) : []

const unavailable = () => ({ available: false, source: 'none', active: '', profiles: [], readonly: true })

const from_props = (props) => ({
  available: true,
  source: 'daemon',
  active: text(prop_value(props, ACTIVE_KEY)),
  profiles: profiles_of(prop_value(props, LIST_KEY)),
  readonly: false,
})

const words = (value) => String(value ?? '').split(/\s+/).filter((word) => word !== '')

const from_sysfs = (fallback) => {
  const ids = fallback.choices.length > 0 ? fallback.choices : words(fallback.current)
  return {
    available: true,
    source: 'sysfs',
    active: text(fallback.current),
    profiles: ids.map((id) => ({ id, label: profile_label(id) })),
    readonly: true,
  }
}

const has_props = (props) => (props instanceof Map ? props.size > 0 : Object.keys(props ?? {}).length > 0)

const read_daemon = async (bus) => {
  if (bus === null) return null
  const props = await bus
    .get_all_properties({ destination: PROFILES_SERVICE, path: PROFILES_PATH, interface: PROFILES_IFACE })
    .catch(the_error)
  return props instanceof Error ? null : props
}

export const read_profiles = async (bus, options = {}) => {
  const props = await read_daemon(bus)
  if (has_props(props)) return from_props(props)
  const read_fallback = options.read_fallback ?? read_platform_profile
  const fallback = await Promise.resolve().then(() => read_fallback()).catch(the_error)
  return fallback instanceof Error || fallback === null ? unavailable() : from_sysfs(fallback)
}

export const set_profile = async (bus, id, profiles) => {
  if (profiles === null || profiles.source !== 'daemon') return new Error('power profiles are read-only')
  if (!profiles.profiles.some((profile) => profile.id === id)) return new Error(`unknown profile: ${id}`)
  if (bus === null) return new Error('power profiles unavailable')
  const reply = await bus
    .set_property({
      destination: PROFILES_SERVICE,
      path: PROFILES_PATH,
      interface: PROFILES_IFACE,
      name: ACTIVE_KEY,
      signature: 's',
      value: id,
    })
    .catch(the_error)
  return reply instanceof Error ? reply : null
}

export const watch_profiles = (bus, handler) =>
  bus.on(
    { type: 'signal', path: PROFILES_PATH, interface: PROPERTIES_IFACE, member: 'PropertiesChanged' },
    handler,
  )
