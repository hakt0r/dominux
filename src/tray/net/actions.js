import {
  activate_connection,
  add_and_activate,
  deactivate_connection,
  delete_connection,
  get_settings,
  request_scan,
  set_wireless_enabled,
  set_wwan_enabled,
  update_settings,
} from './backend.js'
import { is_enterprise } from './security.js'
import {
  build_wifi_settings,
  build_wired_settings,
  family_settings,
  new_uuid,
  patch_autoconnect,
  patch_settings,
} from './settings.js'
import { active_connection, best_access_point, profile_for, wifi_devices, wired_devices } from './status.js'
import { ACTIVATED, ETHERNET, WIFI } from './types.js'

const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const EMPTY = '/'
// AddAndActivateConnection2 accepts only "volatile", "memory" or "disk".
const SESSION_PERSIST = 'volatile'
const SAVED_PERSIST = 'disk'
const BACK = 'nav:back'
const CONNECT = 'wifi:connect'
const FORGET = 'wifi:forget:'
const AUTOCONNECT = 'wifi:autoconnect:'
const PROFILE = 'wifi:profile:'
const ACTIVATE = 'wifi:activate:'
const SAVE = 'wifi:save:'
const AIRPLANE = 'net:airplane:'

const failure = (error) => ({ error: String(error ?? 'network action failed') })
const settled = (value) => (value instanceof Error ? failure(value.message) : { refresh: true })
const bytes = (value) => ENCODER.encode(String(value ?? ''))
const text = (value) => String(value ?? '')

const secret = (fields) => text(fields?.psk)
const TRUTHY = new Set(['true', 'yes', 'on', '1'])
const wants_save = (fields) => fields?.save === true || TRUTHY.has(String(fields?.save ?? '').toLowerCase())

export const dispatch = async (context) => {
  const action = text(context.action)
  if (action === BACK) return { pending: null, selected: null }
  if (action === 'wifi:on') return settled(await set_wireless_enabled(context.bus, true))
  if (action === 'wifi:off') return settled(await set_wireless_enabled(context.bus, false))
  if (action === 'wifi:rescan') return rescan(context)
  if (action === 'wifi:disconnect') return disconnect(context, WIFI)
  if (action === 'wired:disconnect') return disconnect(context, ETHERNET)
  if (action === 'wired:connect') return wired_connect(context)
  if (action.startsWith(AIRPLANE)) return airplane(context, action.slice(AIRPLANE.length) === 'on')
  if (action.startsWith(FORGET)) return forget(context, action.slice(FORGET.length))
  if (action.startsWith(AUTOCONNECT)) return autoconnect(context, action.slice(AUTOCONNECT.length))
  if (action.startsWith(PROFILE)) return profile(context, action.slice(PROFILE.length))
  if (action.startsWith(ACTIVATE)) return activate_profile(context, action.slice(ACTIVATE.length))
  if (action.startsWith(SAVE)) return save(context, action.slice(SAVE.length))
  if (action === CONNECT) return connect(context, context.fields?.ssid ?? context.pending?.ssid)
  if (action.startsWith(`${CONNECT}:`)) return connect(context, action.slice(CONNECT.length + 1))
  return failure(`unknown action: ${action}`)
}

const rescan = async ({ bus, state, fields }) => {
  const devices = wifi_devices(state)
  if (devices.length === 0) return failure('no Wi-Fi device')
  const ssid = text(fields?.ssid)
  const options = ssid === '' ? null : bytes(ssid)
  const results = await Promise.all(devices.map((device) => request_scan(bus, device.path, options)))
  const error = results.find((result) => result instanceof Error)
  return error === undefined ? { refresh: true } : failure(error.message)
}

const connection_of_type = (state, type) => {
  const connection = active_connection(state)
  if (connection !== null && connection_type(connection) === type) return connection
  const device = state.devices.find((entry) => entry.type === type && entry.active_connection !== null)
  return state.active_connections.find((entry) => entry.path === device?.active_connection) ?? null
}

