import { the_error } from '../../async.js'
import { first_of as first } from '../value.js'
import { device_of, prop_value } from './model.js'
const UPOWER_SERVICE = 'org.freedesktop.UPower'
const UPOWER_PATH = '/org/freedesktop/UPower'
const UPOWER_IFACE = 'org.freedesktop.UPower'
const DEVICE_IFACE = 'org.freedesktop.UPower.Device'
const DEVICE_PREFIX = '/org/freedesktop/UPower/devices'
const PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties'
const call = (bus, member) =>
  bus.call({ destination: UPOWER_SERVICE, path: UPOWER_PATH, interface: UPOWER_IFACE, member }).catch(the_error)
const unavailable = (message) => ({ available: false, devices: [], display: null, on_battery: null, error: message })
const read_device = async (bus, path) => {
  const props = await bus.get_all_properties({ destination: UPOWER_SERVICE, path, interface: DEVICE_IFACE }).catch(
    the_error,
  )
  return props instanceof Error ? null : device_of(path, props)
}
const read_display = async (bus, devices) => {
  const reply = await call(bus, 'GetDisplayDevice')
  if (reply instanceof Error) return null
  const path = first(reply)
  return typeof path !== 'string' || path === ''
    ? null
    : devices.find((device) => device.path === path) ?? read_device(bus, path)
}
const read_root = async (bus) => {
  const props = await bus.get_all_properties({
    destination: UPOWER_SERVICE,
    path: UPOWER_PATH,
    interface: UPOWER_IFACE,
  }).catch(the_error)
  const value = props instanceof Error ? null : prop_value(props, 'OnBattery')
  return typeof value === 'boolean' ? value : null
}
export const read_upower = async (bus) => {
  const reply = await call(bus, 'EnumerateDevices')
  if (reply instanceof Error) return unavailable(reply.message)
  const list = first(reply)
  const paths = Array.isArray(list) ? list.map((path) => String(path)) : []
  const devices = (await Promise.all(paths.map((path) => read_device(bus, path)))).filter((device) => device !== null)
  const [display, on_battery] = await Promise.all([read_display(bus, devices), read_root(bus)])
  return { available: true, devices, display, on_battery, error: '' }
}
export const watch_upower = (bus, handler) =>
  bus.on(
    { type: 'signal', path_namespace: DEVICE_PREFIX, interface: PROPERTIES_IFACE, member: 'PropertiesChanged' },
    handler,
  )
