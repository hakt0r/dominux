import {
  DEFAULT_SEAT,
  UDEV_DATA_DIR,
  device_kind,
  group_devices,
  parse_udev_entry,
  parse_udev_data,
  read_sysfs_devices,
  read_udev_data,
} from './udev.js'
import { validate_config } from './model.js'

export { DEFAULT_SEAT, UDEV_DATA_DIR, device_kind, group_devices, parse_udev_data, parse_udev_entry }

const the_error = (error) => error
const sorted_unique = (items) => [...new Set(items)].sort()

const udev_entries = (reading) => {
  if (Array.isArray(reading)) return reading
  if (reading !== null && typeof reading === 'object') {
    return Object.entries(reading).map(([name, text]) => ({ name, text }))
  }
  return []
}

const add_device = (devices, device) => {
  if (device === null || device === undefined) return
  const existing = devices.get(device.path)
  if (existing === undefined) {
    devices.set(device.path, device)
    return
  }
  if (!existing.name && device.name) existing.name = device.name
}

const devices_from_udev = (reading) => {
  const devices = new Map()
  for (const entry of udev_entries(reading)) add_device(devices, parse_udev_entry(entry))
  return devices
}

const list_of = (value) => (Array.isArray(value) ? value : [])

const sysfs_item = (item, kind) => {
  if (typeof item === 'string') return { path: item, kind, seat: null, name: null }
  if (item === null || typeof item !== 'object') return null
  const path = typeof item.path === 'string' ? item.path : null
  if (path === null || device_kind(path) !== kind) return null
  return {
    path,
    kind,
    seat: typeof item.seat === 'string' && item.seat.trim() !== '' ? item.seat.trim() : null,
    name: typeof item.name === 'string' && item.name.trim() !== '' ? item.name.trim() : null,
  }
}

const devices_from_sysfs = (reading, devices) => {
  const source = reading !== null && typeof reading === 'object' ? reading : {}
  for (const item of list_of(source.inputs)) {
    const device = sysfs_item(item, 'input')
    if (device === null) continue
    add_device(devices, { ...device, seat: device.seat ?? DEFAULT_SEAT, properties: {} })
  }
  for (const item of list_of(source.cards)) {
    const device = sysfs_item(item, 'card')
    if (device === null) continue
    add_device(devices, { ...device, seat: device.seat ?? DEFAULT_SEAT, properties: {} })
  }
  return devices
}

const logind_seat_map = (reading) => {
  const map = new Map()
  if (reading === null || reading === undefined || typeof reading !== 'object') return map
  const seats = reading.seats ?? reading
  if (Array.isArray(seats)) {
    for (const seat of seats) {
      if (seat !== null && typeof seat === 'object' && typeof seat.id === 'string' && seat.id !== '') map.set(seat.id, seat)
    }
    return map
  }
  if (seats !== null && typeof seats === 'object') {
    for (const [key, seat] of Object.entries(seats)) {
      if (seat !== null && typeof seat === 'object') map.set(typeof seat.id === 'string' && seat.id !== '' ? seat.id : key, seat)
    }
  }
  return map
}

const config_maps = (config) => {
  const input_paths = new Map()
  const card_paths = new Map()
  const input_names = new Map()
  const ids = Object.keys(config.seats).sort()
  for (const id of ids) {
    const seat = config.seats[id]
    for (const path of seat.inputs.paths) if (typeof path === 'string') input_paths.set(path, id)
    for (const name of seat.inputs.names) if (typeof name === 'string') input_names.set(name, id)
    for (const card of seat.cards) if (typeof card.path === 'string') card_paths.set(card.path, id)
  }
  return { input_paths, card_paths, input_names }
}

const mapped_by_config = (config, udev_seat) => {
  const ids = Object.keys(config.seats).sort()
  const by_input_seat = ids.find((id) => config.seats[id].inputs.seat === udev_seat)
  if (by_input_seat !== undefined) return by_input_seat
  return ids.includes(udev_seat) ? udev_seat : null
}

const effective_seat = (config, maps, device) => {
  if (maps.input_paths.has(device.path)) return maps.input_paths.get(device.path)
  if (maps.card_paths.has(device.path)) return maps.card_paths.get(device.path)
  if (device.kind === 'input' && device.name && maps.input_names.has(device.name)) return maps.input_names.get(device.name)
  return mapped_by_config(config, device.seat) ?? device.seat
}

