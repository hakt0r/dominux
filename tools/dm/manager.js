// manager — install and switch the systemd display-manager unit, recording the
// previous manager so `dominux dm restore` can put it back.

import { readFile, writeFile, remove, env } from 'rt:io'
import { exec_line } from 'rt:service'
import { run, run_trimmed } from '../cli/exec.js'
import { data_dir } from '../cli/layout.js'

export const DM_UNIT = 'dominux-dm.service'
export const DM_ALIAS = 'display-manager.service'
export const UNIT_PATH = `/etc/systemd/system/${DM_UNIT}`
export const ALIAS_PATH = `/etc/systemd/system/${DM_ALIAS}`
export const KNOWN_DMS = Object.freeze([
  'gdm.service', 'gdm3.service', 'sddm.service', 'plasmalogin.service', 'lightdm.service',
  'lxdm.service', 'slim.service', 'xdm.service', 'nodm.service', 'ly.service',
  'greetd.service', 'cosmic-greeter.service',
])

const the_null = () => null
const the_error = (error) => error

export const state_path = () => env('DOMINUX_DM_STATE') ?? '/var/lib/dominux/dm.json'

export const render_dm_unit = (root) => `[Unit]
Description=dominux display manager
After=systemd-user-sessions.service
Conflicts=getty@tty1.service

[Service]
Type=simple
ExecStart=${exec_line([`${root}/bin/dominux`, 'dm', 'greeter'])}
TTYPath=/dev/tty1
StandardInput=tty
StandardOutput=tty
StandardError=tty
Restart=on-failure
RestartSec=2

[Install]
WantedBy=graphical.target
`

export const render_state = ({ previous = null, previousEnabled = false, defaultTarget = 'graphical.target', installedAt = null } = {}) =>
  JSON.stringify({ previous, previousEnabled, defaultTarget, installedAt }, null, 2) + '\n'

export const read_state = async () => {
  const text = await readFile(state_path(), { encoding: 'utf8' }).catch(the_null)
  if (text === null) return {}
  const parsed = await Promise.resolve().then(() => JSON.parse(text)).catch(the_error)
  return parsed instanceof Error ? {} : parsed
}

const is_root = async () => (await run_trimmed(['id', '-u'])) === '0'
const privilege = async (argv) => (await is_root()) ? argv : ['sudo', ...argv]
const show = (flags, argv) => console.log(flags.dryRun ? `would: ${argv.join(' ')}` : argv.join(' '))

const call = async (flags, argv) => {
  show(flags, argv)
  if (flags.dryRun) return true
  const result = await run(argv, { stdout: { encoding: 'utf8' }, stderr: { encoding: 'utf8' } })
  if (result === null || result instanceof Error || !result.success) {
    const detail = result?.stderr ? String(result.stderr).trim() : ''
    if (detail !== '') console.error(`dominux: ${argv.join(' ')}: ${detail}`)
    return false
  }
  return true
}

const write_system = async (flags, path, text, mode = '644') => {
  if (flags.dryRun) {
    console.log(`would: install ${path}`)
    return true
  }
  const tmp = `/tmp/dominux-dm-${Date.now()}-${path.split('/').pop()}`
  await writeFile(tmp, text)
  const argv = await privilege(['install', '-D', '-m', mode, tmp, path])
  const result = await call(flags, argv)
  await remove(tmp).catch(the_error)
  return result
}

const remove_system = async (flags, path) => {
  if (flags.dryRun) {
    console.log(`would: remove ${path}`)
    return true
  }
  return call(flags, await privilege(['rm', '-f', path]))
}

export const current_display_manager = async () => {
  const target = await run_trimmed(['readlink', '-f', ALIAS_PATH])
  if (target !== null && target !== '') {
    const exists = await run(['test', '-e', target])
    if (exists !== null && !(exists instanceof Error) && exists.success) return target.split('/').pop()
  }
  for (const unit of KNOWN_DMS) if (await enabled(unit)) return unit
  return null
}

