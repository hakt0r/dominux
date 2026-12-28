import { is_card_path, session_id, validate_config } from './model.js'
export const DEFAULT_STATE_DIR = '/var/lib/dominux', DEFAULT_RUN_DIR = '/run/dominux'
const FIRST_DISPLAY = 1, FIRST_VT = 1, MAX_RESOURCE = 10000
const as_list = (value) => {
  if (Array.isArray(value)) return value
  if (value instanceof Set) return [...value]
  return value !== null && typeof value === 'object' ? Object.values(value) : []
}
const integers = (value) => as_list(value).filter(Number.isInteger), unique = (items) => [...new Set(items)]
const used_resources = (probe) => {
  const states = as_list(probe.states).filter((state) => state !== null && typeof state === 'object')
  return {
    displays: unique([
      ...integers(probe.usedDisplays),
      ...integers(probe.lockedDisplays),
      ...states.map((s) => s.display).filter(Number.isInteger),
    ]),
    vts: unique([...integers(probe.usedVts), ...states.map((s) => s.vt).filter(Number.isInteger)]),
  }
}
const next_free = (taken, start) => {
  for (let value = start; value < start + MAX_RESOURCE; value++) if (!taken.has(value)) return value
  return null
}
const roots_of = (options) => ({
  stateDir: options.roots?.stateDir ?? DEFAULT_STATE_DIR,
  runDir: options.roots?.runDir ?? DEFAULT_RUN_DIR,
})
const roots_errors = (roots) => {
  const errors = []
  if (typeof roots.stateDir !== 'string' || roots.stateDir === '') {
    errors.push('roots.stateDir must be a non-empty string')
  }
  if (typeof roots.runDir !== 'string' || roots.runDir === '') errors.push('roots.runDir must be a non-empty string')
  return errors
}
const assign_one = (errors, taken, map, id, value, label, free, allow_none = false) => {
  if (map.has(id)) return
  if (value !== null) {
    if (taken.has(value)) errors.push(`seat ${id} ${label} ${label === 'display' ? ':' : ''}${value} is already in use`)
    taken.add(value)
    map.set(id, value)
    return
  }
  if (allow_none && value === null && free.none) {
    map.set(id, null)
    return
  }
  const assigned = next_free(taken, free.start)
  if (assigned === null) errors.push(`seat ${id} has no free ${label}`)
  else {
    taken.add(assigned)
    map.set(id, assigned)
  }
}
const assign_resources = (config, probe) => {
  const errors = [],
    taken = used_resources(probe),
    displays = new Set(taken.displays),
    vts = new Set(taken.vts),
    ids = Object.keys(config.seats).sort()
  const assigned_displays = new Map(), assigned_vts = new Map()
  for (const id of ids) {
    const seat = config.seats[id]
    if (seat.display !== null) {
      assign_one(errors, displays, assigned_displays, id, seat.display, 'display', { start: FIRST_DISPLAY })
    }
    if (seat.vt !== null) assign_one(errors, vts, assigned_vts, id, seat.vt, 'vt', { start: FIRST_VT })
  }
  for (const id of ids) {
    const seat = config.seats[id]
    if (!assigned_displays.has(id)) {
      assign_one(errors, displays, assigned_displays, id, null, 'display', { start: FIRST_DISPLAY })
    }
    if (!assigned_vts.has(id)) {
      if (seat.vtMode === 'none') assigned_vts.set(id, null)
      else assign_one(errors, vts, assigned_vts, id, null, 'vt', { start: FIRST_VT })
    }
  }
  return { errors, displays: assigned_displays, vts: assigned_vts }
}
const auth_for = (options, id) => {
  const entry = options.auth?.[id]
  return entry === undefined || entry === null ? null : { root: entry.root ?? null, user: entry.user ?? null }
}
const auth_errors = (options, ids) => {
  const errors = []
  if (options.auth === undefined) return errors
  if (options.auth === null || typeof options.auth !== 'object' || Array.isArray(options.auth)) {
    return ['auth must be an object keyed by seat id']
  }
  for (const id of ids) {
    const entry = options.auth[id]
    if (entry === undefined) continue
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`auth for seat ${id} must be an object`)
      continue
    }
    for (const key of ['root', 'user']) {
      const value = entry[key]
      if (value !== undefined && value !== null && (typeof value !== 'string' || value === '')) {
        errors.push(`auth ${key} for seat ${id} must be a non-empty string`)
      }
    }
  }
  return errors
}
const paths_of = (seat, display, roots) => {
  const id = session_id({ ...seat, display })
  const seatDir = `${roots.runDir}/seats/${seat.id}`
  return {
    sessionId: id,
    seatDir,
    stateFile: `${roots.runDir}/seats/${seat.id}.json`,
    authDir: `${seatDir}/auth`,
    cookieRootPrefix: `${seatDir}/auth/root-`,
    cookieUserPrefix: `${seatDir}/auth/user-`,
    displayFile: `${seatDir}/display.json`,
    log: `${seatDir}/dm-server.log`,
    runtime: `${roots.stateDir}/runtime/${id}`,
    serviceState: `${roots.stateDir}/service/${id}`,
    logs: `${roots.stateDir}/logs/${id}`,
  }
}
const connectors_of = (cards) => cards.flatMap((card) => card.connectors.map((name) => ({ card: card.path, name })))
const server_args = (
  seat,
  display,
  auth,
) => [
  '--',
  `:${display}`,
  '-seat',
  seat.id,
  ...seat.cards.flatMap((card) => ['-card', card.path]),
  ...seat.cards.flatMap((card) => card.connectors.flatMap((name) => ['-output', name])),
  ...(auth?.root ? ['-auth', auth.root] : []),
]
const seat_env = (seat, display, vt, paths, auth) => {
  const env = {
    DISPLAY: `:${display}`,
    DOMINUX_DISPLAY: paths.displayFile,
    DOMINUX_SEAT: seat.id,
    XDG_SEAT: seat.id,
    DOMINUX_VT_MODE: seat.vtMode,
    DOMINUX_SEAT_AUTH_DIR: paths.authDir,
  }
  const cards = seat.cards.map((card) => card.path), outputs = seat.cards.flatMap((card) => card.connectors)
  const inputs = [...seat.inputs.paths, ...seat.inputs.names]
  if (cards.length > 0) env.DOMINUX_SEAT_CARDS = cards.join(',')
  if (outputs.length > 0) env.DOMINUX_SEAT_OUTPUTS = outputs.join(',')
  if (inputs.length > 0) env.DOMINUX_SEAT_INPUTS = inputs.join(',')
  if (vt !== null) env.XDG_VTNR = String(vt)
  if (seat.autoActivate === false) env.DOMINUX_VT_ACTIVATE = '0'
  if (auth?.root) env.XAUTHORITY = auth.root
  if (seat.lease !== null) env.DOMINUX_SEAT_LEASE = '1'
  return env
}
const session_env = (seat, display, vt, paths, auth) => {
  const env = seat_env(seat, display, vt, paths, auth)
  env.XAUTHORITY = auth?.user ?? undefined
  env.DOMINUX_SESSION_ID = paths.sessionId
  env.DOMINUX_RUNTIME_DIR = paths.runtime
  env.DOMINUX_SERVICE_STATE_DIR = paths.serviceState
  if (env.XAUTHORITY === undefined) delete env.XAUTHORITY
  return env
}
const session_args = (
  seat,
  display,
) => ['session', '--attach', `:${display}`, '--session', seat.profile, '--seat', seat.id]
const plan_for = (seat, display, vt, roots, auth) => {
  const paths = paths_of(seat, display, roots),
    cards = seat.cards.map((card) => ({ path: card.path, connectors: [...card.connectors], shared: card.shared }))
  return {
    id: seat.id,
    seat: seat.id,
    sessionId: paths.sessionId,
    display,
    displayName: `:${display}`,
    vt,
    vtMode: seat.vtMode,
    dm: seat.dm,
    profile: seat.profile,
    cards,
    connectors: connectors_of(cards),
    inputs: { seat: seat.inputs.seat, paths: [...seat.inputs.paths], names: [...seat.inputs.names] },
    lease: seat.lease,
    leaseRequired: seat.lease !== null || cards.some((card) => card.shared),
    paths,
    server: {
      display: `:${display}`,
      argv: server_args(seat, display, auth),
      env: seat_env(seat, display, vt, paths, auth),
    },
    session: {
      display: `:${display}`,
      argv: session_args(seat, display),
      env: session_env(seat, display, vt, paths, auth),
    },
  }
}
const claimed_by = (config) => {
  const claimed = { cards: new Set(), paths: new Set(), names: new Set() }
  for (const seat of Object.values(config.seats)) {
    for (const card of seat.cards) if (card.path) claimed.cards.add(card.path)
    for (const path of seat.inputs.paths) claimed.paths.add(path)
    for (const name of seat.inputs.names) claimed.names.add(name)
  }
  return claimed
}
const fill_from_group = (seat, group, claimed) => {
  if (seat.cards.length === 0 && Array.isArray(group.cards)) {
    seat.cards = [...new Set(group.cards)].filter((path) => is_card_path(path) && !claimed.cards.has(path))
      .map((path) => ({ path, connectors: [], shared: false }))
  }
  if (seat.inputs.paths.length > 0 || seat.inputs.names.length > 0) return
  const paths = (Array.isArray(group.inputs) ? group.inputs : []).filter((path) =>
    typeof path === 'string' && path.startsWith('/') && !claimed.paths.has(path)
  )
  const names = (Array.isArray(group.names) ? group.names : []).filter((name) =>
    typeof name === 'string' && name !== '' && !claimed.names.has(name)
  )
  if (paths.length > 0 || names.length > 0) {
    seat.inputs = { ...seat.inputs, paths: [...new Set(paths)], names: [...new Set(names)] }
  }
}
const apply_discovered = (config, probe) => {
  const groups = probe?.discovered
  if (groups === null || typeof groups !== 'object' || Array.isArray(groups)) return config
  const claimed = claimed_by(config)
  for (const [id, seat] of Object.entries(config.seats)) {
    const group = groups[seat.inputs.seat] ?? groups[id]
    if (group !== null && typeof group === 'object') fill_from_group(seat, group, claimed)
  }
  return config
}
export const build_plan = (raw, options = {}) => {
  const validated = validate_config(raw)
  if (!validated.ok) return validated
  const config = apply_discovered(validated.config, options.probe ?? {}), roots = roots_of(options)
  const errors = [...roots_errors(roots), ...auth_errors(options, Object.keys(config.seats))]
  if (errors.length > 0) return { ok: false, errors }
  const assigned = assign_resources(config, options.probe ?? {})
  if (assigned.errors.length > 0) return { ok: false, errors: assigned.errors }
  const plans = Object.keys(config.seats).sort().map((id) => {
    const seat = config.seats[id]
    return plan_for(seat, assigned.displays.get(id), assigned.vts.get(id) ?? null, roots, auth_for(options, id))
  })
  return { ok: true, plans }
}
