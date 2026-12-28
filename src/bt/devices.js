import { parse_eir } from './eir.js'
import { normalize_address } from './store.js'

export const DEVICE_SIGNATURES = Object.freeze({
  Address: 's',
  AddressType: 's',
  Name: 's',
  Alias: 's',
  Icon: 's',
  Class: 'u',
  Appearance: 'q',
  UUIDs: 'as',
  Paired: 'b',
  Bonded: 'b',
  Connected: 'b',
  Trusted: 'b',
  Blocked: 'b',
  WakeAllowed: 'b',
  Adapter: 'o',
  LegacyPairing: 'b',
  RSSI: 'n',
  TxPower: 'n',
  ServicesResolved: 'b',
  AdvertisingFlags: 'ay',
  AdvertisingData: 'a{qv}',
  Modalias: 's',
})

const AUDIO_ICONS = Object.freeze(['audio-headset', 'audio-headphones', 'audio-card', 'audio-speakers'])
const BASE_SUFFIX = '-0000-1000-8000-00805f9b34fb'
const AUDIO_UUIDS = Object.freeze([
  `00001108${BASE_SUFFIX}`,
  `0000111e${BASE_SUFFIX}`,
  `0000110a${BASE_SUFFIX}`,
  `0000110b${BASE_SUFFIX}`,
  `0000110d${BASE_SUFFIX}`,
])

const ENCODER = new TextEncoder()
const lower = (value) => String(value ?? '').toLowerCase()
const upper = (value) => String(value ?? '').toUpperCase()
const text = (value) => String(value ?? '').trim()
const compact = (value) => lower(value).replace(/-/g, '')

const appearance_icon = (appearance) => {
  if (appearance === 0x03c1) return 'input-keyboard'
  if (appearance === 0x03c2) return 'input-mouse'
  if (appearance === 0x03c3 || appearance === 0x03c4) return 'input-gaming'
  if (appearance === 0x000a || (appearance >= 0x0200 && appearance <= 0x027f)) return 'phone'
  if (appearance === 0x0940 || appearance === 0x0941 || appearance === 0x0944) return 'audio-headset'
  return null
}

const uuid_icon = (uuids) => {
  const compact_uuids = uuids.map(compact)
  if (compact_uuids.some((uuid) => uuid.startsWith('00001812') || uuid.startsWith('00001124'))) return 'input-keyboard'
  if (compact_uuids.some((uuid) => uuid.startsWith('00001108') || uuid.startsWith('0000111e'))) return 'audio-headset'
  if (compact_uuids.some((uuid) => uuid.startsWith('0000110a') || uuid.startsWith('0000110b') || uuid.startsWith('0000110d'))) return 'audio-card'
  if (compact_uuids.some((uuid) => uuid.startsWith('0000110f'))) return 'input-gaming'
  if (compact_uuids.some((uuid) => uuid.startsWith('00001112') || uuid.startsWith('00001203'))) return 'phone'
  return null
}

const class_icon = (cod) => {
  const major = (cod >> 8) & 0x1f
  const minor = (cod >> 2) & 0x3f
  if (major === 0x01) return 'computer'
  if (major === 0x02) return 'phone'
  if (major === 0x07) return 'audio-headset'
  if (major === 0x04) {
    if (minor === 0x01 || minor === 0x02) return 'audio-headset'
    if (minor === 0x06 || minor === 0x07) return 'audio-headphones'
    if (minor === 0x05 || minor === 0x08) return 'audio-speakers'
    return 'audio-card'
  }
  if (major !== 0x05) return null
  if (minor === 0x30 || minor === 0x10) return 'input-keyboard'
  if (minor === 0x20) return 'input-mouse'
  if (minor === 0x04 || minor === 0x08) return 'input-gaming'
  return null
}

export const icon_of = ({ class: cod = 0, uuids = [], appearance = null } = {}) =>
  appearance_icon(appearance) ?? class_icon(Number(cod) || 0) ?? uuid_icon(uuids) ?? ''

export const is_audio_device = (record) =>
  AUDIO_ICONS.some((icon) => record.icon === icon || record.icon.startsWith(`${icon}-`)) ||
  record.uuids.some((uuid) => AUDIO_UUIDS.includes(lower(uuid)))

export const address_type_text = (type) => (Number(type) === 2 ? 'random' : 'public')

const alias_of = (record) => record.alias_override || record.name || record.address

const ad_variant = (bytes) => ({ signature: 'ay', value: bytes })

