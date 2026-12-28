import { bluez_error } from './names.js'
import { VOLUME_MAX, clamp_volume } from '../profiles/a2dp/sound.js'

const EMPTY = new Uint8Array(0)
const the_error = (error) => error

const not_supported = (what = 'media control') => bluez_error('NotSupported', `${what} is not implemented`)

const method = (input, output, handler) => ({ in: input, out: output, handler })

const map_get = (properties, name) => {
  if (properties instanceof Map) return properties.get(name)
  if (properties !== null && typeof properties === 'object') return properties[name]
  return undefined
}

const variant_value = (properties, name) => {
  const entry = map_get(properties, name)
  if (entry === null || entry === undefined) return undefined
  if (typeof entry === 'object' && 'value' in entry) return entry.value
  return entry
}

const as_bytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (Array.isArray(value)) return Uint8Array.from(value)
  return null
}

const as_property_map = (value) => {
  if (value instanceof Map) return value
  if (value === null || typeof value !== 'object') return new Map()
  const out = new Map()
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== null && typeof entry === 'object' && 'signature' in entry && 'value' in entry) out.set(key, entry)
    else if (typeof entry === 'string') out.set(key, { signature: 's', value: entry })
    else if (typeof entry === 'boolean') out.set(key, { signature: 'b', value: entry })
    else if (Number.isInteger(entry)) out.set(key, { signature: 'u', value: entry })
    else if (entry instanceof Uint8Array) out.set(key, { signature: 'ay', value: entry })
  }
  return out
}

const configured_reply = (signature, value, fallback) => {
  if (value instanceof Error) return value
  if (value !== null && typeof value === 'object' && 'signature' in value && 'body' in value) return value
  if (signature === 'ay') return { signature, body: [as_bytes(value) ?? fallback] }
  return { signature, body: [as_property_map(value)] }
}

const uuid_of = (properties) => {
  const value = variant_value(properties, 'UUID')
  return typeof value === 'string' ? value : null
}

const codec_of = (properties) => {
  const value = variant_value(properties, 'Codec')
  return Number.isInteger(value) ? value & 0xff : null
}

const capabilities_of = (properties) => as_bytes(variant_value(properties, 'Capabilities'))

const endpoint_from = (path, properties) => {
  const uuid = uuid_of(properties)
  if (typeof path !== 'string' || !path.startsWith('/') || uuid === null) {
    return bluez_error('InvalidArguments', 'endpoint requires an object path and UUID')
  }
  const codec = codec_of(properties)
  if (codec === null) return bluez_error('InvalidArguments', 'endpoint requires a Codec byte')
  const capabilities = capabilities_of(properties)
  if (capabilities === null) return bluez_error('InvalidArguments', 'endpoint requires Capabilities bytes')
  return { path, uuid, codec, capabilities }
}

export const media1_interface = ({
  register_endpoint = null,
  unregister_endpoint = null,
  register_application = null,
  unregister_application = null,
} = {}) => ({
  properties: {},
  methods: {
    RegisterEndpoint: method('oa{sv}', '', (message) => {
      if (typeof register_endpoint !== 'function') return not_supported('RegisterEndpoint')
      const [path, properties] = message.body ?? []
      const endpoint = endpoint_from(path, properties)
      if (endpoint instanceof Error) return endpoint
      return Promise.resolve().then(() => register_endpoint(endpoint, properties)).catch(the_error)
    }),
    UnregisterEndpoint: method('o', '', (message) => {
      if (typeof unregister_endpoint !== 'function') return not_supported('UnregisterEndpoint')
      const [path] = message.body ?? []
      return Promise.resolve().then(() => unregister_endpoint(String(path ?? ''))).catch(the_error)
    }),
    RegisterApplication: method('oa{sv}', '', (message) => {
      if (typeof register_application !== 'function') return not_supported('RegisterApplication')
      const [path, properties] = message.body ?? []
      if (typeof path !== 'string' || !path.startsWith('/')) {
        return bluez_error('InvalidArguments', 'application requires an object path')
      }
      return Promise.resolve().then(() => register_application(String(path), properties)).catch(the_error)
    }),
    UnregisterApplication: method('o', '', (message) => {
      if (typeof unregister_application !== 'function') return not_supported('UnregisterApplication')
      const [path] = message.body ?? []
      return Promise.resolve().then(() => unregister_application(String(path ?? ''))).catch(the_error)
    }),
  },
  signals: {},
})

