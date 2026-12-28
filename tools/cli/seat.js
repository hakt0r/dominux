// seat — read the multiseat configuration, the runtime seat records and the
// deterministic per-seat plan. Reads only: state is written by the DM.

import { parse } from './args.js'
import { load_config, DEFAULT_CONFIG_PATH } from '../../src/seat/config.js'
import { build_plan, DEFAULT_RUN_DIR, DEFAULT_STATE_DIR } from '../../src/seat/plan.js'
import { read_states } from '../../src/seat/state.js'
import { probe_seats } from '../../src/seat/probe.js'

const the_error = (error) => error
const USAGE_CODE = 2
const DEFAULT_VERB = 'list'
const USAGE = `usage: dominux seat list|plan|status|config [flags]

  list                    configured seats with their runtime state
  plan                    per-seat display/VT/session/server plan
  status [SEAT]           runtime state from /run/dominux/seats/<seat>.json
  config                  read /etc/dominux/seats.json

flags:
  --json                  machine-readable output
  --config PATH           seat config path (default /etc/dominux/seats.json)
  --run-dir DIR           runtime root for seat state (default /run/dominux)
  --state-dir DIR         state root for session paths (default /var/lib/dominux)
  --lock-dir DIR          X lock directory for the plan probe (default /tmp)
  --seat SEAT             filter status to one seat`

const path_of = (flags, options) => {
  if (typeof options.config_path === 'string' && options.config_path !== '') return options.config_path
  if (typeof flags.config === 'string' && flags.config !== '') return flags.config
  return DEFAULT_CONFIG_PATH
}

const roots_of = (flags, options) => ({
  stateDir: options.stateDir ?? (typeof flags.stateDir === 'string' && flags.stateDir !== '' ? flags.stateDir : DEFAULT_STATE_DIR),
  runDir: options.runDir ?? (typeof flags.runDir === 'string' && flags.runDir !== '' ? flags.runDir : DEFAULT_RUN_DIR),
})


const seat_row = (id, seat, runtime) => ({
  seat: id,
  configured: true,
  display: seat.display,
  vt: seat.vt,
  vtMode: seat.vtMode,
  profile: seat.profile,
  dm: seat.dm,
  cards: seat.cards.map((card) => card.path),
  connectors: seat.cards.flatMap((card) => card.connectors.map((name) => ({ card: card.path, name }))),
  inputs: seat.inputs,
  lease: seat.lease,
  state: runtime ?? null,
})

const row_for = (record) => ({
  seat: record.seat,
  configured: false,
  display: record.display,
  vt: record.vt,
  vtMode: record.vtMode,
  profile: null,
  dm: false,
  cards: [],
  connectors: [],
  inputs: null,
  lease: null,
  state: record,
})

export const seat_config = async ({ path = DEFAULT_CONFIG_PATH, io = {} } = {}) => load_config(path, io)

export const seat_status = async ({ runDir = DEFAULT_RUN_DIR, seat = null, io = {} } = {}) => {
  const result = await read_states(`${runDir}/seats`, io)
  const states = seat === null ? result.records : result.records.filter((record) => record.seat === seat)
  const errors = [...result.errors]
  if (seat !== null && states.length === 0) errors.push(`no runtime state for seat ${seat}`)
  return { ok: errors.length === 0, states, errors }
}

export const seat_list = async ({ path = DEFAULT_CONFIG_PATH, io = {}, runDir = DEFAULT_RUN_DIR, state_io = {} } = {}) => {
  const loaded = await load_config(path, io)
  if (!loaded.ok) return loaded
  const status = await seat_status({ runDir, io: state_io })
  const runtime = new Map(status.states.map((record) => [record.seat, record]))
  const entries = Object.entries(loaded.config.seats).sort(([left], [right]) => left.localeCompare(right))
  const rows = entries.map(([id, seat]) => seat_row(id, seat, runtime.get(id)))
  const configured = new Set(rows.map((row) => row.seat))
  for (const record of status.states) if (!configured.has(record.seat)) rows.push(row_for(record))
  rows.sort((left, right) => left.seat.localeCompare(right.seat))
  return { ok: true, path: loaded.path, defaulted: loaded.defaulted, seats: rows, errors: status.errors }
}

export const seat_plan = async ({
  path = DEFAULT_CONFIG_PATH,
  io = {},
  roots = null,
  runDir = DEFAULT_RUN_DIR,
  lockDir = null,
  socketDir = null,
  probe = null,
  probe_io = {},
} = {}) => {
  const loaded = await load_config(path, io)
  if (!loaded.ok) return loaded
  const effective = roots ?? { stateDir: DEFAULT_STATE_DIR, runDir }
  const context = probe ?? await probe_seats({
    runDir: effective.runDir,
    ...(lockDir === null ? {} : { lockDir }),
    ...(socketDir === null ? {} : { socketDir }),
    io: probe_io,
  })
  const built = build_plan(loaded.config, { roots: effective, probe: context })
  if (!built.ok) return built
  return { ok: true, path: loaded.path, defaulted: loaded.defaulted, probe: context, plans: built.plans }
}