const matched_names = (devices, seatId, names) => {
  const out = []
  for (const device of devices) {
    if (device.kind !== 'input' || !device.name) continue
    if (!names.has(device.name)) continue
    if (names.get(device.name) === seatId) out.push(device)
  }
  return out
}

const explicit_inputs = (seat, devices, maps) => {
  const paths = new Set(seat.inputs.paths)
  const names = new Set(seat.inputs.names)
  const selected = new Set(seat.inputs.paths)
  for (const device of devices) {
    if (device.kind !== 'input') continue
    if (selected.has(device.path) && device.name) names.add(device.name)
  }
  for (const device of matched_names(devices, seat.id, maps.input_names)) {
    paths.add(device.path)
    if (device.name) names.add(device.name)
  }
  return { inputs: sorted_unique([...paths]), names: sorted_unique([...names]) }
}

const devices_for_seat = (devices, seat_id) => devices.filter((device) => device.effectiveSeat === seat_id)

const seat_record = (id, seat, devices, maps, logind) => {
  const owned = devices_for_seat(devices, id)
  const discovered_inputs = owned.filter((device) => device.kind === 'input')
  const discovered_cards = owned.filter((device) => device.kind === 'card')
  if (seat === null) {
    return {
      id,
      configured: false,
      udevSeat: id,
      cards: sorted_unique(discovered_cards.map((device) => device.path)),
      inputs: sorted_unique(discovered_inputs.map((device) => device.path)),
      names: sorted_unique(discovered_inputs.filter((device) => device.name).map((device) => device.name)),
      logind: logind.get(id) ?? null,
    }
  }
  const explicit_input = seat.inputs.paths.length > 0 || seat.inputs.names.length > 0
  const inputs = explicit_input
    ? explicit_inputs(seat, devices, maps)
    : {
        inputs: sorted_unique(discovered_inputs.map((device) => device.path)),
        names: sorted_unique(discovered_inputs.filter((device) => device.name).map((device) => device.name)),
      }
  const explicit_cards = seat.cards.length > 0
  const cards = explicit_cards
    ? sorted_unique(seat.cards.map((card) => card.path))
    : sorted_unique(discovered_cards.map((device) => device.path))
  return {
    id,
    configured: true,
    udevSeat: seat.inputs.seat,
    cards,
    inputs: inputs.inputs,
    names: inputs.names,
    logind: logind.get(id) ?? logind.get(seat.inputs.seat) ?? null,
  }
}

const default_read_udev = () => read_udev_data()

const default_read_sysfs = () => read_sysfs_devices()

const default_read_logind = async () => null

const call_reader = (reader, fallback, args) =>
  Promise.resolve().then(() => reader(...args)).catch(() => fallback)

export const discover_devices = async (raw, options = {}) => {
  const validated = validate_config(raw)
  if (!validated.ok) return validated
  const config = validated.config
  const read_udev = options.read_udev ?? default_read_udev
  const read_sysfs = options.read_sysfs ?? default_read_sysfs
  const read_logind = options.read_logind ?? default_read_logind
  const udev_reading = await call_reader(read_udev, [], [UDEV_DATA_DIR])
  const sysfs_reading = await call_reader(read_sysfs, {}, [])
  const logind_reading = await call_reader(read_logind, null, [])
  const devices_map = devices_from_udev(udev_reading)
  devices_from_sysfs(sysfs_reading, devices_map)
  const devices = [...devices_map.values()]
  const discovered = group_devices(devices)
  const maps = config_maps(config)
  for (const device of devices) device.effectiveSeat = effective_seat(config, maps, device)
  const logind = logind_seat_map(logind_reading)
  const ids = new Set(Object.keys(config.seats))
  for (const device of devices) if (!ids.has(device.effectiveSeat) && !Object.values(config.seats).some((seat) => seat.inputs.seat === device.seat)) ids.add(device.effectiveSeat)
  const sorted_ids = [...ids].sort()
  const seats = Object.fromEntries(sorted_ids.map((id) => {
    const seat = config.seats[id] ?? null
    return [id, seat_record(id, seat, devices, maps, logind)]
  }))
  return { ok: true, seats, discovered, logind: logind_reading ?? null }
}
