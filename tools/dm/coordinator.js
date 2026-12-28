// coordinator — the root DM reads /etc/dominux/seats.json, hosts the shared-GPU
// lease socket when needed, and spawns one per-seat worker process per enabled
// seat. Single-seat installs keep the same worker shape and paths.

import { Command } from 'rt:process'
import { load_config, DEFAULT_CONFIG_PATH } from '../../src/seat/config.js'
import { build_plan, DEFAULT_RUN_DIR, DEFAULT_STATE_DIR } from '../../src/seat/plan.js'
import { probe_seats } from '../../src/seat/probe.js'
import { command_prefix } from './greeter.js'
import { start_lease_broker } from './seatd.js'

const the_error = (error) => error

const card_counts = (plans) => {
  const counts = new Map()
  for (const plan of plans) {
    for (const card of plan.cards ?? []) counts.set(card.path, (counts.get(card.path) ?? 0) + 1)
  }
  return counts
}

const shared_cards = (plan, counts) =>
  (plan.cards ?? []).filter((card) => card.shared === true || (counts.get(card.path) ?? 0) > 1)

export const needs_broker = (plans) =>
  plans.some((plan) => plan.leaseRequired === true || (plan.cards ?? []).some((card) => card.shared === true)) ||
  [...card_counts(plans).values()].some((count) => count > 1)

export const lease_fallback = (plans, { leaseAvailable = false } = {}) => {
  const counts = card_counts(plans)
  const claimed = new Set()
  const kept = []
  const deferred = []
  for (const plan of [...plans].sort((left, right) => String(left.id).localeCompare(String(right.id)))) {
    const shared = shared_cards(plan, counts)
    if (leaseAvailable || shared.length === 0) {
      kept.push(plan)
      continue
    }
    const card = shared[0].path
    if (claimed.has(card)) {
      deferred.push({ seat: plan.id, card, reason: 'lease unavailable for shared card' })
      continue
    }
    claimed.add(card)
    const env = { ...plan.server.env, DOMINUX_VT_MODE: 'handover' }
    delete env.DOMINUX_SEAT_LEASE
    kept.push({
      ...plan,
      vtMode: 'handover',
      leaseFallback: true,
      leaseRequired: false,
      server: { ...plan.server, env },
      session: { ...plan.session, env: { ...plan.session.env, DOMINUX_VT_MODE: 'handover' } },
    })
  }
  return { plans: kept, deferred }
}

export const coordinator_plan = async (options = {}) => {
  const built = build_plan(options.config, {
    ...(options.roots ? { roots: options.roots } : {}),
    probe: options.probe ?? {},
  })
  if (!built.ok) return built
  const enabled = options.all === true ? built.plans : built.plans.filter((plan) => plan.dm !== false)
  const fallback = lease_fallback(enabled, { leaseAvailable: options.leaseAvailable !== false })
  return {
    ok: true,
    plans: fallback.plans,
    deferred: fallback.deferred,
    brokerNeeded: needs_broker(fallback.plans),
    all: built.plans,
  }
}

export const seat_worker_argv = (prefix, plan) => [
  ...prefix,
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
  ...(plan.vtMode === 'handover' ? [] : ['--no-auto-activate']),
]

export const worker_env = (plan) => ({
  ...plan.server.env,
  DOMINUX_SEAT: plan.id,
  DISPLAY: `:${plan.display}`,
  DOMINUX_DISPLAY: plan.paths.displayFile,
})

const default_spawn = async ({ argv, env }) => {
  const child = await new Command(argv[0], {
    args: argv.slice(1),
    env,
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  }).spawn()
  return child
}

const stop_broker = async (broker) => {
  if (broker && typeof broker.stop === 'function') await Promise.resolve().then(() => broker.stop()).catch(the_error)
  return null
}

const roots_of = (flags = {}) => ({
  stateDir: typeof flags.stateDir === 'string' && flags.stateDir !== '' ? flags.stateDir : DEFAULT_STATE_DIR,
  runDir: typeof flags.runDir === 'string' && flags.runDir !== '' ? flags.runDir : DEFAULT_RUN_DIR,
})

