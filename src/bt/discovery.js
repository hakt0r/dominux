import { DISCOV_TYPE, start_discovery, stop_discovery } from './mgmt/ops.js'
import { bluez_error } from './dbus/names.js'

export const DISCOVERY_FILTERS = Object.freeze([
  'UUIDs', 'RSSI', 'Pathloss', 'Transport', 'DuplicateData', 'Discoverable', 'Pattern',
])

const TRANSPORT_TYPES = Object.freeze({
  auto: DISCOV_TYPE.INTERLEAVED,
  bredr: DISCOV_TYPE.BREDR,
  le: DISCOV_TYPE.LE,
})

const default_filter = () => ({
  transport: 'auto',
  uuids: [],
  rssi: null,
  pathloss: null,
  pattern: '',
  discoverable: false,
  duplicate_data: false,
})

const unwrap = (value) =>
  value !== null && typeof value === 'object' && typeof value.signature === 'string' && 'value' in value ? value.value : value

const entries_of = (input) => {
  if (input === null || input === undefined) return []
  if (input instanceof Map) return [...input.entries()]
  if (typeof input === 'object' && !Array.isArray(input)) return Object.entries(input)
  return null
}

const parse_uuid_list = (value) =>
  Array.isArray(value) ? value.map((entry) => String(entry).toLowerCase()).filter((entry) => entry !== '') : null

const apply_entry = (filter, key, raw) => {
  const value = unwrap(raw)
  if (key === 'Transport') {
    if (typeof value !== 'string' || !Object.hasOwn(TRANSPORT_TYPES, value)) {
      return bluez_error('InvalidArguments', `invalid Transport filter ${JSON.stringify(value)}`)
    }
    filter.transport = value
    return null
  }
  if (key === 'UUIDs') {
    const uuids = parse_uuid_list(value)
    if (uuids === null) return bluez_error('InvalidArguments', 'UUIDs must be a list of strings')
    filter.uuids = uuids
    return null
  }
  if (key === 'RSSI') {
    if (!Number.isInteger(value)) return bluez_error('InvalidArguments', 'RSSI must be an integer')
    filter.rssi = value
    return null
  }
  if (key === 'Pathloss') {
    if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
      return bluez_error('InvalidArguments', 'Pathloss must be an unsigned integer')
    }
    filter.pathloss = value
    return null
  }
  if (key === 'Pattern') {
    if (typeof value !== 'string') return bluez_error('InvalidArguments', 'Pattern must be a string')
    filter.pattern = value
    return null
  }
  if (key === 'Discoverable') {
    if (typeof value !== 'boolean') return bluez_error('InvalidArguments', 'Discoverable must be a boolean')
    filter.discoverable = value
    return null
  }
  if (key === 'DuplicateData') {
    if (typeof value !== 'boolean') return bluez_error('InvalidArguments', 'DuplicateData must be a boolean')
    filter.duplicate_data = value
    return null
  }
  return bluez_error('InvalidArguments', `unknown discovery filter ${key}`)
}

export const parse_discovery_filter = (input) => {
  const entries = entries_of(input)
  if (entries === null) return bluez_error('InvalidArguments', 'discovery filter must be a dict')
  const filter = default_filter()
  for (const [key, value] of entries) {
    const failure = apply_entry(filter, String(key), value)
    if (failure instanceof Error) return failure
  }
  return filter
}

const transport_matches = (transport, address_type) => {
  if (transport === 'auto') return true
  if (transport === 'bredr') return Number(address_type) === 0
  return Number(address_type) !== 0
}

const candidate_of = (event, parsed) => {
  const uuids = parsed === null || parsed === undefined
    ? []
    : [...(parsed.uuids16 ?? []), ...(parsed.uuids32 ?? []), ...(parsed.uuids128 ?? [])].map((entry) => String(entry).toLowerCase())
  const rssi = typeof event.rssi === 'number' ? event.rssi : null
  const tx_power = parsed?.tx_power ?? null
  const pathloss = typeof event.pathloss === 'number'
    ? event.pathloss
    : (tx_power !== null && rssi !== null ? tx_power - rssi : null)
  return {
    address: String(event.address ?? '').toLowerCase(),
    name: String(parsed?.name ?? '').toLowerCase(),
    address_type: event.address_type ?? 0,
    uuids,
    rssi,
    pathloss,
    flags: parsed?.flags ?? null,
  }
}