const connection_type = (connection) => {
  if (connection.type === '802-11-wireless') return WIFI
  if (connection.type === '802-3-ethernet' || connection.type === 'ethernet') return ETHERNET
  return 0
}

const disconnect = async ({ bus, state }, type) => {
  const connection = connection_of_type(state, type)
  if (connection === null) return failure('nothing connected')
  return settled(await deactivate_connection(bus, connection.path))
}

const wired_connect = async (context) => {
  const devices = wired_devices(context.state)
  if (devices.length === 0) return failure('no wired device')
  const device = devices.find((entry) => entry.state !== ACTIVATED) ?? devices[0]
  const profile = context.state.profiles.find((entry) => entry.is_wired)
  if (profile !== undefined) return activate(context, profile, device, null)
  const settings = build_wired_settings({ id: device.interface || 'Wired', uuid: new_uuid() })
  return add(context, settings, device, null, false)
}

const airplane = async ({ bus, state }, engaged) => {
  const results = await Promise.all([
    set_wireless_enabled(bus, !engaged),
    state.wwan_supported ? set_wwan_enabled(bus, !engaged) : Promise.resolve(undefined),
  ])
  const error = results.find((result) => result instanceof Error)
  return error === undefined ? { refresh: true } : failure(error.message)
}

const forget = async ({ bus, state }, uuid) => {
  const profile = state.profiles.find((entry) => entry.uuid === uuid)
  if (profile === undefined) return failure(`unknown profile: ${uuid}`)
  const result = await delete_connection(bus, profile.path)
  return result instanceof Error ? failure(result.message) : { refresh: true, selected: null }
}

const autoconnect = async ({ bus, state }, rest) => {
  const [uuid, direction] = rest.split(':')
  const profile = state.profiles.find((entry) => entry.uuid === uuid)
  if (profile === undefined || (direction !== 'on' && direction !== 'off'))
    return failure(`unknown action: ${AUTOCONNECT}${rest}`)
  const raw = await get_settings(bus, profile.path)
  if (raw instanceof Error) return failure(raw.message)
  const result = await update_settings(bus, profile.path, patch_autoconnect(raw, direction === 'on'))
  return result instanceof Error ? failure(result.message) : { refresh: true }
}

const profile = ({ state }, uuid) => {
  const found = state.profiles.find((entry) => entry.uuid === uuid)
  return found === undefined ? failure(`unknown profile: ${uuid}`) : { selected: found.uuid, pending: null }
}

const activate_profile = async (context, uuid) => {
  const found = context.state.profiles.find((entry) => entry.uuid === uuid)
  if (found === undefined) return failure(`unknown profile: ${uuid}`)
  const device = wifi_devices(context.state)[0] ?? null
  return device === null ? failure('no Wi-Fi device') : activate(context, found, device, null)
}

const save = async (context, uuid) => {
  const found = context.state.profiles.find((entry) => entry.uuid === uuid)
  if (found === undefined) return failure(`unknown profile: ${uuid}`)
  const raw = await get_settings(context.bus, found.path)
  if (raw instanceof Error) return failure(raw.message)
  const fields = context.fields ?? {}
  const ipv4 = family_settings('ipv4', family_input(fields, 'ipv4', found.ipv4))
  const ipv6 = family_settings('ipv6', family_input(fields, 'ipv6', found.ipv6))
  const missing = missing_address(ipv4, ipv6)
  if (missing !== null) return { error: `${missing} address required`, edit: { uuid, draft: draft_of(fields, found) } }
  const patch = patch_settings(raw, {
    name: text(fields.name) || null,
    autoconnect: boolean_field(fields.autoconnect),
    ipv4,
    ipv6,
  })
  const result = await update_settings(context.bus, found.path, patch)
  return result instanceof Error ? failure(result.message) : { refresh: true, edit: null }
}

