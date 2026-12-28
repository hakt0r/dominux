import { is_card_path, session_id, validate_config } from './model.js'

export const DEFAULT_STATE_DIR = '/var/lib/dominux'
export const DEFAULT_RUN_DIR = '/run/dominux'

const FIRST_DISPLAY = 1
const FIRST_VT = 1
const MAX_RESOURCE = 10000

const as_list = (value) => {
  if (Array.isArray(value)) return value
  if (value instanceof Set) return [...value]
  if (value !== null && typeof value === 'object') return Object.values(value)
  return []
}

const integers = (value) => as_list(value).filter(Number.isInteger)
const unique = (items) => [...new Set(items)]

const probe_states = (probe) => as_list(probe.states).filter((state) => state !== null && typeof state === 'object')

const used_resources = (probe) => {
  const states = probe_states(probe)
  const displays = unique([
    ...integers(probe.usedDisplays),
    ...integers(probe.lockedDisplays),
    ...states.map((state) => state.display).filter(Number.isInteger),
  ])
  const vts = unique([
    ...integers(probe.usedVts),
    ...states.map((state) => state.vt).filter(Number.isInteger),
  ])
  return { displays, vts }
}

const next_free = (taken, start) => {
  for (let value = start; value < start + MAX_RESOURCE; value++) {
    if (!taken.has(value)) return value
  }
  return null
}

const roots_of = (options) => ({
  stateDir: options.roots?.stateDir ?? DEFAULT_STATE_DIR,
  runDir: options.roots?.runDir ?? DEFAULT_RUN_DIR,
})

const roots_errors = (roots) => {
  const errors = []
  if (typeof roots.stateDir !== 'string' || roots.stateDir === '') errors.push('roots.stateDir must be a non-empty string')
  if (typeof roots.runDir !== 'string' || roots.runDir === '') errors.push('roots.runDir must be a non-empty string')
  return errors
}

const assign_resources = (config, probe) => {
  const errors = []
  const taken = used_resources(probe)
  const displays = new Set(taken.displays)
  const vts = new Set(taken.vts)
  const ids = Object.keys(config.seats).sort()
  const assigned_displays = new Map()
  const assigned_vts = new Map()
  for (const id of ids) {
    const seat = config.seats[id]
    if (seat.display !== null) {
      if (displays.has(seat.display)) errors.push(`seat ${id} display :${seat.display} is already in use`)
      displays.add(seat.display)
      assigned_displays.set(id, seat.display)
    }
    if (seat.vt !== null) {
      if (vts.has(seat.vt)) errors.push(`seat ${id} vt ${seat.vt} is already in use`)
      vts.add(seat.vt)
      assigned_vts.set(id, seat.vt)
    }
  }
  for (const id of ids) {
    const seat = config.seats[id]
    if (!assigned_displays.has(id)) {
      const display = next_free(displays, FIRST_DISPLAY)
      if (display === null) errors.push(`seat ${id} has no free display`)
      else {
        displays.add(display)
        assigned_displays.set(id, display)
      }
    }
    if (!assigned_vts.has(id)) {
      if (seat.vtMode === 'none') assigned_vts.set(id, null)
      else {
        const vt = next_free(vts, FIRST_VT)
        if (vt === null) errors.push(`seat ${id} has no free vt`)
        else {
          vts.add(vt)
          assigned_vts.set(id, vt)
        }
      }
    }
  }
  return { errors, displays: assigned_displays, vts: assigned_vts }
}

const auth_for = (options, id) => {
  const entry = options.auth?.[id]
  if (entry === undefined || entry === null) return null
  return { root: entry.root ?? null, user: entry.user ?? null }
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
    if (entry.root !== undefined && entry.root !== null && (typeof entry.root !== 'string' || entry.root === '')) {
      errors.push(`auth root for seat ${id} must be a non-empty string`)
    }
    if (entry.user !== undefined && entry.user !== null && (typeof entry.user !== 'string' || entry.user === '')) {
      errors.push(`auth user for seat ${id} must be a non-empty string`)
    }
  }
  return errors
}

const paths_of = (seat, display, roots) => {
  const sessionId = session_id({ ...seat, display })
  const seatDir = `${roots.runDir}/seats/${seat.id}`
  return {
    sessionId,
    seatDir,
    stateFile: `${roots.runDir}/seats/${seat.id}.json`,
    authDir: `${seatDir}/auth`,
    cookieRootPrefix: `${seatDir}/auth/root-`,
    cookieUserPrefix: `${seatDir}/auth/user-`,
    displayFile: `${seatDir}/display.json`,
    log: `${seatDir}/dm-server.log`,
    runtime: `${roots.stateDir}/runtime/${sessionId}`,
    serviceState: `${roots.stateDir}/service/${sessionId}`,
    logs: `${roots.stateDir}/logs/${sessionId}`,
  }
}

const connectors_of = (cards) =>
  cards.flatMap((card) => card.connectors.map((name) => ({ card: card.path, name })))

const server_args = (seat, display, auth) => [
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
  const cards = seat.cards.map((card) => card.path)
  const outputs = seat.cards.flatMap((card) => card.connectors)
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

const session_args = (seat, display) => ['session', '--attach', `:${display}`, '--session', seat.profile, '--seat', seat.id]

const plan_for = (seat, display, vt, roots, auth) => {
  const paths = paths_of(seat, display, roots)
  const cards = seat.cards.map((card) => ({ path: card.path, connectors: [...card.connectors], shared: card.shared }))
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
  const cards = new Set()
  const paths = new Set()
  const names = new Set()
  for (const seat of Object.values(config.seats)) {
    for (const card of seat.cards) if (card.path) cards.add(card.path)
    for (const path of seat.inputs.paths) paths.add(path)
    for (const name of seat.inputs.names) names.add(name)
  }
  return { cards, paths, names }
}

const fill_from_group = (seat, group, claimed) => {
  if (seat.cards.length === 0 && Array.isArray(group.cards)) {
    seat.cards = [...new Set(group.cards)]
      .filter((path) => is_card_path(path) && !claimed.cards.has(path))
      .map((path) => ({ path, connectors: [], shared: false }))
  }
  if (seat.inputs.paths.length > 0 || seat.inputs.names.length > 0) return
  const paths = (Array.isArray(group.inputs) ? group.inputs : [])
    .filter((path) => typeof path === 'string' && path.startsWith('/') && !claimed.paths.has(path))
  const names = (Array.isArray(group.names) ? group.names : [])
    .filter((name) => typeof name === 'string' && name !== '' && !claimed.names.has(name))
  if (paths.length === 0 && names.length === 0) return
  seat.inputs = { ...seat.inputs, paths: [...new Set(paths)], names: [...new Set(names)] }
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
  const config = apply_discovered(validated.config, options.probe ?? {})
  const roots = roots_of(options)
  const errors = [...roots_errors(roots), ...auth_errors(options, Object.keys(config.seats))]
  if (errors.length > 0) return { ok: false, errors }
  const assigned = assign_resources(config, options.probe ?? {})
  if (assigned.errors.length > 0) return { ok: false, errors: assigned.errors }
  const ids = Object.keys(config.seats).sort()
  const plans = ids.map((id) => {
    const seat = config.seats[id]
    const display = assigned.displays.get(id)
    const vt = assigned.vts.get(id) ?? null
    return plan_for(seat, display, vt, roots, auth_for(options, id))
  })
  return { ok: true, plans }
}
