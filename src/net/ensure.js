import { env, readFile } from 'rt:io'
import { noop, the_error, the_null } from '../async.js'
import { sleep_ms } from '../dbus/socket.js'
import {
  ACTIVE_IFACE,
  activate_connection,
  DEVICE_IFACE,
  get_settings,
  list_connections,
  NM,
  NM_IFACE,
  NM_PATH,
  PROPERTIES,
  read_properties,
  ROOT,
  SETTINGS_CONN_IFACE,
  update_settings,
} from '../tray/net/backend.js'
import { unwrap_variant as unwrap } from '../tray/value.js'
import {
  candidate_profiles,
  clear_permissions,
  merge_secrets,
  parse_connection,
  permission_allowed,
  store_psk,
  WIFI_SECURITY,
} from './profiles.js'
import { create_secret_agent } from './secret-agent.js'
import { open_system_bus } from './system-bus.js'
const ACTIVATING = 1
const ACTIVATED = 2
const DEACTIVATED = 4
const WIRED_DEVICE = 1
const WIFI_DEVICE = 2
const UNAVAILABLE = 20
const DEFAULT_ACTIVATION_TIMEOUT_MS = 10_000
const DEFAULT_POLL_MS = 100
const text = (value) => String(value ?? '')
const message_of = (error) => (error instanceof Error ? error.message : text(error ?? 'unknown error'))
const failure = (status, error = null) => ({
  ok: false,
  status,
  active: null,
  profile: null,
  attempted: [],
  skipped: [],
  errors: error === null ? [] : [{ message: message_of(error) }],
})
const profile_summary = (profile) => ({
  path: profile.path,
  id: profile.id,
  uuid: profile.uuid,
  type: profile.type,
})
const uid_of = (status) => {
  const match = status === null ? null : /^Uid:\s*(\d+)/m.exec(status)
  return match === null ? null : Number(match[1])
}
const passwd_name = (passwd, uid) => {
  if (passwd === null || uid === null) return null
  const line = passwd.split('\n').find((entry) => entry.split(':')[2] === String(uid))
  return line === undefined ? null : line.split(':')[0]
}
export const current_identity = async (read = readFile, read_env = env) => {
  const status = await read('/proc/self/status', { encoding: 'utf8' }).catch(the_null)
  const uid = uid_of(status)
  const named = read_env('USER') || read_env('LOGNAME')
  if (named !== null && named !== '') return { uid, user: named }
  const passwd = await read('/etc/passwd', { encoding: 'utf8' }).catch(the_null)
  return { uid, user: passwd_name(passwd, uid) }
}
const open_bus = async (config) => {
  if (config.bus !== null && config.bus !== undefined) return { bus: config.bus, owned: false }
  const opened = await Promise.resolve().then(() => config.connect_bus()).catch(the_error)
  return opened instanceof Error ? opened : { bus: opened, owned: true }
}
const link_type = (type) => type === '802-11-wireless' || type === '802-3-ethernet' || type === 'ethernet'
const active_link = async (bus, manager) => {
  const paths = manager instanceof Map && Array.isArray(manager.get('ActiveConnections'))
    ? manager.get('ActiveConnections')
    : []
  const rows = await Promise.all(paths.map(async (path) => {
    const properties = await read_properties(bus, path, ACTIVE_IFACE)
    if (properties instanceof Error) return { path, state: null, type: '' }
    return {
      path,
      state: Number(properties.get('State')),
      type: text(properties.get('Type')),
      connection: typeof properties.get('Connection') === 'string' ? properties.get('Connection') : null,
    }
  }))
  return rows.find((row) => (row.state === ACTIVATED || row.state === ACTIVATING) && link_type(row.type)) ?? null
}
const secrets_from_reply = (reply) => {
  if (reply instanceof Error) return null
  const settings = Array.isArray(reply) ? reply[0] : reply
  return settings instanceof Map ? settings : null
}
const settings_with_secrets = async (bus, profile) => {
  if (!profile.is_wifi) return profile.raw
  if (profile.psk !== '') return store_psk(profile.raw, profile.psk)
  const reply = await get_secrets(bus, profile.path, WIFI_SECURITY)
  return merge_secrets(profile.raw, secrets_from_reply(reply))
}
const stabilize_active = async (bus, link) => {
  if (link.connection === null || link.connection === '/' || link.connection === '') {
    return { changed: false, reason: 'no-profile' }
  }
  const settings = await get_settings(bus, link.connection)
  if (settings instanceof Error) return { changed: false, reason: message_of(settings) }
  const profile = parse_connection(link.connection, settings)
  if (profile === null) return { changed: false, reason: 'no-profile' }
  if (profile.permissions.length === 0) return { changed: false, reason: 'open' }
  const merged = await settings_with_secrets(bus, profile)
  const updated = await update_settings(bus, profile.path, clear_permissions(merged))
  if (updated instanceof Error) return { changed: false, reason: message_of(updated) }
  return { changed: true, profile: profile_summary(profile), permissions: profile.permissions }
}
const read_profiles = async (bus) => {
  const paths = await list_connections(bus)
  if (paths instanceof Error) return paths
  const entries = await Promise.all((Array.isArray(paths) ? paths : []).map(async (path) => {
    const settings = await get_settings(bus, path)
    return settings instanceof Error ? null : parse_connection(path, settings)
  }))
  return entries.filter((profile) => profile !== null)
}
const read_devices = async (bus, manager) => {
  const paths = manager instanceof Map && Array.isArray(manager.get('Devices')) ? manager.get('Devices') : []
  const entries = await Promise.all(paths.map(async (path) => {
    const properties = await read_properties(bus, path, DEVICE_IFACE)
    if (properties instanceof Error) return null
    return {
      path,
      type: Number(properties.get('DeviceType')),
      state: Number(properties.get('State') ?? 0),
    }
  }))
  return entries.filter((device) => device !== null)
}
const device_type_of = (profile) => (profile.is_wired ? WIRED_DEVICE : WIFI_DEVICE)
const device_for = (devices, profile) => {
  const matching = devices.filter((device) => device.type === device_type_of(profile))
  return matching.find((device) => device.state !== UNAVAILABLE) ?? matching[0] ?? null
}
const get_secrets = (bus, path, setting) =>
  Promise.resolve().then(() => bus.call({
    destination: NM,
    path,
    interface: SETTINGS_CONN_IFACE,
    member: 'GetSecrets',
    signature: 's',
    body: [setting],
  })).catch(the_error)
