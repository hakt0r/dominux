import { the_error, the_null } from '../../async.js'
import { first_of as first, text_of as text } from '../value.js'
import { prop_value } from './model.js'
export const LOGIND_SERVICE = 'org.freedesktop.login1'
export const LOGIND_PATH = '/org/freedesktop/login1'
export const LOGIND_IFACE = 'org.freedesktop.login1.Manager'
const PREPARE_FOR_SLEEP = 'PrepareForSleep'
const CAN_MEMBERS = Object.freeze({
  suspend: 'CanSuspend',
  hibernate: 'CanHibernate',
  poweroff: 'CanPowerOff',
  reboot: 'CanReboot',
})
const POWER_MEMBERS = Object.freeze({
  suspend: 'Suspend',
  hibernate: 'Hibernate',
  poweroff: 'PowerOff',
  reboot: 'Reboot',
})
export const INHIBIT = Object.freeze({ what: 'sleep', who: 'dominux', why: 'dominux power panel', mode: 'block' })
const POLICY_KEYS = Object.freeze({
  lid: 'HandleLidSwitch',
  lid_external: 'HandleLidSwitchExternalPower',
  power_key: 'HandlePowerKey',
})
const call = (bus, member, signature = '', body = []) =>
  bus.call({ destination: LOGIND_SERVICE, path: LOGIND_PATH, interface: LOGIND_IFACE, member, signature, body }).catch(
    the_error,
  )
export const can_do = (logind, action) => logind.can?.[action] === 'yes'
const can_of = async (bus, member) => {
  const reply = await call(bus, member)
  return reply instanceof Error ? 'na' : (typeof first(reply) === 'string' ? first(reply) : 'na')
}
const read_properties = async (bus) => {
  const props = await bus.get_all_properties({
    destination: LOGIND_SERVICE,
    path: LOGIND_PATH,
    interface: LOGIND_IFACE,
  }).catch(the_error)
  return props instanceof Error ? null : props
}
const inhibitor_of = (row) =>
  Array.isArray(row)
    ? {
      what: text(row[0]),
      who: text(row[1]),
      why: text(row[2]),
      mode: text(row[3]),
      uid: Number(row[4]) || 0,
      pid: Number(row[5]) || 0,
    }
    : null
const read_inhibitors = async (bus) => {
  const reply = await call(bus, 'ListInhibitors')
  if (reply instanceof Error) return []
  const rows = first(reply)
  return Array.isArray(rows) ? rows.map(inhibitor_of).filter((row) => row !== null) : []
}
export const unavailable_logind = (message = 'logind unavailable') => ({
  available: false,
  can: Object.fromEntries(Object.keys(CAN_MEMBERS).map((name) => [name, 'na'])),
  policy: {},
  inhibitors: [],
  error: message,
})
export const read_logind = async (bus) => {
  const [can, props, inhibitors] = await Promise.all([
    Promise.all(Object.entries(CAN_MEMBERS).map(async ([name, member]) => [name, await can_of(bus, member)])).then(
      Object.fromEntries,
    ),
    read_properties(bus),
    read_inhibitors(bus),
  ])
  return {
    available: props !== null,
    can,
    policy: props === null
      ? {}
      : Object.fromEntries(Object.entries(POLICY_KEYS).map(([name, key]) => [name, text(prop_value(props, key))])),
    inhibitors,
    error: props === null ? 'logind unavailable' : '',
  }
}
export const call_power = async (bus, action) => {
  const member = POWER_MEMBERS[action]
  if (member === undefined) return new Error(`unknown power action: ${action}`)
  const reply = await call(bus, member, 'b', [false])
  return reply instanceof Error ? reply : null
}
export const watch_sleep = (bus, handler) =>
  bus.on({ type: 'signal', path: LOGIND_PATH, interface: LOGIND_IFACE, member: PREPARE_FOR_SLEEP }, handler)
export const acquire_inhibit = async (bus, options = {}) => {
  const request = { ...INHIBIT, ...options }
  const reply = await call(bus, 'Inhibit', 'ssss', [request.what, request.who, request.why, request.mode])
  if (reply instanceof Error) return reply
  const fd = first(reply)
  return Number.isInteger(fd) && fd >= 0 ? fd : new Error('logind: Inhibit returned no descriptor')
}
export const release_inhibit = async (fd, close_fd = the_null) => {
  if (fd === null) return null
  const outcome = await Promise.resolve().then(() => close_fd(fd)).catch(the_error)
  return outcome instanceof Error ? outcome : null
}