export const media_endpoint_interface = (endpoint = {}) => ({
  properties: {},
  methods: {
    SelectConfiguration: method('ay', 'ay', (message) => {
      const capabilities = as_bytes(message.body?.[0] ?? EMPTY)
      if (capabilities === null || typeof endpoint.select_configuration !== 'function') {
        return bluez_error('NotSupported', 'SelectConfiguration is not implemented')
      }
      return Promise.resolve()
        .then(() => endpoint.select_configuration(capabilities))
        .then((selected) => configured_reply('ay', selected, EMPTY))
        .catch(the_error)
    }),
    SelectProperties: method('a{sv}', 'a{sv}', (message) => {
      if (typeof endpoint.select_properties !== 'function') {
        return bluez_error('NotSupported', 'SelectProperties is not implemented')
      }
      const properties = message.body?.[0] ?? new Map()
      return Promise.resolve()
        .then(() => endpoint.select_properties(properties))
        .then((selected) => configured_reply('a{sv}', selected, new Map()))
        .catch(the_error)
    }),
    SetConfiguration: method('oa{sv}', '', (message) => {
      if (typeof endpoint.set_configuration !== 'function') return not_supported('SetConfiguration')
      const [transport, properties] = message.body ?? []
      return Promise.resolve().then(() => endpoint.set_configuration(String(transport ?? ''), properties)).catch(the_error)
    }),
    ClearConfiguration: method('o', '', (message) => {
      if (typeof endpoint.clear_configuration !== 'function') return null
      const [transport] = message.body ?? []
      return Promise.resolve().then(() => endpoint.clear_configuration(String(transport ?? ''))).catch(the_error)
    }),
    Release: method('', '', () => {
      if (typeof endpoint.release !== 'function') return null
      return Promise.resolve().then(() => endpoint.release()).catch(the_error)
    }),
  },
  signals: {},
})

