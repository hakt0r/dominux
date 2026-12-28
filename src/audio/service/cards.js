// cards — Pulse card/profile/port records derived from engine device metadata.

import { INVALID_INDEX } from '../pulse/constants.js'
import { create_proplist } from '../pulse/proplist.js'

const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const text_of = (value, fallback = '') => (typeof value === 'string' && value !== '' ? value : fallback)
const integer_of = (value, fallback = 0) =>
  Number.isInteger(value) && value >= 0 ? value : fallback
const direction_code = (value) => {
  if (typeof value === 'string') {
    const text = value.toLowerCase()
    if (text === 'output' || text === 'out' || text === 'playback') return 1
    return 0
  }
  const number = Number(value)
  if (!Number.isFinite(number)) return 0
  return number === 1 ? 1 : 0
}

const default_profiles = () => [
  { index: 0, name: 'off', description: 'Off', priority: 0, available: 2, sinks: [], sources: [] },
  { index: 1, name: 'analog-stereo', description: 'Analog Stereo', priority: 100, available: 2, sinks: [], sources: [] },
]

const normalize_profile = (raw, index) => {
  const value = is_object(raw) ? raw : {}
  const index_value = integer_of(value.index, integer_of(value.profile, index))
  return {
    index: index_value,
    name: text_of(value.name, `profile-${index_value}`),
    description: text_of(value.description, text_of(value.name, `Profile ${index_value}`)),
    priority: integer_of(value.priority, 0),
    available: integer_of(value.available, 2),
    sinks: Array.isArray(value.sinks) ? value.sinks.map((entry) => ({ ...entry })) : [],
    sources: Array.isArray(value.sources) ? value.sources.map((entry) => ({ ...entry })) : [],
  }
}

const normalize_port = (raw, index) => {
  const value = is_object(raw) ? raw : {}
  const raw_direction = value.direction
  const engine_direction = Number.isInteger(value.engine_direction)
    ? value.engine_direction
    : raw_direction
  const index_value = integer_of(value.index, index)
  const name = text_of(value.name, `port-${index_value}`)
  return {
    index: index_value,
    direction: direction_code(raw_direction),
    engine_direction: Number.isInteger(engine_direction) ? engine_direction : 0,
    device: integer_of(value.device, 0),
    name,
    description: text_of(value.description, name),
    priority: integer_of(value.priority, 0),
    available: integer_of(value.available, 2),
    active: value.active === true,
    profiles: Array.isArray(value.profiles) ? [...value.profiles] : [],
    availability_group: text_of(value.availability_group, null) ?? null,
    type: integer_of(value.type, 0),
    latency_offset: Number.isFinite(Number(value.latency_offset)) ? Math.trunc(Number(value.latency_offset)) : 0,
  }
}

const card_properties = (device) =>
  create_proplist([
    ['device.description', text_of(device.description, text_of(device.name, 'Sound Card'))],
    ['device.api', 'alsa'],
    ['device.class', 'sound'],
  ])

export const card_from_device = (device, index) => {
  const value = is_object(device) ? device : {}
  const name = text_of(value.name, `alsa_card.${index}`)
  const raw_profiles = Array.isArray(value.profiles) && value.profiles.length > 0
    ? value.profiles
    : default_profiles()
  const profiles = raw_profiles.map((entry, at) => normalize_profile(entry, at))
  const ports = (Array.isArray(value.ports) ? value.ports : []).map((entry, at) => normalize_port(entry, at))
  const wanted_profile = integer_of(value.profile, profiles[0]?.index ?? 0)
  const active_profile = profiles.some((entry) => entry.index === wanted_profile)
    ? wanted_profile
    : profiles[0]?.index ?? 0
  return {
    index,
    name,
    description: text_of(value.description, name),
    device_id: Number.isInteger(value.id) ? value.id : index,
    driver: text_of(value.driver, 'dominux-audio'),
    module: INVALID_INDEX,
    proplist: card_properties(value),
    profiles,
    ports,
    active_profile,
  }
}

export const install_cards = (state, devices = []) => {
  state.cards.clear()
  state.next.card = 0
  for (const device of Array.isArray(devices) ? devices : []) {
    if (!is_object(device)) continue
    const index = state.next.card
    state.next.card += 1
    state.cards.set(index, card_from_device(device, index))
  }
}

export const sync_cards = (state, devices = []) => {
  const list = (Array.isArray(devices) ? devices : []).filter(is_object)
  const existing_by_name = new Map([...state.cards.values()].map((card) => [card.name, card]))
  const next_cards = new Map()
  const next_by_name = new Map()
  const added = []
  const changed = []
  const removed = [...state.cards.values()].map((card) => ({ index: card.index, name: card.name }))
  for (const device of list) {
    const name = text_of(device.name, '')
    const current = existing_by_name.get(name) ?? null
    const index = current === null ? state.next.card : current.index
    if (current === null) state.next.card += 1
    const card = card_from_device(device, index)
    next_cards.set(index, card)
    next_by_name.set(card.name, card)
    if (current === null) added.push(card)
    else if (JSON.stringify(current) !== JSON.stringify(card)) changed.push(card)
  }
  const removed_cards = removed.filter((entry) => !next_by_name.has(entry.name))
  state.cards = next_cards
  return { added, changed, removed: removed_cards }
}

export const card_endpoint_ports = (state, device_id, kind) => {
  const card = [...state.cards.values()].find((entry) => entry.device_id === device_id) ?? null
  if (card === null) return []
  const wanted = kind === 'source' ? 0 : 1
  return card.ports
    .filter((port) => port.direction === wanted)
    .map((port) => ({ ...port, active: port.active === true }))
}

export const attach_cards = (state) => {
  for (const map of [state.sinks, state.sources]) {
    for (const record of map.values()) {
      if (record.monitor_of !== INVALID_INDEX) continue
      const card = [...state.cards.values()].find((entry) => entry.device_id === record.device) ?? null
      record.card = card === null ? INVALID_INDEX : card.index
      const derived = card_endpoint_ports(state, record.device, record.kind)
      if (record.ports.length === 0 && derived.length > 0) record.ports = derived
      const active = record.ports.find((port) => port.active === true) ?? null
      if (record.active_port === null && active !== null) record.active_port = active.name
    }
  }
}

export const find_card = (state, index) => state.cards.get(index) ?? null

export const find_card_by_name = (state, name) =>
  [...state.cards.values()].find((card) => card.name === name) ?? null

export const find_card_profile = (card, profile_name) =>
  card.profiles.find((entry) => entry.name === profile_name) ?? null

export const find_card_port = (card, port_name) =>
  card.ports.find((entry) => entry.name === port_name) ?? null

export const find_endpoint_port = (record, port_name) =>
  (record.ports ?? []).find((entry) => entry.name === port_name) ?? null

export const set_card_active_profile = (card, profile_name) => {
  const profile = find_card_profile(card, profile_name)
  if (profile === null) return new Error('audio: unknown profile')
  card.active_profile = profile.index
  return null
}

export const set_card_active_port = (card, port_name) => {
  const port = find_card_port(card, port_name)
  if (port === null) return new Error('audio: unknown port')
  for (const entry of card.ports) {
    if (entry.direction === port.direction) entry.active = entry.index === port.index
  }
  return port
}

export const profile_names = (card) => card.profiles.map((entry) => entry.name)