const the_text = (value, fallback = '-') => (value === null || value === undefined ? fallback : String(value))
const the_display = (display) => (Number.isInteger(display) ? `:${display}` : '-')

const print_config = (result, out) => {
  out(`config:   ${result.path}${result.defaulted ? ' (default)' : ''}`)
  for (const [id, seat] of Object.entries(result.config.seats).sort(([left], [right]) => left.localeCompare(right))) {
    out(`seat ${id} display=${the_display(seat.display)} vt=${the_text(seat.vt)} mode=${seat.vtMode} profile=${seat.profile} dm=${seat.dm ? 'yes' : 'no'}`)
  }
}

const print_list = (result, out) => {
  for (const row of result.seats) {
    const runtime = row.state
    out(`seat ${row.seat} display=${the_display(row.display)} vt=${the_text(row.vt)} mode=${the_text(row.vtMode)} profile=${the_text(row.profile)} dm=${row.dm ? 'yes' : 'no'} state=${runtime === null ? 'none' : runtime.state}`)
  }
}

const print_plan = (result, out) => {
  for (const plan of result.plans) {
    out(`seat ${plan.id} display=${plan.displayName} vt=${the_text(plan.vt)} mode=${plan.vtMode} session=${plan.sessionId} profile=${plan.profile}`)
    out(`  server:  ${plan.server.argv.join(' ')}`)
    out(`  session: ${plan.session.argv.join(' ')}`)
    out(`  display: ${plan.paths.displayFile}`)
    out(`  auth:    ${plan.paths.cookieRootPrefix}`)
    out(`  log:     ${plan.paths.log}`)
  }
}

const print_status = (result, out) => {
  if (result.states.length === 0) {
    out('no seat state')
    return
  }
  for (const state of result.states) {
    out(`seat ${state.seat} state=${state.state} display=${the_display(state.display)} vt=${the_text(state.vt)} mode=${state.vtMode} session=${state.sessionId} dmPid=${the_text(state.dmPid)} serverPid=${the_text(state.serverPid)}`)
  }
}

const report_errors = (errors, err) => {
  for (const error of errors ?? []) err(`dominux: ${error}`)
  return 1
}

const emit = async (result, merged, out, err, human) => {
  if (result instanceof Error) return report_errors([result.message], err)
  if (!result?.ok) return report_errors(result?.errors ?? ['request failed'], err)
  if (merged.json === true) out(JSON.stringify(result))
  else human(result, out)
  return 0
}

const config_verb = async (merged, out, err, options) => {
  const result = await seat_config({ path: path_of(merged, options), io: options.config_io ?? {} }).catch(the_error)
  return emit(result, merged, out, err, print_config)
}

const list_verb = async (merged, out, err, options) => {
  const roots = roots_of(merged, options)
  const result = await seat_list({
    path: path_of(merged, options),
    io: options.config_io ?? {},
    runDir: roots.runDir,
    state_io: options.state_io ?? {},
  }).catch(the_error)
  return emit(result, merged, out, err, print_list)
}

const plan_verb = async (merged, out, err, options) => {
  const roots = roots_of(merged, options)
  const result = await seat_plan({
    path: path_of(merged, options),
    io: options.config_io ?? {},
    roots,
    runDir: roots.runDir,
    lockDir: options.lockDir ?? (typeof merged.lockDir === 'string' && merged.lockDir !== '' ? merged.lockDir : null),
    socketDir: options.socketDir ?? (typeof merged.socketDir === 'string' && merged.socketDir !== '' ? merged.socketDir : null),
    probe: options.probe ?? null,
    probe_io: options.probe_io ?? {},
  }).catch(the_error)
  return emit(result, merged, out, err, print_plan)
}

const status_verb = async (args, merged, out, err, options) => {
  const roots = roots_of(merged, options)
  const seat = typeof args[0] === 'string' && args[0] !== '' ? args[0] : typeof merged.seat === 'string' && merged.seat !== '' ? merged.seat : null
  const result = await seat_status({
    runDir: roots.runDir,
    seat,
    io: options.state_io ?? {},
  }).catch(the_error)
  return emit(result, merged, out, err, print_status)
}

export const run = async (argv = [], flags = {}, options = {}) => {
  const out = options.out ?? ((line) => console.log(line))
  const err = options.err ?? ((line) => console.error(line))
  const parsed = parse(argv)
  const merged = { ...parsed.flags, ...flags }
  if (merged.help === true || merged.h === true) {
    out(USAGE)
    return 0
  }
  const [verb = DEFAULT_VERB, ...args] = parsed.positional
  if (verb === 'config') return config_verb(merged, out, err, options)
  if (verb === 'list') return list_verb(merged, out, err, options)
  if (verb === 'plan') return plan_verb(merged, out, err, options)
  if (verb === 'status') return status_verb(args, merged, out, err, options)
  err(`dominux: unknown seat verb ${verb}`)
  err(USAGE)
  return USAGE_CODE
}

export { USAGE as SEAT_USAGE }
