export const VT_MODES = Object.freeze(['handover', 'seat', 'none'])
export const DEFAULT_VT_MODE = 'handover'
export const DEFAULT_PROFILE = 'dominux'

const SEAT_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/
const CARD_PATH = /^\/dev\/dri\/card\d+$/

const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const the_string = (value, fallback = '') => (typeof value === 'string' ? value.trim() : value === undefined || value === null ? fallback : value)

export const is_seat_id = (value) => typeof value === 'string' && SEAT_ID.test(value)
export const is_card_path = (value) => typeof value === 'string' && CARD_PATH.test(value)

const unique = (items) => [...new Set(items)]

const normalize_texts = (value) =>
  Array.isArray(value) ? unique(value.map((item) => (typeof item === 'string' ? item.trim() : item))) : []

export const normalize_lease = (value) => {
  if (value === true) return { enabled: true }
  if (is_object(value)) return value.enabled === false ? null : { ...value, enabled: true }
  return null
}

const normalize_card = (raw) => {
  const source = is_object(raw) ? raw : {}
  return {
    path: the_string(source.path),
    connectors: normalize_texts(source.connectors),
    shared: source.shared === true,
  }
}

const normalize_inputs = (raw, seat_id) => {
  const source = is_object(raw) ? raw : {}
  const configured = the_string(source.seat)
  return {
    seat: configured !== '' ? configured : seat_id,
    paths: normalize_texts(source.paths),
    names: normalize_texts(source.names),
  }
}

export const normalize_seat = (id, raw = {}) => {
  const source = is_object(raw) ? raw : {}
  const seat_id = typeof id === 'string' ? id : String(id)
  return {
    id: seat_id,
    display: source.display === undefined ? null : source.display,
    vt: source.vt === undefined ? null : source.vt,
    vtMode: source.vtMode === undefined ? DEFAULT_VT_MODE : source.vtMode,
    cards: (Array.isArray(source.cards) ? source.cards : []).map(normalize_card),
    inputs: normalize_inputs(source.inputs, seat_id),
    profile: the_string(source.profile) !== '' ? the_string(source.profile) : DEFAULT_PROFILE,
    dm: source.dm !== false,
    autoActivate: source.autoActivate === undefined ? true : source.autoActivate,
    lease: normalize_lease(source.lease),
  }
}

export const normalize_config = (raw = {}) => {
  const source = is_object(raw) ? raw : {}
  const seats = is_object(source.seats) ? source.seats : {}
  const entries = Object.entries(seats).map(([id, seat]) => [id, normalize_seat(id, seat)])
  return { seats: Object.fromEntries(entries) }
}

export const session_id = (seat) => `${seat.profile}-${seat.id}-${seat.display}`

const array_errors = (errors, value, label) => {
  if (value === undefined) return
  if (!Array.isArray(value)) {
    errors.push(`${label} must be an array`)
    return
  }
  value.forEach((item, index) => {
    if (typeof item !== 'string' || item.trim() === '') errors.push(`${label}[${index}] must be a non-empty string`)
  })
}

const card_errors = (errors, seat_id, raw, card, index) => {
  const label = `seat ${seat_id} card[${index}]`
  if (!is_object(raw)) {
    errors.push(`${label} must be an object`)
    return
  }
  if (!is_card_path(card.path)) errors.push(`${label} path must be /dev/dri/cardN`)
  array_errors(errors, raw.connectors, `${label} connectors`)
  if (raw.shared !== undefined && typeof raw.shared !== 'boolean') errors.push(`${label} shared must be a boolean`)
}

const inputs_errors = (errors, seat_id, raw, inputs) => {
  if (raw.inputs !== undefined && !is_object(raw.inputs)) {
    errors.push(`seat ${seat_id} inputs must be an object`)
    return
  }
  if (!is_seat_id(inputs.seat)) errors.push(`seat ${seat_id} inputs.seat must be a seat id`)
  if (raw.inputs !== undefined) {
    array_errors(errors, raw.inputs.paths, `seat ${seat_id} input paths`)
    array_errors(errors, raw.inputs.names, `seat ${seat_id} input names`)
  }
}

const lease_errors = (errors, seat_id, raw) => {
  if (raw.lease === undefined || raw.lease === null || typeof raw.lease === 'boolean') return
  if (!is_object(raw.lease)) {
    errors.push(`seat ${seat_id} lease must be null, boolean or object`)
    return
  }
  if (raw.lease.enabled !== undefined && typeof raw.lease.enabled !== 'boolean') {
    errors.push(`seat ${seat_id} lease.enabled must be a boolean`)
  }
}