const psk_from_secrets = (reply, setting) => {
  if (reply instanceof Error) return null
  const settings = Array.isArray(reply) ? reply[0] : reply
  const security = settings instanceof Map ? settings.get(setting) : settings?.[setting]
  const psk = unwrap(security instanceof Map ? security.get('psk') : security?.psk)
  return typeof psk === 'string' && psk !== '' ? psk : null
}
const resolve_psk = async (bus, profile) => {
  if (profile.psk !== '') return profile.psk
  const reply = await get_secrets(bus, profile.path, WIFI_SECURITY)
  return psk_from_secrets(reply, WIFI_SECURITY)
}
const remember_psk = async (bus, profile, psk) => {
  const updated = await update_settings(bus, profile.path, store_psk(profile.raw, psk))
  return !(updated instanceof Error)
}
const prepare_secret = async (bus, profile) => {
  if (!profile.agent_owned_psk) return { kind: 'none', psk: null }
  const psk = await resolve_psk(bus, profile)
  if (psk === null) return { kind: 'unresolved', psk: null }
  const stored = await remember_psk(bus, profile, psk)
  return { kind: stored ? 'stored' : 'agent', psk }
}
const state_from_reply = (reply) => {
  if (reply instanceof Error) return reply
  const value = Array.isArray(reply) ? reply[0] : reply
  const state = Number(unwrap(value))
  return Number.isFinite(state) ? state : null
}
const read_active_state = (bus, path) =>
  Promise.resolve().then(() => bus.call({
    destination: NM,
    path,
    interface: PROPERTIES,
    member: 'Get',
    signature: 'ss',
    body: [ACTIVE_IFACE, 'State'],
  })).catch(the_error).then(state_from_reply)
