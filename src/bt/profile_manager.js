import { BLUEZ_PATH, PROFILE_MANAGER_IFACE, bluez_error } from './dbus/names.js'
import { as_bool, as_bytes, as_text, as_uint, option_get, option_map } from './dbus/variants.js'
import { normalize_uuid } from './profiles/sdp/uuid.js'
import { validate_object_path } from '../dbus/validate.js'

const the_error = (error) => error
const ROLES = Object.freeze(['client', 'server'])

const method = (input, output, handler) => ({ in: input, out: output, handler })

const invalid_path = (path) =>
  validate_object_path(path) instanceof Error ? bluez_error('InvalidArguments', `invalid profile path ${path}`) : null

const parse_channel = (options) => {
  const raw = option_get(options, 'Channel')
  if (raw === undefined || raw === null) return { channel: null }
  const channel = as_uint(raw, null)
  if (channel === null || channel < 1 || channel > 30) {
    return bluez_error('InvalidArguments', 'Channel must be 1..30')
  }
  return { channel }
}

const parse_psm = (options) => {
  const raw = option_get(options, 'PSM')
  if (raw === undefined || raw === null) return { psm: null }
  const psm = as_uint(raw, null)
  if (psm === null || psm > 0xffff) return bluez_error('InvalidArguments', 'PSM out of range')
  return { psm }
}

const parse_role = (options) => {
  const raw = option_get(options, 'Role')
  if (raw === undefined || raw === null || raw === '') return { role: 'server' }
  return ROLES.includes(raw) ? { role: raw } : bluez_error('InvalidArguments', `unknown profile role ${raw}`)
}

const parse_record = (value) => {
  const bytes = as_bytes(value)
  return typeof value === 'string' ? value : (bytes ?? null)
}

const profile_record = ({ path, uuid, options, sender, now }) => {
  const role = parse_role(options)
  if (role instanceof Error) return role
  const channel = parse_channel(options)
  if (channel instanceof Error) return channel
  const psm = parse_psm(options)
  if (psm instanceof Error) return psm
  return {
    path,
    uuid,
    role: role.role,
    channel: channel.channel,
    psm: psm.psm,
    auto_connect: as_bool(option_get(options, 'AutoConnect'), false),
    requires_authentication: as_bool(option_get(options, 'RequiresAuthentication'), false),
    requires_authorization: as_bool(option_get(options, 'RequiresAuthorization'), false),
    name: as_text(option_get(options, 'Name'), ''),
    service_record: parse_record(option_get(options, 'ServiceRecord')),
    options,
    owner: sender,
    registered_at: now(),
  }
}

export const profile_manager_interface = ({ register_profile, unregister_profile }) => ({
  managed: false,
  properties: {},
  methods: {
    RegisterProfile: method('osa{sv}', '', (message) => {
      const [path, uuid, options] = message.body ?? []
      return register_profile(String(path ?? ''), String(uuid ?? ''), options, message.sender ?? '')
    }),
    UnregisterProfile: method('o', '', (message) => {
      const [path] = message.body ?? []
      return unregister_profile(String(path ?? ''), message.sender ?? '')
    }),
  },
  signals: {},
})

export const create_profile_manager = ({
  path = BLUEZ_PATH,
  server,
  bus = null,
  now = Date.now,
} = {}) => {
  const profiles = new Map()
  let started = false
  let off_disconnect = null

  const register_profile = (profile_path, uuid, options, sender = '') => {
    const invalid = invalid_path(profile_path)
    if (invalid !== null) return invalid
    if (profiles.has(profile_path)) return bluez_error('AlreadyExists', `profile ${profile_path} is already registered`)
    const normalized = normalize_uuid(uuid)
    if (normalized === null) return bluez_error('InvalidArguments', `invalid profile UUID ${uuid}`)
    const record = profile_record({ path: profile_path, uuid: normalized, options: option_map(options), sender, now })
    if (record instanceof Error) return record
    profiles.set(profile_path, record)
    return null
  }

  const unregister_profile = (profile_path) => {
    if (!profiles.has(profile_path)) return bluez_error('DoesNotExist', `unknown profile ${profile_path}`)
    profiles.delete(profile_path)
    return null
  }

  const disconnect = (sender) => {
    for (const [profile_path, record] of [...profiles]) {
      if (record.owner === sender) profiles.delete(profile_path)
    }
    return null
  }

  const profile_for_uuid = (uuid, role = null) => {
    const normalized = normalize_uuid(uuid)
    if (normalized === null) return null
    return [...profiles.values()].find((entry) =>
      entry.uuid === normalized && (role === null || entry.role === role)) ?? null
  }

  const start = () => {
    if (started) return true
    started = true
    server.add_interface(path, PROFILE_MANAGER_IFACE, profile_manager_interface({
      register_profile,
      unregister_profile,
    }))
    off_disconnect = typeof server.on_disconnect === 'function' ? server.on_disconnect(disconnect) : null
    return true
  }

  const stop = () => {
    if (!started) return false
    started = false
    profiles.clear()
    server.remove_interface(path, PROFILE_MANAGER_IFACE)
    if (typeof off_disconnect === 'function') off_disconnect()
    off_disconnect = null
    return true
  }

  start()

  return {
    path,
    bus,
    register_profile,
    unregister_profile,
    profile_for_uuid,
    profiles: () => new Map(profiles),
    stop,
  }
}