export const run_coordinator = async (flags = {}, options = {}) => {
  const roots = roots_of(flags)
  const loaded = options.loaded ?? await load_config(
    typeof flags.config === 'string' && flags.config !== '' ? flags.config : DEFAULT_CONFIG_PATH,
    options.config_io ?? {},
  ).catch(the_error)
  if (loaded instanceof Error || !loaded?.ok) {
    const errors = loaded instanceof Error ? [loaded.message] : loaded?.errors ?? ['cannot read seat config']
    for (const error of errors) console.error(`dominux: ${error}`)
    return 1
  }
  const probe = options.probe ?? await probe_seats({
    runDir: roots.runDir,
    ...(options.lockDir ? { lockDir: options.lockDir } : {}),
    ...(options.socketDir ? { socketDir: options.socketDir } : {}),
    io: options.probe_io ?? {},
  }).catch(the_error)
  const base = await coordinator_plan({ config: loaded.config, probe: probe instanceof Error ? {} : probe, roots, all: options.all === true })
  if (!base.ok) {
    for (const error of base.errors ?? ['invalid seat plan']) console.error(`dominux: ${error}`)
    return 1
  }
  if (base.plans.length === 0) return 0
  const prefix = await Promise.resolve().then(() => options.prefix ?? command_prefix()).catch(the_error)
  if (prefix instanceof Error) {
    console.error(`dominux: ${prefix.message}`)
    return 1
  }
  const dryRun = flags.dryRun === true
  const brokerNeeded = base.brokerNeeded
  if (dryRun) {
    if (brokerNeeded) console.log(`would: broker /run/dominux/seatd.sock`)
    for (const plan of base.plans) console.log(`would: ${seat_worker_argv(prefix, plan).join(' ')}`)
    for (const entry of base.deferred) console.log(`deferred: seat ${entry.seat} (${entry.reason})`)
    return 0
  }
  let broker = null
  let leaseAvailable = true
  if (brokerNeeded) {
    if (options.disable_broker === true) leaseAvailable = false
    else {
      const startBroker = options.start_broker ?? start_lease_broker
      const started = await Promise.resolve().then(() => startBroker({
        seats: loaded.config,
        ...(options.socketPath ? { socketPath: options.socketPath } : {}),
        ...(options.broker_options ?? {}),
      })).catch(the_error)
      if (started instanceof Error || !started) {
        leaseAvailable = false
        console.error(`dominux: shared-GPU lease broker unavailable; falling back to handover`)
      } else {
        broker = started
      }
    }
  }
  const planned = leaseAvailable ? base : await coordinator_plan({
    config: loaded.config,
    probe: probe instanceof Error ? {} : probe,
    roots,
    leaseAvailable: false,
    all: options.all === true,
  })
  if (!planned.ok) {
    await stop_broker(broker)
    for (const error of planned.errors ?? ['invalid seat plan']) console.error(`dominux: ${error}`)
    return 1
  }
  for (const entry of planned.deferred ?? []) {
    console.error(`dominux: seat ${entry.seat} deferred: ${entry.reason}`)
  }
  const spawn = options.spawn ?? default_spawn
  const live = { stopped: false, children: new Set() }
  try {
    const outcomes = await Promise.all(planned.plans.map(async (plan) => {
      const argv = seat_worker_argv(prefix, plan)
      const child = await Promise.resolve().then(() => spawn({
        argv,
        env: worker_env(plan),
        plan,
        flags,
        live,
      })).catch(the_error)
      if (child instanceof Error) return { plan, code: 1, error: child }
      if (child?.pid !== undefined) live.children.add(child)
      const status = await Promise.resolve(child?.status ?? child).catch(the_error)
      if (status instanceof Error) return { plan, code: 1, error: status }
      const code = Number.isInteger(status?.code) ? status.code : status?.success === false ? 1 : 0
      return { plan, code }
    }))
    return outcomes.every((outcome) => outcome.code === 0) ? 0 : 1
  } finally {
    await stop_broker(broker)
  }
}
