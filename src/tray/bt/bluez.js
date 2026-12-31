// The builtin dominux stack serves this BlueZ-compatible D-Bus wire contract.
export const BLUEZ = 'org.bluez'
export const ROOT_PATH = '/'
export const OBJECT_MANAGER = 'org.freedesktop.DBus.ObjectManager'
export const PROPERTIES = 'org.freedesktop.DBus.Properties'
export const ADAPTER_IFACE = 'org.bluez.Adapter1'
export const DEVICE_IFACE = 'org.bluez.Device1'
export const BATTERY_IFACE = 'org.bluez.Battery1'
export const MEDIA_CONTROL_IFACE = 'org.bluez.MediaControl1'
export const AGENT_IFACE = 'org.bluez.Agent1'
export const AGENT_MANAGER_IFACE = 'org.bluez.AgentManager1'
export const AGENT_PATH = '/org/dominux/bt/agent'
export const AGENT_MANAGER_PATH = '/org/bluez'
export const AGENT_CAPABILITY = 'KeyboardDisplay'
export const AGENT_REJECTED = 'org.bluez.Error.Rejected'
export const UNKNOWN_METHOD = 'org.freedesktop.DBus.Error.UnknownMethod'
// UI-facing calls (listing, agent setup, discovery) must fail fast; long
// operations like Pair/Connect pass their own deadline.
export const UI_TIMEOUT_MS = 1500
export const variant = (signature, value) => ({ signature, value })
const is_variant = (value) =>
  value !== null && typeof value === 'object' && typeof value.signature === 'string' && 'value' in value
export const unwrap = (value) => is_variant(value) ? value.value : value
export const properties_of = (entries) =>
  entries instanceof Map ? Object.fromEntries([...entries].map(([name, value]) => [name, unwrap(value)])) : {}
export const call = (bus, path, iface, member, signature = '', body = [], timeout = undefined) =>
  bus.call({
    destination: BLUEZ,
    path,
    interface: iface,
    member,
    signature,
    body,
    ...(timeout === undefined ? {} : { timeout }),
  })
export const set_property = (bus, path, iface, name, signature, value, timeout = undefined) =>
  call(bus, path, PROPERTIES, 'Set', 'ssv', [iface, name, variant(signature, value)], timeout)
