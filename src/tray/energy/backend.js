import { device_of, prop_value } from './model.js'

export const UPOWER_SERVICE = 'org.freedesktop.UPower'
export const UPOWER_PATH = '/org/freedesktop/UPower'
export const UPOWER_IFACE = 'org.freedesktop.UPower'
export const DEVICE_IFACE = 'org.freedesktop.UPower.Device'
export const DEVICE_PREFIX = '/org/freedesktop/UPower/devices'
export const PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties'
export const PROPERTIES_CHANGED = 'PropertiesChanged'

const the_error = (error) => error

const call = (bus, member) =>
  bus.call({ destination: UPOWER_SERVICE, path: UPOWER_PATH, interface: UPOWER_IFACE, member }).catch(the_error)

const first = (reply) => (Array.isArray(reply) ? reply[0] : reply)

const paths_of = (reply) => {
  if (reply instanceof Error) return reply
  const value = first(reply)
  return Array.isArray(value) ? value.map((path) => String(path)) : []
}

const unavailable = (message) => ({ available: false, devices: [], display: null, on_battery: null, error: message })

const read_root = async (bus) => {
  const props = await bus
    .get_all_properties({ destination: UPOWER_SERVICE, path: UPOWER_PATH, interface: UPOWER_IFACE })
    .catch(the_error)
  if (props instanceof Error) return null
  const value = prop_value(props, 'OnBattery')
  return typeof value === 'boolean' ? value : null
}

const read_device = async (bus, path) => {
  const props = await bus
    .get_all_properties({ destination: UPOWER_SERVICE, path, interface: DEVICE_IFACE })
    .catch(the_error)
  return props instanceof Error ? null : device_of(path, props)
}

const read_devices = async (bus, paths) => {
  const devices = await Promise.all(paths.map((path) => read_device(bus, path)))
  return devices.filter((device) => device !== null)
}

const read_display = async (bus, devices) => {
  const reply = await call(bus, 'GetDisplayDevice')
  if (reply instanceof Error) return null
  const path = first(reply)
  if (typeof path !== 'string' || path === '') return null
  return devices.find((device) => device.path === path) ?? read_device(bus, path)
}

export const read_upower = async (bus) => {
  const paths = paths_of(await call(bus, 'EnumerateDevices'))
  if (paths instanceof Error) return unavailable(paths.message)
  const devices = await read_devices(bus, paths)
  const display = await read_display(bus, devices)
  const on_battery = await read_root(bus)
  return { available: true, devices, display, on_battery, error: '' }
}

export const watch_upower = (bus, handler) =>
  bus.on(
    {
      type: 'signal',
      path_namespace: DEVICE_PREFIX,
      interface: PROPERTIES_IFACE,
      member: PROPERTIES_CHANGED,
    },
    handler,
  )
