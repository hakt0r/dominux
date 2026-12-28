// bt_policy — A2DP endpoint descriptors, SBC capability choice and route/default policy.

import {
  CHANNEL_POSITION_FRONT_LEFT,
  CHANNEL_POSITION_FRONT_RIGHT,
  CHANNEL_POSITION_MONO,
  SAMPLE_S16LE,
} from './pulse/constants.js'

export const A2DP_SOURCE_UUID = '0000110a-0000-1000-8000-00805f9b34fb'
export const A2DP_SINK_UUID = '0000110b-0000-1000-8000-00805f9b34fb'
export const SBC_CODEC = 0x00
export const DEFAULT_SBC_CAPABILITIES = Object.freeze([0x3f, 0xff, 0x02, 0x35])
export const DEFAULT_POLICY = 'prefer'
export const POLICIES = Object.freeze(['none', 'prefer', 'always'])
export const BT_ROLES = Object.freeze(['source', 'sink'])

const as_bytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (Array.isArray(value)) return Uint8Array.from(value)
  return null
}

const property_value = (properties, name) => {
  const entry = properties instanceof Map ? properties.get(name) : properties?.[name]
  if (entry === null || entry === undefined) return undefined
  return typeof entry === 'object' && 'value' in entry ? entry.value : entry
}

export const property_text = (properties, name) => {
  const value = property_value(properties, name)
  return typeof value === 'string' ? value : ''
}

export const select_sbc_properties = (role, properties, local = DEFAULT_SBC_CAPABILITIES) =>
  endpoint_properties(role, select_sbc_capabilities(property_value(properties, 'Capabilities'), local))

export const endpoint_record_name = (record) => {
  if (typeof record?.nodeName === 'string' && record.nodeName !== '') return record.nodeName
  const role = record?.direction === 'capture' ? 'sink' : 'source'
  return node_name(role, String(record?.properties?.['bluetooth.device'] ?? ''))
}

export const endpoint_uuid = (role) => (role === 'source' ? A2DP_SOURCE_UUID : A2DP_SINK_UUID)
export const endpoint_path = (role, base = '/org/dominux/audio/a2dp') =>
  `${base}/${role === 'source' ? 'source' : 'sink'}`

export const endpoint_properties = (role, capabilities = DEFAULT_SBC_CAPABILITIES) => {
  const caps = as_bytes(capabilities) ?? Uint8Array.from(DEFAULT_SBC_CAPABILITIES)
  return new Map([
    ['UUID', { signature: 's', value: endpoint_uuid(role) }],
    ['Codec', { signature: 'y', value: SBC_CODEC }],
    ['Capabilities', { signature: 'ay', value: caps }],
  ])
}

const choose_byte = (local, remote, mask) => local & remote & mask
const choose_bitpool_min = (local, remote) => Math.max(local, remote)
const choose_bitpool_max = (local, remote) => Math.min(local, remote)

export const select_sbc_capabilities = (remote, local = DEFAULT_SBC_CAPABILITIES) => {
  let bytes = as_bytes(remote)
  if (bytes === null) return Uint8Array.from(local)
  if (bytes.length === 6) bytes = bytes.subarray(2)
  if (bytes.length !== 4) return Uint8Array.from(local)
  const base = Uint8Array.from(local)
  const frequency = choose_byte(base[0], bytes[0], 0xf0)
  const channel = choose_byte(base[0], bytes[0], 0x0f)
  const block = choose_byte(base[1], bytes[1], 0xf0)
  const subband = choose_byte(base[1], bytes[1], 0x0c)
  const allocation = choose_byte(base[1], bytes[1], 0x03)
  const byte0 = frequency | channel
  const byte1 = block | subband | allocation
  if (byte0 === 0 || byte1 === 0) return Uint8Array.from(local)
  const min = choose_bitpool_min(base[2], bytes[2])
  const max = choose_bitpool_max(base[3], bytes[3])
  if (min > max) return Uint8Array.from(local)
  return Uint8Array.of(byte0, byte1, min, max)
}

export const address_from_transport_path = (path) => {
  const match = /dev_([0-9A-Fa-f]{2}(?:_[0-9A-Fa-f]{2}){5})/.exec(String(path ?? ''))
  return match === null ? '' : match[1].toUpperCase().replace(/_/g, ':')
}

export const node_name = (role, address) => {
  const token = String(address ?? '').toLowerCase().replace(/:/g, '_')
  if (role === 'source') return `bluez_sink.a2dp_source.${token}`
  return `bluez_source.a2dp_sink.${token}`
}

export const node_kind = (role) => (role === 'source' ? 'sink' : 'source')
export const is_bt_node = (name) => typeof name === 'string' && name.startsWith('bluez_')

export const normalize_policy = (value) =>
  typeof value === 'string' && POLICIES.includes(value) ? value : DEFAULT_POLICY

export const should_select_default = ({ policy = DEFAULT_POLICY, current = '', candidate = '' }) => {
  const chosen = normalize_policy(policy)
  if (candidate === '' || chosen === 'none') return false
  if (chosen === 'always') return true
  return current === '' || is_bt_node(current) || current === candidate
}

export const channel_map_for = (channels) => ({
  channels,
  positions: channels === 1
    ? [CHANNEL_POSITION_MONO]
    : [CHANNEL_POSITION_FRONT_LEFT, CHANNEL_POSITION_FRONT_RIGHT],
})

export const sound_record_request = (record, address = '') => {
  const target = address !== '' ? address : String(record?.properties?.['bluetooth.device'] ?? '')
  const name = typeof record?.nodeName === 'string' && record.nodeName !== ''
    ? record.nodeName
    : node_name(record?.direction === 'capture' ? 'sink' : 'source', target)
  const channels = Number.isInteger(record?.channels) ? record.channels : 2
  const rate = Number.isInteger(record?.rate) ? record.rate : 44100
  return {
    kind: record?.direction === 'capture' ? 'source' : 'sink',
    request: {
      name,
      description: target === '' ? 'Bluetooth Audio' : `Bluetooth Audio (${target})`,
      driver: 'bluez-a2dp',
      sample_spec: { format: SAMPLE_S16LE, channels, rate },
      channel_map: channel_map_for(channels),
      volume: 1,
      mute: false,
      latency: 0,
      state: 3,
      ports: [],
      active_port: null,
    },
  }
}

export const parse_transport_reply = (reply) => {
  if (reply instanceof Error) return reply
  const body = Array.isArray(reply?.body) ? reply.body : (Array.isArray(reply) ? reply : [])
  const fds = Array.isArray(reply?.fds) ? reply.fds : []
  const fd = fds.length > 0 ? Number(fds[0]) : Number(body[0])
  if (!Number.isInteger(fd) || fd < 0) return new Error('audio: Bluetooth transport returned no fd')
  const volume = Number(body[1])
  return { fd, volume: Number.isFinite(volume) ? Math.max(0, Math.min(127, Math.round(volume))) : 0 }
}