const wait_activation = async (bus, path, config) => {
  if (config.activation_timeout_ms <= 0) return { settled: true, state: null }
  const deadline = config.now() + config.activation_timeout_ms
  for (;;) {
    const state = await read_active_state(bus, path)
    if (state instanceof Error) return { settled: false, state: null, error: state }
    if (state === ACTIVATED || state === DEACTIVATED) return { settled: true, state }
    if (config.now() >= deadline) return { settled: false, state, timeout: true }
    await config.sleep(config.poll_ms)
  }
}
const activate_and_wait = async (bus, profile, device, config) => {
  const active = await activate_connection(bus, profile.path, device.path, ROOT)
  if (active instanceof Error) return { ok: false, error: active }
  const path = typeof active === 'string' && active !== '' ? active : null
  const waited = path === null ? null : await wait_activation(bus, path, config)
  return { ok: true, active: path, wait: waited }
}
const activate_with_agent = async (bus, profile, device, config, psk) => {
  const agent = create_secret_agent({ bus, psk })
  const started = await agent.start()
  if (started instanceof Error) return { ok: false, error: started }
  const result = await activate_and_wait(bus, profile, device, config)
  await agent.stop().catch(noop)
  return result
}
const activate_candidate = async (bus, profile, device, config) => {
  const secret = await prepare_secret(bus, profile)
  const result = secret.kind === 'agent'
    ? await activate_with_agent(bus, profile, device, config, secret.psk)
    : await activate_and_wait(bus, profile, device, config)
  return { ...result, secret: secret.kind }
}
const ensure_on_bus = async (bus, identity, config) => {
  const manager = await read_properties(bus, NM_PATH, NM_IFACE)
  if (manager instanceof Error) return failure('unavailable', manager)
  const link = await active_link(bus, manager)
  if (link !== null) {
    const stabilized = await stabilize_active(bus, link)
    return { ...failure('already-active'), ok: true, active: link.path, stabilized }
  }
  const profiles = await read_profiles(bus)
  if (profiles instanceof Error) return failure('failed', profiles)
  const devices = await read_devices(bus, manager)
  const candidates = candidate_profiles(profiles)
  const skipped = []
  const errors = []
  const attempted = []
  for (const profile of candidates) {
    if (!permission_allowed(profile.permissions, identity)) {
      skipped.push({ path: profile.path, id: profile.id, reason: 'permission' })
      continue
    }
    const device = device_for(devices, profile)
    if (device === null) {
      skipped.push({ path: profile.path, id: profile.id, reason: 'no-device' })
      continue
    }
    attempted.push({ path: profile.path, id: profile.id })
    const outcome = await activate_candidate(bus, profile, device, config)
    if (outcome.ok) {
      return {
        ok: true,
        status: 'activated',
        active: outcome.active,
        profile: profile_summary(profile),
        secret: outcome.secret,
        wait: outcome.wait ?? null,
        attempted,
        skipped,
        errors,
      }
    }
    errors.push({ path: profile.path, id: profile.id, message: message_of(outcome.error) })
  }
  return {
    ok: false,
    status: candidates.length === 0 ? 'no-profile' : 'failed',
    active: null,
    profile: null,
    attempted,
    skipped,
    errors,
  }
}
const run = async (config) => {
  const identity = config.identity ?? await current_identity(config.read, config.read_env)
  const opened = await open_bus(config)
  if (opened instanceof Error) return failure('unavailable', opened)
  try {
    return await ensure_on_bus(opened.bus, identity, config)
  } finally {
    if (opened.owned && typeof opened.bus.close === 'function') {
      await Promise.resolve().then(() => opened.bus.close()).catch(noop)
    }
  }
}
export const ensure_network = (options = {}) => {
  const config = {
    bus: null,
    connect_bus: open_system_bus,
    identity: null,
    read: readFile,
    read_env: env,
    activation_timeout_ms: DEFAULT_ACTIVATION_TIMEOUT_MS,
    poll_ms: DEFAULT_POLL_MS,
    now: Date.now,
    sleep: sleep_ms,
    ...options,
  }
  return Promise.resolve().then(() => run(config)).catch((error) => failure('error', error))
}