const family_input = (fields, family, current) => ({
  method: text(fields[`${family}_method`]) || current.method,
  address: text(fields[`${family}_address`]) || current.address,
  gateway: text(fields[`${family}_gateway`]) || current.gateway,
  dns: text(fields[`${family}_dns`]) || current.dns,
})

const missing_address = (ipv4, ipv6) => {
  const missing = [['IPv4', ipv4], ['IPv6', ipv6]].find(
    ([, section]) => section.get('method').value === 'manual' && !section.has('address-data'),
  )
  return missing === undefined ? null : missing[0]
}

const draft_of = (fields, profile) => ({
  ipv4_method: text(fields.ipv4_method) || profile.ipv4.method,
  ipv6_method: text(fields.ipv6_method) || profile.ipv6.method,
})

const TRUTH = new Set(['yes', 'true', 'on', '1'])
const FALSY = new Set(['no', 'false', 'off', '0'])
const boolean_field = (value) => {
  const text_value = String(value ?? '').toLowerCase()
  if (TRUTH.has(text_value)) return true
  if (FALSY.has(text_value)) return false
  return null
}

const connect = async (context, value) => {
  const ssid = text(value)
  if (ssid === '') return failure('no network selected')
  const ap = best_access_point(context.state, ssid)
  if (ap === null) return failure(`unknown network: ${ssid}`)
  const device = wifi_device(context.state, ap.device_path)
  if (device === null) return failure('no Wi-Fi device')
  const profile = profile_for(context.state, ssid)
  if (profile !== null) return activate(context, profile, device, ap)
  if (ap.security_kind === 'open') return add_open(context, ssid, device, ap)
  if (is_enterprise(ap.security_kind) || ap.security_kind === 'owe') return failure('network needs a saved profile')
  const psk = secret(context.fields)
  if (psk === '') return { pending: pending_of(ap) }
  const settings = build_wifi_settings({
    ssid: bytes(ssid),
    name: ssid,
    uuid: new_uuid(),
    security: ap.security_kind,
    psk,
    autoconnect: wants_save(context.fields),
  })
  return add(context, settings, device, ap, wants_save(context.fields))
}

const wifi_device = (state, path) =>
  wifi_devices(state).find((entry) => entry.path === path) ?? wifi_devices(state)[0] ?? null

const pending_of = (ap) => ({
  ssid: ap.ssid,
  security: ap.security,
  kind: ap.security_kind,
  band: ap.band,
  ap_path: ap.path,
  device_path: ap.device_path,
})

const add_open = (context, ssid, device, ap) => {
  const settings = build_wifi_settings({ ssid: bytes(ssid), name: ssid, uuid: new_uuid(), security: null })
  return add(context, settings, device, ap, false)
}

const activate = async (context, profile, device, ap) => {
  const result = await activate_connection(context.bus, profile.path, device.path, ap?.path ?? EMPTY)
  if (result instanceof Error) return failure(result.message)
  return { refresh: true, activation: { path: result, since: context.now, ssid: profile.ssid || profile.name } }
}

const add = async (context, settings, device, ap, save) => {
  const specific = ap?.path ?? EMPTY
  const first = save ? SAVED_PERSIST : SESSION_PERSIST
  const reply = await add_and_activate(context.bus, settings, device.path, specific, first)
  if (!(reply instanceof Error)) return activated(reply, context.now, device, settings)
  if (!save) return failure(reply.message)
  const retry = await add_and_activate(context.bus, settings, device.path, specific, SESSION_PERSIST)
  return retry instanceof Error ? failure(retry.message) : activated(retry, context.now, device, settings)
}

const activated = (reply, since, device, settings) => ({
  refresh: true,
  activation: { path: reply.active ?? '', since, ssid: ssid_of(settings) || device.interface },
})

const ssid_of = (settings) => {
  const wireless = settings.get('802-11-wireless')
  const variant = wireless instanceof Map ? wireless.get('ssid') : null
  const value = variant !== null && typeof variant === 'object' && 'value' in variant ? variant.value : null
  return value instanceof Uint8Array ? DECODER.decode(value) : ''
}