const filter_matches = (filter, candidate) => {
  if (!transport_matches(filter.transport, candidate.address_type)) return false
  if (filter.rssi !== null && (candidate.rssi === null || candidate.rssi < filter.rssi)) return false
  if (filter.pathloss !== null && (candidate.pathloss === null || candidate.pathloss > filter.pathloss)) return false
  if (filter.uuids.length > 0 && !candidate.uuids.some((uuid) => filter.uuids.includes(uuid))) return false
  if (filter.pattern !== '') {
    const pattern = filter.pattern.toLowerCase()
    if (!candidate.address.startsWith(pattern) && !candidate.name.startsWith(pattern)) return false
  }
  if (filter.discoverable && (candidate.flags === null || (candidate.flags & 0x03) === 0)) return false
  return true
}

const signature_of = (event, parsed, candidate) => [
  candidate.address,
  candidate.rssi,
  candidate.flags,
  candidate.name,
  candidate.uuids.join(','),
  String(parsed?.device_class ?? ''),
  String(parsed?.appearance ?? ''),
  String(parsed?.le_address?.address ?? ''),
].join('|')

export const create_discovery = ({ index, request, now = Date.now } = {}) => {
  const sessions = new Map()
  const seen = new Map()
  let current_type = null

  const active_sessions = () => [...sessions.values()].filter((session) => session.active)

  const effective_type = () => {
    const active = active_sessions()
    if (active.length === 0) return null
    return active.reduce((mask, session) => mask | (TRANSPORT_TYPES[session.filter.transport] ?? DISCOV_TYPE.INTERLEAVED), 0)
  }

  const ensure_type = async () => {
    const desired = effective_type()
    if (desired === current_type) return null
    if (current_type !== null) {
      const stopped = await request(stop_discovery(index, current_type))
      if (stopped instanceof Error) return stopped
      current_type = null
    }
    if (desired === null) {
      seen.clear()
      return null
    }
    const started = await request(start_discovery(index, desired))
    if (started instanceof Error) return started
    current_type = desired
    return null
  }

  const start = async (sender) => {
    const existing = sessions.get(sender)
    if (existing?.active === true) return bluez_error('AlreadyExists', 'Discovery already started')
    const session = existing ?? { sender, active: false, filter: default_filter(), created_at: now() }
    session.active = true
    session.started_at = now()
    sessions.set(sender, session)
    const was_idle = current_type === null
    const failure = await ensure_type()
    if (failure instanceof Error) {
      session.active = false
      if (active_sessions().length === 0) sessions.delete(session.sender)
      return failure
    }
    if (was_idle) seen.clear()
    return null
  }

  const stop = async (sender) => {
    const session = sessions.get(sender)
    if (session === undefined || session.active !== true) return bluez_error('Failed', 'No discovery started')
    sessions.delete(sender)
    const failure = await ensure_type()
    return failure instanceof Error ? failure : null
  }

  const set_filter = async (sender, input) => {
    const filter = parse_discovery_filter(input)
    if (filter instanceof Error) return filter
    const existing = sessions.get(sender)
    const session = existing ?? { sender, active: false, filter, created_at: now() }
    session.filter = filter
    sessions.set(sender, session)
    if (!session.active) return null
    const failure = await ensure_type()
    return failure instanceof Error ? failure : null
  }

  const disconnect = (sender) => {
    const session = sessions.get(sender)
    if (session === undefined) return Promise.resolve(null)
    sessions.delete(sender)
    if (!session.active) return Promise.resolve(null)
    return ensure_type().then((failure) => (failure instanceof Error ? failure : null))
  }

  const accepts = (event, parsed = null) => {
    const active = active_sessions()
    const candidates = active.length > 0 ? active : [...sessions.values()]
    if (candidates.length === 0) return true
    const candidate = candidate_of(event, parsed)
    const matching = candidates.filter((session) => filter_matches(session.filter, candidate))
    if (matching.length === 0) return false
    if (matching.some((session) => session.filter.duplicate_data === true)) {
      seen.set(candidate.address, signature_of(event, parsed, candidate))
      return true
    }
    const signature = signature_of(event, parsed, candidate)
    if (seen.get(candidate.address) === signature) return false
    seen.set(candidate.address, signature)
    return true
  }

  return {
    start,
    stop,
    set_filter,
    disconnect,
    accepts,
    filters: () => [...DISCOVERY_FILTERS],
    active: () => active_sessions().map((session) => session.sender),
    filter_for: (sender) => sessions.get(sender)?.filter ?? null,
    current_type: () => current_type,
    request_type: () => effective_type(),
  }
}
