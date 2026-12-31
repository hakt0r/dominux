// net ensure — a fake NetworkManager bus for bring-up. No daemon, no shell:
// properties follow GetAll and settings follow GetSettings.

const NM = 'org.freedesktop.NetworkManager'
const NM_PATH = '/org/freedesktop/NetworkManager'
const SETTINGS = `${NM_PATH}/Settings`
const SETTINGS_CONN = `${NM}.Settings.Connection`
const WIFI_SECURITY = '802-11-wireless-security'
const SECRET_AGENT_PATH = '/org/freedesktop/NetworkManager/SecretAgent'
const device_path = (n) => `${NM_PATH}/Devices/${n}`
const profile_path = (n) => `${SETTINGS}/${n}`
const active_path = (n) => `${NM_PATH}/ActiveConnection/${n}`
const variant = (signature, value) => ({ signature, value })
const entry = ([key, value, signature = 's']) => [key, variant(signature, value)]
const section = (rows) => new Map(rows.map(entry))
const bytes = (value) => new TextEncoder().encode(value)
const dbus_error = (name, message = 'failed') => {
  const error = new Error(`${name}: ${message}`)
  error.name = name
  return error
}
const manager = (overrides = {}) =>
  new Map([
    ['Devices', []],
    ['ActiveConnections', []],
    ['PrimaryConnection', '/'],
    ['NetworkingEnabled', true],
    ['WirelessEnabled', true],
    ['State', 20],
    ...Object.entries(overrides),
  ])
const device = (overrides = {}) =>
  new Map([
    ['Interface', 'eth0'],
    ['DeviceType', 1],
    ['State', 30],
    ['Carrier', true],
    ['ActiveConnection', '/'],
    ...Object.entries(overrides),
  ])
const active_connection = (overrides = {}) =>
  new Map([
    ['Connection', profile_path(1)],
    ['Id', 'GlitterForce'],
    ['Uuid', 'uuid-glitter'],
    ['Type', '802-11-wireless'],
    ['Devices', [device_path(1)]],
    ['State', 2],
    ['Default', true],
    ...Object.entries(overrides),
  ])
const wifi_settings = ({
  id = 'GlitterForce',
  uuid = 'uuid-glitter',
  permissions = null,
  autoconnect = true,
  key_mgmt = 'wpa-psk',
  psk = null,
  psk_flags = 0,
} = {}) => {
  const connection = [
    ['id', id],
    ['uuid', uuid],
    ['type', '802-11-wireless'],
    ['autoconnect', autoconnect, 'b'],
  ]
  if (permissions !== null) connection.push(['permissions', permissions, 'as'])
  const security = [['key-mgmt', key_mgmt]]
  if (psk_flags !== null) security.push(['psk-flags', psk_flags, 'u'])
  if (psk !== null) security.push(['psk', psk])
  return new Map([
    ['connection', section(connection)],
    ['802-11-wireless', new Map([['ssid', variant('ay', bytes(id))]])],
    [WIFI_SECURITY, section(security)],
    ['ipv4', section([['method', 'auto']])],
    ['ipv6', section([['method', 'auto']])],
  ])
}
const wired_settings = ({ id = 'Wired', uuid = 'uuid-wired', permissions = null } = {}) => {
  const connection = [
    ['id', id],
    ['uuid', uuid],
    ['type', '802-3-ethernet'],
    ['autoconnect', true, 'b'],
  ]
  if (permissions !== null) connection.push(['permissions', permissions, 'as'])
  return new Map([
    ['connection', section(connection)],
    ['802-3-ethernet', new Map()],
    ['ipv4', section([['method', 'auto']])],
    ['ipv6', section([['method', 'auto']])],
  ])
}
const secrets_reply = (psk, setting = WIFI_SECURITY) =>
  [new Map([[setting, new Map([['psk', variant('s', psk)]])]])]
const default_reply = (request, bus) => {
  if (request.member === 'ListConnections') return [[...bus.profiles.keys()]]
  if (request.member === 'GetSettings') return [bus.profiles.get(request.path)]
  if (request.member === 'Update') return []
  if (request.member === 'ActivateConnection') return [active_path(2)]
  if (request.member === 'GetSecrets') return [new Map()]
  if (request.member === 'Get') return [variant('u', 2)]
  if (request.member === 'Register' || request.member === 'Unregister') return []
  return []
}
const fake_bus = ({
  properties = new Map(),
  profiles = new Map(),
  responses = {},
  calls = [],
  sent = [],
  handlers = [],
  closed = false,
} = {}) => {
  const bus = {
    calls,
    sent,
    handlers,
    profiles,
    connected: true,
    closed,
    async close() {
      bus.closed = true
    },
    async get_all_properties(options) {
      calls.push({ kind: 'get_all', ...options })
      const value = properties.get(`${options.path}|${options.interface}`) ?? properties.get(options.path)
      return value === undefined ? new Error(`missing ${options.path}`) : value
    },
    async call(request) {
      calls.push({ kind: 'call', ...request })
      if (Object.hasOwn(responses, request.member)) {
        const reply = responses[request.member]
        return typeof reply === 'function' ? reply(request, bus) : reply
      }
      return default_reply(request, bus)
    },
    send(fields) {
      sent.push(fields)
      return Promise.resolve()
    },
    on(rule, handler) {
      handlers.push({ rule, handler })
      calls.push({ kind: 'on', rule })
      return () => {
        const index = handlers.findIndex((entry) => entry.rule === rule && entry.handler === handler)
        if (index >= 0) handlers.splice(index, 1)
      }
    },
    secret_agent_call(member, body) {
      const entry = handlers.find((item) => item.rule.path === SECRET_AGENT_PATH)
      return entry === undefined ? undefined : entry.handler({ sender: NM, serial: 77, member, body })
    },
  }
  return bus
}
const calls = (bus, member) => bus.calls.filter((entry) => entry.kind === 'call' && entry.member === member)

const wifi_bus = (overrides = {}) => {
  const p = profile_path(1)
  const d = device_path(1)
  const profile = overrides.profile ?? wifi_settings({
    id: 'GlitterForce',
    uuid: 'uuid-glitter',
    permissions: ['user:awt'],
    psk: null,
    psk_flags: 1,
  })
  return fake_bus({
    properties: new Map([
      [NM_PATH, manager({ Devices: [d], ...(overrides.manager ?? {}) })],
      [d, device({ Interface: 'wlan0', DeviceType: 2, State: 30 })],
      ...(overrides.properties ?? []),
    ]),
    profiles: new Map([[p, profile]]),
    responses: overrides.responses,
  })
}

const wired_bus = (overrides = {}) => {
  const p = profile_path(1)
  const d = device_path(1)
  return fake_bus({
    properties: new Map([
      [NM_PATH, manager({ Devices: [d], ...(overrides.manager ?? {}) })],
      [d, device({ Interface: 'eth0', DeviceType: 1, State: 30 })],
      ...(overrides.properties ?? []),
    ]),
    profiles: new Map([[p, overrides.profile ?? wired_settings()]]),
    responses: overrides.responses,
  })
}

export {
  active_connection,
  active_path,
  calls,
  dbus_error,
  device,
  device_path,
  fake_bus,
  manager,
  NM,
  NM_PATH,
  profile_path,
  SECRET_AGENT_PATH,
  secrets_reply,
  section,
  SETTINGS_CONN,
  variant,
  wifi_bus,
  wifi_settings,
  WIFI_SECURITY,
  wired_bus,
  wired_settings,
}
