import { Command } from 'rt:process'
import { DEFAULT_CONFIG_PATH, load_config } from '../../src/seat/config.js'
import { build_plan, DEFAULT_RUN_DIR, DEFAULT_STATE_DIR } from '../../src/seat/plan.js'
import { probe_seats } from '../../src/seat/probe.js'
import { attempt } from '../../src/async.js'
import { command_prefix } from './greeter.js'
import { start_lease_broker } from './seatd.js'
const card_counts = (plans) => {
  const counts = new Map()
  for (const plan of plans) for (const card of plan.cards ?? []) counts.set(card.path, (counts.get(card.path) ?? 0) + 1)
  return counts
}
const shared_cards = (plan, counts) =>
  (plan.cards ?? []).filter((card) => card.shared === true || (counts.get(card.path) ?? 0) > 1)
export const needs_broker = (plans) =>
  plans.some((plan) => plan.leaseRequired === true || (plan.cards ?? []).some((card) => card.shared === true)) ||
  [...card_counts(plans).values()].some((count) => count > 1)
const sorted_plans = (plans) => [...plans].sort((left, right) => String(left.id).localeCompare(String(right.id)))
const handover_plan = (plan) => {
  const env = { ...plan.server.env, DOMINUX_VT_MODE: 'handover' }
  delete env.DOMINUX_SEAT_LEASE
  return {
    ...plan,
    vtMode: 'handover',
    leaseFallback: true,
    leaseRequired: false,
    server: { ...plan.server, env },
    session: { ...plan.session, env: { ...plan.session.env, DOMINUX_VT_MODE: 'handover' } },
  }
}
const keep_plan = (state, plan) => {
  const shared = shared_cards(plan, state.counts)
  if (state.leaseAvailable || shared.length === 0) return state.kept.push(plan)
  const card = shared[0].path
  if (state.claimed.has(card)) {
    return state.deferred.push({ seat: plan.id, card, reason: 'lease unavailable for shared card' })
  }
  state.claimed.add(card)
  state.kept.push(handover_plan(plan))
}
export const lease_fallback = (plans, { leaseAvailable = false } = {}) => {
  const state = { counts: card_counts(plans), leaseAvailable, claimed: new Set(), kept: [], deferred: [] }
  for (const plan of sorted_plans(plans)) keep_plan(state, plan)
  return { plans: state.kept, deferred: state.deferred }
}
const enabled_plans = (built, all) => (all ? built.plans : built.plans.filter((plan) => plan.dm !== false))
export const coordinator_plan = async (options = {}) => {
  const built = build_plan(options.config, {
    ...(options.roots ? { roots: options.roots } : {}),
    probe: options.probe ?? {},
  })
  if (!built.ok) return built
  const fallback = lease_fallback(enabled_plans(built, options.all === true), {
    leaseAvailable: options.leaseAvailable !== false,
  })
  return {
    ok: true,
    plans: fallback.plans,
    deferred: fallback.deferred,
    brokerNeeded: needs_broker(fallback.plans),
    all: built.plans,
  }
}
const seat_args = (plan) => [
  'dm',
  'greeter',
  '--seat',
  plan.id,
  '--display',
  `:${plan.display}`,
  '--vt',
  plan.vt === null || plan.vt === undefined ? 'none' : String(plan.vt),
  '--vt-mode',
  plan.vtMode,
  '--session',
  plan.profile,
  '--fresh',
]
export const seat_worker_argv = (prefix, plan) => [
  ...prefix,
  ...seat_args(plan),
  ...(plan.vtMode === 'handover' ? [] : ['--no-auto-activate']),
]
export const worker_env = (plan) => ({
  ...plan.server.env,
  DOMINUX_SEAT: plan.id,
  DISPLAY: `:${plan.display}`,
  DOMINUX_DISPLAY: plan.paths.displayFile,
})
const default_spawn = async ({ argv, env }) =>
  new Command(argv[0], { args: argv.slice(1), env, stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' }).spawn()
const stop_broker = async (broker) => {
  if (broker && typeof broker.stop === 'function') await attempt(() => broker.stop())
  return null
}
const roots_of = (flags = {}) => ({
  stateDir: typeof flags.stateDir === 'string' && flags.stateDir !== '' ? flags.stateDir : DEFAULT_STATE_DIR,
  runDir: typeof flags.runDir === 'string' && flags.runDir !== '' ? flags.runDir : DEFAULT_RUN_DIR,
})
const config_path_of = (flags) =>
  typeof flags.config === 'string' && flags.config !== '' ? flags.config : DEFAULT_CONFIG_PATH
const load_coordinator_config = (flags, options) =>
  options.loaded ??
    attempt(() => load_config(config_path_of(flags), options.config_io ?? {}))
const config_errors = (loaded) => {
  if (loaded instanceof Error) return [loaded.message]
  return loaded?.errors ?? ['cannot read seat config']
}
const report_errors = (errors) => {
  for (const error of errors) console.error(`dominux: ${error}`)
  return 1
}
const probe_for = async (roots, options) => {
  const probe = options.probe ??
    await attempt(() =>
      probe_seats({
        runDir: roots.runDir,
        ...(options.lockDir ? { lockDir: options.lockDir } : {}),
        ...(options.socketDir ? { socketDir: options.socketDir } : {}),
        io: options.probe_io ?? {},
      })
    )
  return probe instanceof Error ? {} : probe
}
const prefix_for = (options) => attempt(() => options.prefix ?? command_prefix())
const dry_run = (base, prefix) => {
  if (base.brokerNeeded) console.log('would: broker /run/dominux/seatd.sock')
  for (const plan of base.plans) console.log(`would: ${seat_worker_argv(prefix, plan).join(' ')}`)
  for (const entry of base.deferred) console.log(`deferred: seat ${entry.seat} (${entry.reason})`)
  return 0
}
const start_broker_for = async (loaded, options, base) => {
  if (!base.brokerNeeded) return { broker: null, leaseAvailable: true }
  if (options.disable_broker === true) return { broker: null, leaseAvailable: false }
  const startBroker = options.start_broker ?? start_lease_broker
  const started = await attempt(() =>
    startBroker({
      seats: loaded.config,
      ...(options.socketPath ? { socketPath: options.socketPath } : {}),
      ...(options.broker_options ?? {}),
    })
  )
  if (started instanceof Error || !started) {
    console.error('dominux: shared-GPU lease broker unavailable; falling back to handover')
    return { broker: null, leaseAvailable: false }
  }
  return { broker: started, leaseAvailable: true }
}
const plan_after_broker = async (loaded, probe, roots, options, leaseAvailable, base) => {
  if (leaseAvailable) return base
  return coordinator_plan({ config: loaded.config, probe, roots, leaseAvailable: false, all: options.all === true })
}
const report_deferred = (deferred) => {
  for (const entry of deferred ?? []) console.error(`dominux: seat ${entry.seat} deferred: ${entry.reason}`)
}
const spawn_worker = async (plan, { prefix, spawn, flags, live }) => {
  const child = await attempt(() =>
    spawn({
      argv: seat_worker_argv(prefix, plan),
      env: worker_env(plan),
      plan,
      flags,
      live,
    })
  )
  if (child instanceof Error) return { plan, code: 1, error: child }
  if (child?.pid !== undefined) live.children.add(child)
  const status = await attempt(() => child?.status ?? child)
  if (status instanceof Error) return { plan, code: 1, error: status }
  return { plan, code: Number.isInteger(status?.code) ? status.code : status?.success === false ? 1 : 0 }
}
const run_workers = async (planned, context) => {
  try {
    const outcomes = await Promise.all(planned.plans.map((plan) => spawn_worker(plan, context)))
    return outcomes.every((outcome) => outcome.code === 0) ? 0 : 1
  } finally {
    await stop_broker(context.broker)
  }
}
export const run_coordinator = async (flags = {}, options = {}) => {
  const roots = roots_of(flags)
  const loaded = await load_coordinator_config(flags, options)
  if (loaded instanceof Error || !loaded?.ok) return report_errors(config_errors(loaded))
  const probe = await probe_for(roots, options)
  const base = await coordinator_plan({ config: loaded.config, probe, roots, all: options.all === true })
  if (!base.ok) return report_errors(base.errors ?? ['invalid seat plan'])
  if (base.plans.length === 0) return 0
  const prefix = await prefix_for(options)
  if (prefix instanceof Error) {
    console.error(`dominux: ${prefix.message}`)
    return 1
  }
  if (flags.dryRun === true) return dry_run(base, prefix)
  const { broker, leaseAvailable } = await start_broker_for(loaded, options, base)
  const planned = await plan_after_broker(loaded, probe, roots, options, leaseAvailable, base)
  if (!planned.ok) {
    await stop_broker(broker)
    return report_errors(planned.errors ?? ['invalid seat plan'])
  }
  report_deferred(planned.deferred)
  const context = {
    broker,
    spawn: options.spawn ?? default_spawn,
    prefix,
    flags,
    live: { stopped: false, children: new Set() },
  }
  return run_workers(planned, context)
}
