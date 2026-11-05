// service — render and manage the dominux systemd units.

import { mkdir, writeFile, remove, env } from 'rt:io'
import { service } from 'rt:service'
import { run as spawn, run_inherit } from './exec.js'
import { data_dir } from './layout.js'
import { random_name } from './stage.js'

const the_error = (error) => error

const UNITS = Object.freeze(['dominux.service', 'dominux-update.service', 'dominux-update.timer'])
const TIMER = 'dominux-update.timer'
const MAIN = 'dominux.service'

const root_of = (flags) => `${data_dir(flags)}/current`

const main_spec = (root, scope) => ({
  name: 'dominux',
  scope,
  description: 'dominux Vulkan X11 session',
  exec: [`${root}/bin/dominux`, 'session', '--service'],
  type: 'simple',
  restart: 'on-failure',
  restartSec: 6,
  timeoutStopSec: 10,
  after: [],
  env: { DOMINUX_ROOT: root },
  environmentFile: ['-%h/.config/dominux/env'],
  wantedBy: 'default.target',
})

const update_spec = (root, scope) => ({
  name: 'dominux-update',
  scope,
  description: 'dominux release update',
  exec: [`${root}/bin/dominux`, 'update'],
  type: 'oneshot',
  restart: 'no',
  after: ['network-online.target'],
  wants: ['network-online.target'],
  env: { DOMINUX_ROOT: root },
  wantedBy: 'default.target',
})

const timer_unit = () => `[Unit]
Description=dominux daily update check

[Timer]
OnCalendar=daily
Persistent=true
RandomizedDelaySec=6h
Unit=dominux-update.service

[Install]
WantedBy=timers.target
`

const render = (flags) => {
  const root = root_of(flags)
  const scope = flags.scope === 'system' ? 'system' : 'user'
  return new Map([
    [MAIN, service(main_spec(root, scope)).unit()],
    ['dominux-update.service', service(update_spec(root, scope)).unit()],
    [TIMER, timer_unit()],
  ])
}

const unit_dir = (scope) =>
  scope === 'system' ? '/etc/systemd/system' : `${env('HOME') ?? '/'}/.config/systemd/user`

const systemctl = (scope, args) =>
  (scope === 'system' ? ['sudo', 'systemctl', ...args] : ['systemctl', '--user', ...args])

const journalctl = (scope, args) =>
  (scope === 'system' ? ['sudo', 'journalctl', ...args] : ['journalctl', '--user', ...args])

const show = (flags, text) => console.log(flags.dryRun ? `would: ${text}` : text)

const systemd_available = async (scope) => {
  const argv = scope === 'system' ? ['systemctl', 'show-environment'] : ['systemctl', '--user', 'show-environment']
  const result = await spawn(argv)
  return result !== null && !(result instanceof Error) && result.success === true
}

const write_unit = async (path, text, scope, flags) => {
  show(flags, `write ${path}`)
  if (flags.dryRun) return
  if (scope !== 'system') {
    await mkdir(unit_dir(scope))
    await writeFile(path, text)
    return
  }
  const tmp = `/tmp/dominux-unit-${random_name()}.service`
  await writeFile(tmp, text)
  await spawn(['sudo', 'install', '-m', '644', tmp, path])
  await remove(tmp).catch(the_error)
}

const call = async (scope, args, flags) => {
  show(flags, systemctl(scope, args).join(' '))
  if (flags.dryRun) return true
  const result = await spawn(systemctl(scope, args), { stdout: { encoding: 'utf8' }, stderr: { encoding: 'utf8' } })
  if (result === null || result instanceof Error || !result.success) {
    const detail = result?.stderr ? String(result.stderr).trim() : ''
    console.error(`dominux: systemctl ${args.join(' ')} failed${detail ? `: ${detail}` : ''}`)
    return false
  }
  return true
}

const scope_of = (flags) => (flags.scope === 'system' ? 'system' : 'user')