const advertising_data_of = (parsed) => {
  const map = new Map()
  if (parsed.flags !== null && parsed.flags !== undefined) map.set(0x01, ad_variant(Uint8Array.of(parsed.flags)))
  if (parsed.name_complete) map.set(0x09, ad_variant(ENCODER.encode(parsed.name_complete)))
  else if (parsed.name_short) map.set(0x08, ad_variant(ENCODER.encode(parsed.name_short)))
  if (parsed.tx_power !== null && parsed.tx_power !== undefined) {
    map.set(0x0a, ad_variant(Uint8Array.of(parsed.tx_power & 0xff)))
  }
  if (parsed.device_class !== null && parsed.device_class !== undefined) {
    const cod = parsed.device_class
    map.set(0x0d, ad_variant(Uint8Array.of(cod & 0xff, (cod >> 8) & 0xff, (cod >> 16) & 0xff)))
  }
  if (parsed.appearance !== null && parsed.appearance !== undefined) {
    map.set(0x19, ad_variant(Uint8Array.of(parsed.appearance & 0xff, (parsed.appearance >> 8) & 0xff)))
  }
  for (const element of parsed.unknown ?? []) map.set(element.type, ad_variant(element.data))
  return map.size > 0 ? map : null
}

export const device_properties = (record) => {
  const properties = {
    Address: record.address,
    AddressType: address_type_text(record.address_type),
    Alias: alias_of(record),
    Paired: record.paired === true,
    Bonded: record.bonded === true,
    Connected: record.connected === true,
    Trusted: record.trusted === true,
    Blocked: record.blocked === true,
    WakeAllowed: record.wake_allowed === true,
    Adapter: record.adapter_path,
    LegacyPairing: record.legacy_pairing === true,
    ServicesResolved: record.services_resolved === true,
  }
  if (record.name !== '') properties.Name = record.name
  if (record.icon !== '') properties.Icon = record.icon
  if (record.class !== 0) properties.Class = record.class
  if (record.appearance !== null) properties.Appearance = record.appearance
  if (record.uuids.length > 0) properties.UUIDs = record.uuids
  if (record.rssi !== null) properties.RSSI = record.rssi
  if (record.tx_power !== null) properties.TxPower = record.tx_power
  if (record.modalias !== '') properties.Modalias = record.modalias
  if (record.advertising_flags !== null) properties.AdvertisingFlags = record.advertising_flags
  if (record.advertising_data !== null) properties.AdvertisingData = record.advertising_data
  return properties
}

export const battery_properties = (record) => {
  if (record.battery === null) return null
  const properties = { Percentage: record.battery }
  if (record.battery_charging !== null) properties.Charging = record.battery_charging
  if (record.battery_source !== '') properties.Source = record.battery_source
  return properties
}

const empty_record = (address, adapter_path) => ({
  address,
  address_type: 0,
  adapter_path,
  name: '',
  alias_override: '',
  alias_set: false,
  icon: '',
  class: 0,
  appearance: null,
  uuids: [],
  rssi: null,
  tx_power: null,
  paired: false,
  bonded: false,
  connected: false,
  trusted: false,
  blocked: false,
  wake_allowed: false,
  legacy_pairing: false,
  services_resolved: false,
  advertising_flags: null,
  advertising_data: null,
  modalias: '',
  battery: null,
  battery_charging: null,
  battery_source: '',
  last_seen: 0,
})

const unique_lower = (values) => [...new Set(values.map(lower).filter((value) => value !== ''))]

const eir_fields = (parsed) => {
  if (parsed === null || typeof parsed !== 'object' || parsed instanceof Error) return {}
  const uuids = unique_lower([...(parsed.uuids16 ?? []), ...(parsed.uuids32 ?? []), ...(parsed.uuids128 ?? [])])
  const fields = {}
  const name = text(parsed.name)
  if (name !== '') fields.name = name
  if (uuids.length > 0) fields.uuids = uuids
  if (parsed.device_class !== null && parsed.device_class !== undefined) fields.class = parsed.device_class
  if (parsed.tx_power !== null && parsed.tx_power !== undefined) fields.tx_power = parsed.tx_power
  if (parsed.appearance !== null && parsed.appearance !== undefined) fields.appearance = parsed.appearance
  if (parsed.flags !== null && parsed.flags !== undefined) fields.advertising_flags = Uint8Array.of(parsed.flags)
  const advertising_data = advertising_data_of(parsed)
  if (advertising_data !== null) fields.advertising_data = advertising_data
  return fields
}