const seat_shape_errors = (id, raw, seat) => {
  const errors = []
  if (!is_seat_id(id)) errors.push(`seat id ${JSON.stringify(id)} is invalid`)
  if (!is_object(raw)) {
    errors.push(`seat ${id} must be an object`)
    return errors
  }
  if (seat.display !== null && (!Number.isInteger(seat.display) || seat.display < 0)) {
    errors.push(`seat ${id} display must be a non-negative integer`)
  }
  if (seat.vt !== null && (!Number.isInteger(seat.vt) || seat.vt < 1)) {
    errors.push(`seat ${id} vt must be a positive integer`)
  }
  if (!VT_MODES.includes(seat.vtMode)) errors.push(`seat ${id} vtMode must be one of ${VT_MODES.join(', ')}`)
  if (raw.cards !== undefined && !Array.isArray(raw.cards)) errors.push(`seat ${id} cards must be an array`)
  seat.cards.forEach((card, index) => card_errors(errors, id, (raw.cards ?? [])[index], card, index))
  const seen_cards = new Set()
  for (const card of seat.cards) {
    if (typeof card.path === 'string' && seen_cards.has(card.path)) errors.push(`seat ${id} repeats card ${card.path}`)
    if (typeof card.path === 'string') seen_cards.add(card.path)
  }
  inputs_errors(errors, id, raw, seat.inputs)
  if (raw.profile !== undefined && (typeof raw.profile !== 'string' || raw.profile.trim() === '')) {
    errors.push(`seat ${id} profile must be a non-empty string`)
  }
  if (raw.dm !== undefined && typeof raw.dm !== 'boolean') errors.push(`seat ${id} dm must be a boolean`)
  if (raw.autoActivate !== undefined && typeof raw.autoActivate !== 'boolean') {
    errors.push(`seat ${id} autoActivate must be a boolean`)
  }
  lease_errors(errors, id, raw)
  for (const card of seat.cards) {
    if (card.shared && seat.lease === null) errors.push(`seat ${id} shares card ${card.path} without a lease`)
  }
  return errors
}

export const seat_errors = (id, raw) => {
  const seat = normalize_seat(id, raw)
  return seat_shape_errors(id, raw, seat)
}

export const validate_seat = (id, raw = {}) => {
  const seat = normalize_seat(id, raw)
  const errors = seat_shape_errors(id, raw, seat)
  return errors.length > 0 ? { ok: false, errors } : { ok: true, seat }
}

const push_map = (map, key, seat_id) => {
  const list = map.get(key) ?? []
  if (!list.includes(seat_id)) list.push(seat_id)
  map.set(key, list)
}

const duplicate_errors = (errors, label, map) => {
  for (const [key, seats] of map) {
    if (seats.length > 1) errors.push(`${label} ${key} is assigned to multiple seats: ${seats.join(', ')}`)
  }
}

const cross_cards = (errors, config) => {
  const owners = new Map()
  const connectors = new Map()
  const shared_cards = new Map()
  for (const seat of Object.values(config.seats)) {
    for (const card of seat.cards) {
      if (typeof card.path !== 'string' || card.path === '') continue
      push_map(owners, card.path, seat.id)
      if (card.shared) push_map(shared_cards, card.path, seat.id)
      for (const connector of card.connectors) {
        if (typeof connector !== 'string' || connector === '') continue
        push_map(connectors, `${card.path}:${connector}`, seat.id)
      }
    }
  }
  for (const [path, seats] of owners) {
    if (seats.length <= 1) continue
    for (const seat_id of seats) {
      const seat = config.seats[seat_id]
      const card = seat.cards.find((entry) => entry.path === path)
      if (seat.lease === null) errors.push(`seat ${seat_id} shares card ${path} without a lease`)
      else if (!card.shared) errors.push(`seat ${seat_id} shares card ${path} without shared: true`)
    }
  }
  duplicate_errors(errors, 'connector', connectors)
  for (const [path, seats] of shared_cards) {
    if (owners.get(path)?.length > 1) continue
    for (const seat_id of seats) {
      if (config.seats[seat_id].lease === null) errors.push(`seat ${seat_id} shares card ${path} without a lease`)
    }
  }
}

const cross_devices = (errors, config) => {
  const paths = new Map()
  const names = new Map()
  for (const seat of Object.values(config.seats)) {
    for (const path of seat.inputs.paths) {
      if (typeof path === 'string' && path !== '') push_map(paths, path, seat.id)
    }
    for (const name of seat.inputs.names) {
      if (typeof name === 'string' && name !== '') push_map(names, name, seat.id)
    }
  }
  duplicate_errors(errors, 'input path', paths)
  duplicate_errors(errors, 'input name', names)
}

const cross_displays = (errors, config) => {
  const displays = new Map()
  const vts = new Map()
  for (const seat of Object.values(config.seats)) {
    if (seat.display !== null) push_map(displays, String(seat.display), seat.id)
    if (seat.vt !== null) push_map(vts, String(seat.vt), seat.id)
  }
  duplicate_errors(errors, 'display', displays)
  duplicate_errors(errors, 'vt', vts)
}

export const validate_config = (raw = {}) => {
  const errors = []
  if (!is_object(raw)) return { ok: false, errors: ['seat config must be an object'] }
  if (!is_object(raw.seats)) return { ok: false, errors: ['seat config seats must be an object'] }
  const config = normalize_config(raw)
  for (const [id, seat] of Object.entries(config.seats)) {
    errors.push(...seat_shape_errors(id, raw.seats[id], seat))
  }
  cross_displays(errors, config)
  cross_cards(errors, config)
  cross_devices(errors, config)
  return errors.length > 0 ? { ok: false, errors } : { ok: true, config }
}