const install = async (flags) => {
  const scope = scope_of(flags)
  const units = render(flags)
  for (const [name, text] of units) {
    await write_unit(`${unit_dir(scope)}/${name}`, text, scope, flags)
    if (flags.verbose) console.log(text)
  }
  if (flags.dryRun) {
    show(flags, systemctl(scope, ['daemon-reload']).join(' '))
    show(flags, systemctl(scope, ['enable', MAIN, TIMER]).join(' '))
    if (flags.now) show(flags, systemctl(scope, ['start', MAIN]).join(' '))
    return 0
  }
  await call(scope, ['daemon-reload'], flags)
  if (!await systemd_available(scope)) {
    console.warn(`dominux: the ${scope} systemd manager is not reachable; units were written but not enabled`)
    return 0
  }
  await call(scope, ['enable', MAIN, TIMER], flags)
  if (flags.now) await call(scope, ['start', MAIN], flags)
  return 0
}

const uninstall = async (flags) => {
  const scope = scope_of(flags)
  if (!flags.dryRun && await systemd_available(scope)) {
    await call(scope, ['disable', '--now', MAIN], flags)
    await call(scope, ['disable', '--now', TIMER], flags)
  }
  for (const name of UNITS) {
    show(flags, `remove ${unit_dir(scope)}/${name}`)
    if (!flags.dryRun) await remove(`${unit_dir(scope)}/${name}`).catch(the_error)
  }
  await call(scope, ['daemon-reload'], flags)
  return 0
}

const VERB_FLAGS = { enable: 'enable', disable: 'disable', start: 'start', stop: 'stop', restart: 'restart' }

const simple_verb = async (verb, flags) => {
  const scope = scope_of(flags)
  if (!flags.dryRun && !await systemd_available(scope)) {
    console.error(`dominux: the ${scope} systemd manager is not reachable`)
    return 1
  }
  return (await call(scope, [VERB_FLAGS[verb], MAIN], flags)) ? 0 : 1
}

const status = async (flags) => {
  const scope = scope_of(flags)
  const argv = systemctl(scope, ['status', '--no-pager', MAIN])
  show(flags, argv.join(' '))
  if (flags.dryRun) return 0
  const result = await spawn(argv, { stdout: { encoding: 'utf8' }, stderr: { encoding: 'utf8' } })
  if (result === null || result instanceof Error) return 1
  if (result.stdout) console.log(String(result.stdout))
  return result.success ? 0 : 1
}

const log = async (flags) => {
  const scope = scope_of(flags)
  const argv = journalctl(scope, ['-u', MAIN, '-n', '80', '-f'])
  show(flags, argv.join(' '))
  if (flags.dryRun) return 0
  const result = await run_inherit(argv)
  return result !== null && !(result instanceof Error) && result.success ? 0 : 1
}

const list = async (flags) => {
  const scope = scope_of(flags)
  for (const name of UNITS) {
    const result = await spawn(['test', '-f', `${unit_dir(scope)}/${name}`])
    const found = result !== null && !(result instanceof Error) && result.success
    console.log(`${found ? 'installed' : 'missing  '}  ${name}  ${unit_dir(scope)}/${name}`)
  }
  return 0
}

const VERBS = Object.freeze({
  install,
  uninstall,
  enable: (flags) => simple_verb('enable', flags),
  disable: (flags) => simple_verb('disable', flags),
  start: (flags) => simple_verb('start', flags),
  stop: (flags) => simple_verb('stop', flags),
  restart: (flags) => simple_verb('restart', flags),
  status,
  log,
  list,
})

export const run = async (argv, flags = {}) => {
  const verb = argv[0] ?? 'list'
  const action = VERBS[verb]
  if (action === undefined) {
    console.error(`dominux: unknown service verb ${verb}`)
    console.error(`usage: dominux service [${Object.keys(VERBS).join('|')}] [--scope=user|system] [--now] [--dry-run]`)
    return 2
  }
  return action(flags)
}