const enabled = async (unit) => (await run_trimmed(['systemctl', 'is-enabled', unit])) === 'enabled'
const default_target = async () => (await run_trimmed(['systemctl', 'get-default'])) ?? 'graphical.target'

export const root_of = (flags = {}) => `${data_dir(flags)}/current`

export const install = async (flags = {}) => {
  const root = root_of(flags)
  const written = await write_system(flags, UNIT_PATH, render_dm_unit(root), '644')
  await call(flags, await privilege(['systemctl', 'daemon-reload']))
  return written ? 0 : 1
}

const save_previous = async (flags, current) => {
  const state = await read_state()
  if (state.previous !== undefined) return state
  const saved = {
    previous: current,
    previousEnabled: current === null ? false : await enabled(current),
    defaultTarget: await default_target(),
    installedAt: new Date().toISOString(),
  }
  if (!flags.dryRun) {
    await write_system(flags, state_path(), render_state(saved), '644')
  }
  return saved
}

export const enable = async (flags = {}) => {
  const current = await current_display_manager()
  const state = await save_previous(flags, current)
  const installed = await install(flags)
  if (installed !== 0) return installed
  if (current !== null && current !== DM_UNIT) await call(flags, await privilege(['systemctl', 'disable', current]))
  await call(flags, await privilege(['systemctl', 'enable', DM_UNIT]))
  await call(flags, await privilege(['ln', '-sf', UNIT_PATH, ALIAS_PATH]))
  await call(flags, await privilege(['systemctl', 'set-default', 'graphical.target']))
  await call(flags, await privilege(['systemctl', 'daemon-reload']))
  if (flags.now) await call(flags, await privilege(['systemctl', 'restart', DM_ALIAS]))
  console.log(`dominux: ${DM_UNIT} is the display manager${state.previous ? ` (was ${state.previous})` : ''}`)
  return 0
}

export const disable = async (flags = {}) => {
  const state = await read_state()
  await call(flags, await privilege(['systemctl', 'disable', '--now', DM_UNIT]))
  await remove_system(flags, ALIAS_PATH)
  if (flags.now) await call(flags, await privilege(['systemctl', 'set-default', state.defaultTarget ?? 'graphical.target']))
  if (state.previousEnabled && state.previous) {
    await call(flags, await privilege(['systemctl', 'enable', state.previous]))
    if (flags.now && state.previousEnabled) await call(flags, await privilege(['systemctl', 'start', state.previous]))
  } else if (flags.now) {
    await call(flags, await privilege(['systemctl', 'set-default', state.defaultTarget ?? 'graphical.target']))
  }
  await call(flags, await privilege(['systemctl', 'daemon-reload']))
  console.log(`dominux: display manager restored${state.previous ? ` to ${state.previous}` : ''}`)
  return 0
}

export const uninstall = async (flags = {}) => {
  const code = await disable({ ...flags, now: false })
  await remove_system(flags, UNIT_PATH)
  return code
}

export const status = async () => {
  const current = await current_display_manager()
  const state = await read_state()
  const ours = await enabled(DM_UNIT)
  return {
    current,
    ours,
    unit: UNIT_PATH,
    alias: ALIAS_PATH,
    defaultTarget: await default_target(),
    previous: state.previous ?? null,
    previousEnabled: state.previousEnabled ?? false,
  }
}

export const print_status = async (flags = {}) => {
  const info = await status()
  if (flags.json) {
    console.log(JSON.stringify(info, null, 2))
    return 0
  }
  console.log(`current:   ${info.current ?? 'none'}`)
  console.log(`dominux:   ${info.ours ? 'enabled' : 'not enabled'}`)
  console.log(`unit:      ${info.unit}`)
  console.log(`alias:     ${info.alias}`)
  console.log(`target:    ${info.defaultTarget}`)
  console.log(`previous:  ${info.previous ?? 'none'}${info.previousEnabled ? ' (was enabled)' : ''}`)
  return 0
}
