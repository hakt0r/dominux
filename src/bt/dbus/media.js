import { as_bytes } from '../bytes.js'
import { bluez_error } from './names.js'
import { VOLUME_MAX, clamp_volume } from '../profiles/a2dp/sound.js'
const EMPTY = new Uint8Array(0)
const the_error = (error) => error
const not_supported = (what = 'media control') => bluez_error('NotSupported', `${what} is not implemented`)
const method = (input, output, handler) => ({ in: input, out: output, handler })
const prop = (signature, get, set) => (set === undefined ? { signature, get } : { signature, get, set })
const map_get = (properties, name) => { if (properties instanceof Map) return properties.get(name)
  if (properties !== null && typeof properties === 'object') return properties[name]
  return undefined }
const variant_value = (properties, name) => { const entry = map_get(properties, name)
  if (entry == null) return undefined
  return typeof entry === 'object' && 'value' in entry ? entry.value : entry }
const as_property_map = (value) => { if (value instanceof Map) return value
  if (value === null || typeof value !== 'object') return new Map()
  const out = new Map()
  for (const [key, entry] of Object.entries(value)) { if (entry !== null && typeof entry === 'object' && 'signature' in entry && 'value' in entry) out.set(key, entry)
    else if (typeof entry === 'string') out.set(key, { signature: 's', value: entry })
    else if (typeof entry === 'boolean') out.set(key, { signature: 'b', value: entry })
    else if (Number.isInteger(entry)) out.set(key, { signature: 'u', value: entry })
    else if (entry instanceof Uint8Array) out.set(key, { signature: 'ay', value: entry }) }
  return out }
const configured_reply = (signature, value, fallback) => { if (value instanceof Error) return value
  if (value !== null && typeof value === 'object' && 'signature' in value && 'body' in value) return value
  if (signature === 'ay') return { signature, body: [as_bytes(value) ?? fallback] }
  return { signature, body: [as_property_map(value)] } }
const endpoint_from = (path, properties) => { const uuid = variant_value(properties, 'UUID')
  if (typeof path !== 'string' || !path.startsWith('/') || typeof uuid !== 'string') { return bluez_error('InvalidArguments', 'endpoint requires an object path and UUID') }
  const codec = variant_value(properties, 'Codec')
  if (!Number.isInteger(codec)) return bluez_error('InvalidArguments', 'endpoint requires a Codec byte')
  const capabilities = as_bytes(variant_value(properties, 'Capabilities'))
  if (capabilities === null) return bluez_error('InvalidArguments', 'endpoint requires Capabilities bytes')
  return { path, uuid, codec: codec & 0xff, capabilities } }
const guard = (fn, name, fallback) => { if (typeof fn !== 'function') return fallback ?? not_supported(name)
  return null }
export const media1_interface = ({ register_endpoint = null, unregister_endpoint = null, register_application = null, unregister_application = null, } = {}) => ({ properties: {}, methods: { RegisterEndpoint: method('oa{sv}', '', (message) => {
      const missing = guard(register_endpoint, 'RegisterEndpoint')
      if (missing) return missing
      const [path, properties] = message.body ?? []
      const endpoint = endpoint_from(path, properties)
      if (endpoint instanceof Error) return endpoint
      return Promise.resolve().then(() => register_endpoint(endpoint, properties)).catch(the_error) }),
    UnregisterEndpoint: method('o', '', (message) => { const missing = guard(unregister_endpoint, 'UnregisterEndpoint')
      if (missing) return missing
      return Promise.resolve().then(() => unregister_endpoint(String(message.body?.[0] ?? ''))).catch(the_error) }),
    RegisterApplication: method('oa{sv}', '', (message) => { const missing = guard(register_application, 'RegisterApplication')
      if (missing) return missing
      const [path, properties] = message.body ?? []
      if (typeof path !== 'string' || !path.startsWith('/')) { return bluez_error('InvalidArguments', 'application requires an object path') }
      return Promise.resolve().then(() => register_application(String(path), properties)).catch(the_error) }),
    UnregisterApplication: method('o', '', (message) => { const missing = guard(unregister_application, 'UnregisterApplication')
      if (missing) return missing
      return Promise.resolve().then(() => unregister_application(String(message.body?.[0] ?? ''))).catch(the_error) }), }, signals: {}, })
export const media_endpoint_interface = (endpoint = {}) => ({ properties: {}, methods: { SelectConfiguration: method('ay', 'ay', (message) => { const capabilities = as_bytes(message.body?.[0] ?? EMPTY)
      if (capabilities === null || typeof endpoint.select_configuration !== 'function') { return bluez_error('NotSupported', 'SelectConfiguration is not implemented') }
      return Promise.resolve() .then(() => endpoint.select_configuration(capabilities)) .then((selected) => configured_reply('ay', selected, EMPTY))
        .catch(the_error) }), SelectProperties: method('a{sv}', 'a{sv}', (message) => { if (typeof endpoint.select_properties !== 'function') { return bluez_error('NotSupported', 'SelectProperties is not implemented') }
      return Promise.resolve() .then(() => endpoint.select_properties(message.body?.[0] ?? new Map()))
        .then((selected) => configured_reply('a{sv}', selected, new Map())) .catch(the_error) }),
    SetConfiguration: method('oa{sv}', '', (message) => { const missing = guard(endpoint.set_configuration, 'SetConfiguration')
      if (missing) return missing
      const [transport, properties] = message.body ?? []
      return Promise.resolve() .then(() => endpoint.set_configuration(String(transport ?? ''), properties)) .catch(the_error) }),
    ClearConfiguration: method('o', '', (message) => { if (typeof endpoint.clear_configuration !== 'function') return null
      return Promise.resolve().then(() => endpoint.clear_configuration(String(message.body?.[0] ?? ''))).catch(the_error) }),
    Release: method('', '', () => { if (typeof endpoint.release !== 'function') return null
      return Promise.resolve().then(() => endpoint.release()).catch(the_error) }), }, signals: {}, })