export const create_device_registry = ({ adapter_path, now = Date.now } = {}) => {
  const records = new Map()

  const path_of = (address) => `${adapter_path}/dev_${address.replace(/:/g, '_')}`

  const changed_props = (before, after, names) => {
    const previous = before === null ? {} : device_properties(before)
    const next = device_properties(after)
    return names.filter((name) => {
      const left = previous[name]
      const right = next[name]
      if (left instanceof Uint8Array && right instanceof Uint8Array) {
        return left.length !== right.length || !left.every((byte, index) => byte === right[index])
      }
      if (Array.isArray(left) && Array.isArray(right)) {
        return left.length !== right.length || !left.every((value, index) => value === right[index])
      }
      return left !== right
    })
  }

  const commit = (address, previous, record) => {
    records.set(address, record)
    const all = Object.keys(DEVICE_SIGNATURES)
    return {
      record,
      previous,
      created: previous === null,
      changed: changed_props(previous, record, all),
    }
  }

  const update = (address, mutate) => {
    const normalized = normalize_address(address)
    if (normalized === null) return new Error('bt: invalid device address')
    const previous = records.get(normalized) ?? null
    const record = previous === null
      ? empty_record(normalized, adapter_path)
      : { ...previous, uuids: [...previous.uuids] }
    const fields = mutate(record) ?? {}
    Object.assign(record, fields)
    record.address = normalized
    record.adapter_path = adapter_path
    record.uuids = unique_lower(record.uuids)
    if (!record.alias_set) record.alias_override = ''
    if (record.alias_override === '') record.alias_set = false
    record.icon = icon_of({ class: record.class, uuids: record.uuids, appearance: record.appearance })
    return commit(normalized, previous, record)
  }

  const apply_found = (event, parsed = null) => {
    const fields = eir_fields(parsed)
    return update(event.address, (record) => {
      const next = {
        ...fields,
        address_type: event.address_type ?? record.address_type,
        rssi: event.rssi ?? record.rssi,
        last_seen: now(),
      }
      if (fields.uuids !== undefined) next.uuids = unique_lower([...record.uuids, ...fields.uuids])
      return next
    })
  }

  const apply_connected = (event, parsed = null) => {
    const fields = eir_fields(parsed)
    return update(event.address, (record) => ({
      ...fields,
      address_type: event.address_type ?? record.address_type,
      connected: true,
      uuids: fields.uuids === undefined ? record.uuids : unique_lower([...record.uuids, ...fields.uuids]),
      last_seen: now(),
    }))
  }

  const apply_disconnected = (event) =>
    update(event.address, () => ({ connected: false, services_resolved: false }))

  const apply_connect_failed = (event) =>
    update(event.address, () => ({ connected: false, services_resolved: false }))

  const set_paired = (address, { paired = true, bonded = true, legacy_pairing = undefined } = {}) =>
    update(address, () => ({
      paired,
      bonded,
      ...(legacy_pairing === undefined ? {} : { legacy_pairing }),
    }))

  const set_blocked = (address, blocked) => update(address, () => ({ blocked }))

  const set_trusted = (address, trusted) => update(address, () => ({ trusted }))

  const set_wake_allowed = (address, wake_allowed) => update(address, () => ({ wake_allowed }))

  const set_alias = (address, alias) => {
    const trimmed = text(alias)
    return update(address, () => ({
      alias_override: trimmed,
      alias_set: trimmed !== '',
    }))
  }

  const set_services_resolved = (address, resolved) => update(address, () => ({ services_resolved: resolved }))

  const set_battery = (address, percentage, options = {}) => {
    const result = update(address, () => ({
      battery: percentage,
      battery_charging: options.charging ?? null,
      battery_source: options.source ?? '',
    }))
    return result
  }

  const load_record = (stored) => {
    const normalized = normalize_address(stored?.address)
    if (normalized === null) return new Error('bt: invalid stored device address')
    const record = {
      ...empty_record(normalized, adapter_path),
      ...stored,
      address: normalized,
      adapter_path,
      connected: false,
      services_resolved: false,
      alias_set: stored.alias_set ?? (stored.alias_override !== undefined ? stored.alias_override !== '' : false),
      alias_override: stored.alias_override ?? (stored.alias && stored.alias !== stored.name ? stored.alias : ''),
      uuids: unique_lower(Array.isArray(stored.uuids) ? stored.uuids : []),
      class: Number(stored.class) || 0,
      battery: Number.isInteger(stored.battery) ? stored.battery : null,
    }
    record.icon = icon_of({ class: record.class, uuids: record.uuids, appearance: record.appearance })
    records.set(normalized, record)
    return record
  }

  const get = (address) => {
    const normalized = normalize_address(address)
    return normalized === null ? null : records.get(normalized) ?? null
  }

  const get_by_path = (path) => {
    for (const record of records.values()) if (path_of(record.address) === path) return record
    return null
  }

  const remove = (address) => {
    const normalized = normalize_address(address)
    if (normalized === null) return null
    const record = records.get(normalized) ?? null
    if (record !== null) records.delete(normalized)
    return record
  }

  const all = () => [...records.values()]
  const clear = () => records.clear()
  const path_for = (address) => {
    const normalized = normalize_address(address)
    return normalized === null ? null : path_of(normalized)
  }

  return {
    adapter_path,
    path_for,
    get,
    get_by_path,
    all,
    remove,
    clear,
    apply_found,
    apply_connected,
    apply_disconnected,
    apply_connect_failed,
    set_paired,
    set_blocked,
    set_trusted,
    set_wake_allowed,
    set_alias,
    set_services_resolved,
    set_battery,
    load_record,
    update,
  }
}