export const media_transport_interface = (get_transport) => ({
  properties: {
    State: { signature: 's', get: () => String(get_transport().state ?? 'idle') },
    Codec: { signature: 'y', get: () => Number(get_transport().codec ?? 0) & 0xff },
    Configuration: {
      signature: 'a{sv}',
      get: () => (get_transport().configuration instanceof Map
        ? get_transport().configuration
        : new Map(Object.entries(get_transport().configuration ?? {}))),
    },
    Device: { signature: 'o', get: () => String(get_transport().device ?? '') },
    UUID: { signature: 's', get: () => String(get_transport().uuid ?? '') },
    Volume: {
      signature: 'q',
      get: () => clamp_volume(get_transport().volume ?? 0),
      set: (value) => {
        const transport = get_transport()
        const next = Number(value)
        if (!Number.isInteger(next) || next < 0 || next > VOLUME_MAX) {
          return bluez_error('InvalidArguments', `volume must be 0..${VOLUME_MAX}`)
        }
        if (typeof transport.set_volume === 'function') {
          const result = transport.set_volume(next)
          if (result instanceof Error) return result
        } else {
          transport.volume = next
        }
        return null
      },
    },
    Delay: { signature: 'q', get: () => Math.max(0, Math.min(0xffff, Number(get_transport().delay ?? 0))) },
    Endpoint: { signature: 'o', get: () => String(get_transport().endpoint ?? '') },
  },
  methods: {
    Acquire: method('', 'hq', async () => {
      const transport = get_transport()
      const acquired = typeof transport.acquire === 'function'
        ? await Promise.resolve().then(() => transport.acquire()).catch(the_error)
        : (transport.fd !== undefined ? { fd: transport.fd, volume: transport.volume } : new Error('media: no transport fd'))
      if (acquired instanceof Error) return acquired
      const fd = Number(acquired?.fd ?? acquired)
      if (!Number.isInteger(fd) || fd < 0) return bluez_error('Failed', 'no transport fd available')
      const volume = clamp_volume(acquired?.volume ?? transport.volume ?? 0)
      if (typeof transport.set_state === 'function') transport.set_state('active')
      return { signature: 'hq', body: [0, volume], fds: [fd] }
    }),
    TryAcquire: method('', 'h', async () => {
      const transport = get_transport()
      if (transport.state === 'pending') return bluez_error('NotAvailable', 'transport is pending')
      const acquired = typeof transport.try_acquire === 'function'
        ? await Promise.resolve().then(() => transport.try_acquire()).catch(the_error)
        : (typeof transport.acquire === 'function'
          ? await Promise.resolve().then(() => transport.acquire()).catch(the_error)
          : (transport.fd !== undefined ? { fd: transport.fd } : new Error('media: no transport fd')))
      if (acquired instanceof Error) return acquired
      const fd = Number(acquired?.fd ?? acquired)
      if (!Number.isInteger(fd) || fd < 0) return bluez_error('NotAvailable', 'no transport fd available')
      if (typeof transport.set_state === 'function') transport.set_state('active')
      return { signature: 'h', body: [0], fds: [fd] }
    }),
    Release: method('', '', () => {
      const transport = get_transport()
      const result = typeof transport.release === 'function' ? transport.release() : null
      if (result instanceof Error) return result
      if (typeof transport.set_state === 'function') transport.set_state('idle')
      return null
    }),
  },
  signals: {},
})

export const media_control_interface = (get_record, controller = null) => {
  const dispatch = (name) => () => {
    const hook = typeof controller?.[name] === 'function' ? controller[name] : null
    if (hook === null) return not_supported(`MediaControl1.${name}`)
    return Promise.resolve().then(() => hook()).then((result) => (result instanceof Error ? result : null)).catch(the_error)
  }
  const control_method = (name) => method('', '', dispatch(name))
  return {
    managed: true,
    properties: {
      Connected: { signature: 'b', get: () => get_record().connected === true },
    },
    methods: {
      Play: control_method('play'),
      Pause: control_method('pause'),
      Stop: control_method('stop'),
      Next: control_method('next'),
      Previous: control_method('previous'),
      VolumeUp: control_method('volume_up'),
      VolumeDown: control_method('volume_down'),
    },
    signals: {},
  }
}

const track_map = (track) => {
  if (!(track instanceof Map)) return new Map()
  const out = new Map()
  for (const [key, value] of track) {
    if (typeof value === 'object' && value !== null && 'signature' in value) out.set(key, value)
    else if (typeof value === 'string') out.set(key, { signature: 's', value })
    else if (typeof value === 'number') out.set(key, { signature: 'u', value })
  }
  return out
}

export const media_player_interface = (get_state) => ({
  managed: true,
  properties: {
    Equalizer: { signature: 's', get: () => String(get_state().equalizer ?? 'off') },
    Repeat: { signature: 's', get: () => String(get_state().repeat ?? 'off') },
    Shuffle: { signature: 's', get: () => String(get_state().shuffle ?? 'off') },
    Scan: { signature: 's', get: () => String(get_state().scan ?? 'off') },
    Status: { signature: 's', get: () => String(get_state().status ?? 'stopped') },
    Position: { signature: 'u', get: () => Math.max(0, Number(get_state().position ?? 0) >>> 0) },
    Track: { signature: 'a{sv}', get: () => track_map(get_state().track) },
    Device: { signature: 'o', get: () => String(get_state().device ?? '') },
  },
  methods: {},
  signals: {},
})