export const media_transport_interface = (get_transport) => ({ properties: { State: prop('s', () => String(get_transport().state ?? 'idle')), Codec: prop('y', () => Number(get_transport().codec ?? 0) & 0xff), Configuration: prop('a{sv}', () => {
      const configuration = get_transport().configuration
      return configuration instanceof Map ? configuration : new Map(Object.entries(configuration ?? {})) }),
    Device: prop('o', () => String(get_transport().device ?? '')), UUID: prop('s', () => String(get_transport().uuid ?? '')),
    Volume: prop('q', () => clamp_volume(get_transport().volume ?? 0), (value) => { const transport = get_transport()
      const next = Number(value)
      if (!Number.isInteger(next) || next < 0 || next > VOLUME_MAX) { return bluez_error('InvalidArguments', `volume must be 0..${VOLUME_MAX}`) }
      if (typeof transport.set_volume === 'function') { const result = transport.set_volume(next)
        if (result instanceof Error) return result } else { transport.volume = next }
      return null }), Delay: prop('q', () => Math.max(0, Math.min(0xffff, Number(get_transport().delay ?? 0)))),
    Endpoint: prop('o', () => String(get_transport().endpoint ?? '')), }, methods: { Acquire: method('', 'hq', async () => { const transport = get_transport()
      const acquired = typeof transport.acquire === 'function' ? await Promise.resolve().then(() => transport.acquire()).catch(the_error)
        : (transport.fd !== undefined ? { fd: transport.fd, volume: transport.volume } : new Error('media: no transport fd'))
      if (acquired instanceof Error) return acquired
      const fd = Number(acquired?.fd ?? acquired)
      if (!Number.isInteger(fd) || fd < 0) return bluez_error('Failed', 'no transport fd available')
      const volume = clamp_volume(acquired?.volume ?? transport.volume ?? 0)
      if (typeof transport.set_state === 'function') transport.set_state('active')
      return { signature: 'hq', body: [0, volume], fds: [fd] } }), TryAcquire: method('', 'h', async () => { const transport = get_transport()
      if (transport.state === 'pending') return bluez_error('NotAvailable', 'transport is pending')
      const acquired = typeof transport.try_acquire === 'function' ? await Promise.resolve().then(() => transport.try_acquire()).catch(the_error)
        : (typeof transport.acquire === 'function' ? await Promise.resolve().then(() => transport.acquire()).catch(the_error) : (transport.fd !== undefined ? { fd: transport.fd } : new Error('media: no transport fd')))
      if (acquired instanceof Error) return acquired
      const fd = Number(acquired?.fd ?? acquired)
      if (!Number.isInteger(fd) || fd < 0) return bluez_error('NotAvailable', 'no transport fd available')
      if (typeof transport.set_state === 'function') transport.set_state('active')
      return { signature: 'h', body: [0], fds: [fd] } }), Release: method('', '', () => { const transport = get_transport()
      const result = typeof transport.release === 'function' ? transport.release() : null
      if (result instanceof Error) return result
      if (typeof transport.set_state === 'function') transport.set_state('idle')
      return null }), }, signals: {}, })
export const media_control_interface = (get_record, controller = null) => { const dispatch = (name) => () => { const hook = typeof controller?.[name] === 'function' ? controller[name] : null
    if (hook === null) return not_supported(`MediaControl1.${name}`)
    return Promise.resolve().then(() => hook()).then((result) => (result instanceof Error ? result : null)).catch(the_error) }
  const control_method = (name) => method('', '', dispatch(name))
  return { managed: true, properties: { Connected: prop('b', () => get_record().connected === true) }, methods: { Play: control_method('play'), Pause: control_method('pause'), Stop: control_method('stop'), Next: control_method('next'),
      Previous: control_method('previous'), VolumeUp: control_method('volume_up'), VolumeDown: control_method('volume_down'), }, signals: {}, } }
const track_map = (track) => { if (!(track instanceof Map)) return new Map()
  const out = new Map()
  for (const [key, value] of track) { if (typeof value === 'object' && value !== null && 'signature' in value) out.set(key, value)
    else if (typeof value === 'string') out.set(key, { signature: 's', value })
    else if (typeof value === 'number') out.set(key, { signature: 'u', value }) }
  return out }
export const media_player_interface = (get_state) => ({ managed: true, properties: { Equalizer: prop('s', () => String(get_state().equalizer ?? 'off')), Repeat: prop('s', () => String(get_state().repeat ?? 'off')),
    Shuffle: prop('s', () => String(get_state().shuffle ?? 'off')), Scan: prop('s', () => String(get_state().scan ?? 'off')),
    Status: prop('s', () => String(get_state().status ?? 'stopped')), Position: prop('u', () => Math.max(0, Number(get_state().position ?? 0) >>> 0)),
    Track: prop('a{sv}', () => track_map(get_state().track)), Device: prop('o', () => String(get_state().device ?? '')), }, methods: {}, signals: {},
})
