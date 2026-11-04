export const NM = 'org.freedesktop.NetworkManager'
export const NM_PATH = '/org/freedesktop/NetworkManager'
export const NM_IFACE = NM
export const DEVICE_IFACE = `${NM}.Device`
export const WIRELESS_IFACE = `${NM}.Device.Wireless`
export const AP_IFACE = `${NM}.AccessPoint`
export const ACTIVE_IFACE = `${NM}.Connection.Active`
export const SETTINGS_IFACE = `${NM}.Settings`
export const SETTINGS_CONN_IFACE = `${NM}.Settings.Connection`
export const IP4_IFACE = `${NM}.IP4Config`
export const IP6_IFACE = `${NM}.IP6Config`
export const PROPERTIES = 'org.freedesktop.DBus.Properties'
export const SETTINGS_PATH = `${NM_PATH}/Settings`
export const DEVICES_PREFIX = `${NM_PATH}/Devices`
export const APS_PREFIX = `${NM_PATH}/AccessPoints`
export const ACTIVE_PREFIX = `${NM_PATH}/ActiveConnection`
export const ROOT = '/'

const the_error = (error) => error
const first = (reply) => (Array.isArray(reply) ? reply[0] : reply)
const variant = (signature, value) => ({ signature, value })

const invoke = (bus, request) =>
  Promise.resolve()
    .then(() => bus.call({ destination: NM, ...request }))
    .catch(the_error)

export const read_properties = (bus, path, interface_name) =>
  Promise.resolve()
    .then(() => bus.get_all_properties({ destination: NM, path, interface: interface_name }))
    .catch(the_error)

const set_manager_flag = (bus, name, enabled) =>
  Promise.resolve()
    .then(() =>
      bus.set_property({
        destination: NM,
        path: NM_PATH,
        interface: NM_IFACE,
        name,
        signature: 'b',
        value: enabled,
      }),
    )
    .catch(the_error)

export const set_wireless_enabled = (bus, enabled) => set_manager_flag(bus, 'WirelessEnabled', enabled)

export const set_wwan_enabled = (bus, enabled) => set_manager_flag(bus, 'WwanEnabled', enabled)

export const list_connections = (bus) =>
  invoke(bus, { path: SETTINGS_PATH, interface: SETTINGS_IFACE, member: 'ListConnections' }).then(first)

export const get_settings = (bus, path) =>
  invoke(bus, { path, interface: SETTINGS_CONN_IFACE, member: 'GetSettings' }).then(first)

export const update_settings = (bus, path, settings) =>
  invoke(bus, {
    path,
    interface: SETTINGS_CONN_IFACE,
    member: 'Update',
    signature: 'a{sa{sv}}',
    body: [settings],
  })

export const delete_connection = (bus, path) =>
  invoke(bus, { path, interface: SETTINGS_CONN_IFACE, member: 'Delete' })

export const activate_connection = (bus, profile, device, specific = ROOT) =>
  invoke(bus, {
    path: NM_PATH,
    interface: NM_IFACE,
    member: 'ActivateConnection',
    signature: 'ooo',
    body: [profile, device, specific],
  }).then(first)

export const deactivate_connection = (bus, active) =>
  invoke(bus, {
    path: NM_PATH,
    interface: NM_IFACE,
    member: 'DeactivateConnection',
    signature: 'o',
    body: [active],
  })


const unknown_method = (error) => error.name === 'org.freedesktop.DBus.Error.UnknownMethod'
const pair = (reply) => (reply instanceof Error ? reply : { profile: reply[0], active: reply[1] })
const persist_options = (persist) => new Map([['persist', variant('s', persist)]])

export const add_and_activate = (bus, settings, device, specific, persist) =>
  invoke(bus, {
    path: NM_PATH,
    interface: NM_IFACE,
    member: 'AddAndActivateConnection2',
    signature: 'a{sa{sv}}ooa{sv}',
    body: [settings, device, specific, persist_options(persist)],
  }).then((reply) => fallback_add(bus, settings, device, specific, reply))

const fallback_add = (bus, settings, device, specific, reply) => {
  if (!(reply instanceof Error) || !unknown_method(reply)) return pair(reply)
  return invoke(bus, {
    path: NM_PATH,
    interface: NM_IFACE,
    member: 'AddAndActivateConnection',
    signature: 'a{sa{sv}}oo',
    body: [settings, device, specific],
  }).then(pair)
}

const scan_refused = (error) =>
  error.name === `${WIRELESS_IFACE}.ScanNotAllowed` || /ScanNotAllowed/.test(error.message)

const scan_options = (ssid) =>
  ssid === null || ssid === undefined ? new Map() : new Map([['ssid', variant('ay', ssid)]])

const scan_options_plural = (ssid) => new Map([['ssids', variant('aay', [ssid])]])

export const request_scan = (bus, device, ssid) =>
  invoke(bus, {
    path: device,
    interface: WIRELESS_IFACE,
    member: 'RequestScan',
    signature: 'a{sv}',
    body: [scan_options(ssid)],
  }).then((reply) => retry_scan(bus, device, ssid, reply))

const retry_scan = (bus, device, ssid, reply) => {
  if (!(reply instanceof Error)) return reply
  if (scan_refused(reply)) return undefined
  if (ssid === null || ssid === undefined) return reply
  return invoke(bus, {
    path: device,
    interface: WIRELESS_IFACE,
    member: 'RequestScan',
    signature: 'a{sv}',
    body: [scan_options_plural(ssid)],
  }).then((retry) => (retry instanceof Error && !scan_refused(retry) ? retry : undefined))
}
