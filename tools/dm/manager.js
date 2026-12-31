import { env, mkdir, readFile } from 'rt:io'
import { run } from '../cli/exec.js'
import { PAM_PATH, read_pam_service } from '../cli/pam.js'
import { stage_text } from '../cli/stage.js'
import { data_dir } from '../cli/layout.js'
import { PREFIX } from '../cli/paths.js'
import { attempt, the_error, the_null } from '../../src/async.js'
import {
  DM_ALIAS,
  DM_UNIT,
  enable_plan,
  KNOWN_DMS,
  normalize_state,
  render_dm_unit,
  render_state,
  resolve_previous,
  restore_plan,
  unit_name,
} from './units.js'
export {
  ALIAS_PATH,
  DM_ALIAS,
  DM_UNIT,
  enable_plan,
  KNOWN_DMS,
  normalize_state,
  render_dm_unit,
  render_state,
  resolve_previous,
  restore_plan,
  unit_name,
  UNIT_PATH,
} from './units.js'
const ENABLED_STATES = new Set(['enabled', 'enabled-runtime'])
const ROOT_FAILURE = /permission|denied|not permitted|must be root|authentication|tty/i
const UNIT_DIRS = ['/etc/systemd/system', '/usr/lib/systemd/system', '/lib/systemd/system']
const output_options = { stdout: { encoding: 'utf8' }, stderr: { encoding: 'utf8' } }
const under = (root, path) => `${root === '/' ? '' : root}${path}`
const execute = (flags) => flags.run ?? run
export const sys_root = (flags = {}) => flags.root ?? env('DOMINUX_DM_ROOT') ?? ''
const is_system_root = (flags) => sys_root(flags) === '' || sys_root(flags) === '/'
export const state_path = (flags = {}) =>
  flags.statePath ?? env('DOMINUX_DM_STATE') ?? under(sys_root(flags), '/var/lib/dominux/dm.json')
export const dm_paths = (flags = {}) => ({
  unit: under(sys_root(flags), `/etc/systemd/system/${DM_UNIT}`),
  alias: under(sys_root(flags), `/etc/systemd/system/${DM_ALIAS}`),
  state: state_path(flags),
})
const versioned_root = (prefix) => {
  const versioned = /^(.*)\/versions\/[^/]+$/.exec(prefix)
  return versioned === null ? null : `${versioned[1]}/current`
}
export const root_of = (flags = {}) => {
  if (flags.prefix) return `${flags.prefix}/current`
  const versioned = versioned_root(PREFIX)
  if (versioned !== null) return versioned
  return /\/current$/.test(PREFIX) ? PREFIX : `${data_dir(flags)}/current`
}
const parse_json = (text) => attempt(() => JSON.parse(text))
export const read_state = async (flags = {}) => {
  const text = await readFile(state_path(flags), { encoding: 'utf8' }).catch(the_null)
  if (text === null) return {}
  const parsed = await parse_json(text)
  return parsed instanceof Error || parsed === null || typeof parsed !== 'object' ? {} : parsed
}
const graphical_choice = (flags, current) => (flags.graphical === true ? true : flags.tui === true ? false : current)
const run_command = (flags, argv) => attempt(() => execute(flags)(argv, output_options))
const query = async (flags, argv) => {
  const result = await run_command(flags, argv)
  if (result === null || result instanceof Error || result.success !== true) return null
  return String(result.stdout ?? '').trim()
}
const succeeded = async (flags, argv) => {
  const result = await run_command(flags, argv)
  return result !== null && !(result instanceof Error) && result.success === true
}
const is_root = async (flags) => (await query(flags, ['id', '-u'])) === '0'
const enabled = async (flags, unit) => ENABLED_STATES.has(await query(flags, ['systemctl', 'is-enabled', unit]))
const default_target = async (flags) => (await query(flags, ['systemctl', 'get-default'])) ?? 'graphical.target'
const existing_unit = async (flags, unit, dir) => {
  const path = under(sys_root(flags), `${dir}/${unit}`)
  return await succeeded(flags, ['test', '-e', path]) ? path : null
}
const fragment_path = async (flags, unit) => {
  const shown = await query(flags, ['systemctl', 'show', '-p', 'FragmentPath', '--value', unit])
  if (shown !== null && shown !== '') return shown
  for (const dir of UNIT_DIRS) {
    const found = await existing_unit(flags, unit, dir)
    if (found !== null) return found
  }
  return null
}
const alias_target = async (flags) => {
  const alias = await query(flags, ['readlink', '-f', dm_paths(flags).alias])
  return alias !== null && alias !== '' && await succeeded(flags, ['test', '-e', alias]) ? alias : null
}
const known_enabled = async (flags) => {
  const known = []
  for (const unit of KNOWN_DMS) if (await enabled(flags, unit)) known.push(unit)
  return known
}
const detect_current = async (flags) => {
  const target = await alias_target(flags)
  const from_alias = unit_name(target)
  if (from_alias !== null && from_alias !== DM_ALIAS) return { unit: from_alias, path: target }
  const unit = resolve_previous({ enabled: await known_enabled(flags) })
  return unit === null ? null : { unit, path: await fragment_path(flags, unit) }
}
export const current_display_manager = async (flags = {}) => (await detect_current(flags))?.unit ?? null
const failure = (argv, result) => {
  const detail = result instanceof Error ? result.message : String(result?.stderr ?? '').trim()
  const root_hint = argv[0] === 'sudo' || ROOT_FAILURE.test(detail)
  return `dominux: ${argv.join(' ')} failed${detail === '' ? '' : `: ${detail}`}${
    root_hint ? '\n  this step needs root; rerun it as root or through sudo' : ''
  }`
}
const final_argv = async (flags, argv) => is_system_root(flags) && !await is_root(flags) ? ['sudo', ...argv] : argv
const call = async (flags, argv) => {
  const final = await final_argv(flags, argv)
  if (flags.dryRun) {
    console.log(`would: ${final.join(' ')}`)
    return true
  }
  const result = await run_command(flags, final)
  if (result !== null && !(result instanceof Error) && result.success === true) return true
  console.error(failure(final, result))
  return false
}
const write_file_text = async (path, text) => {
  await mkdir(path.slice(0, path.lastIndexOf('/'))).catch(the_error)
  return stage_text(path, text)
}
const write_system = async (flags, path, text) => {
  if (flags.dryRun) {
    console.log(`would: install ${path}`)
    return true
  }
  const written = await write_file_text(path, text)
  if (!(written instanceof Error)) return true
  console.error(`dominux: could not write ${path}: ${written.message}`)
  return false
}
const shell_quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`
const shell_line = (argv) => argv.map(shell_quote).join(' ')
const detach = async (flags, plan) => {
  const scheduled = await call(flags, [
    'systemd-run',
    '--collect',
    '--quiet',
    `--unit=dominux-dm-restore-${Date.now()}`,
    '/bin/sh',
    '-c',
    plan.map(shell_line).join(' && '),
  ])
  if (scheduled) console.log('dominux: restore scheduled; the greeter may now exit')
  return scheduled
}
const run_plan = async (flags, plan) => {
  for (const argv of plan) if (!await call(flags, argv)) return false
  return true
}
const execute_plan = async (flags, plan, detachWhenNeeded = false) => {
  if (flags.dryRun) {
    for (const argv of plan) console.log(`would: ${argv.join(' ')}`)
    return true
  }
  if (detachWhenNeeded && is_system_root(flags) && env('INVOCATION_ID') !== null) return detach(flags, plan)
  return run_plan(flags, plan)
}
const write_unit = (flags) =>
  write_system(flags, dm_paths(flags).unit, render_dm_unit(root_of(flags), { tty: flags.tty ?? 'tty1' }))
const write_pam = async (flags) => {
  const text = await read_pam_service({ root: sys_root(flags) })
  if (text instanceof Error) {
    console.error(`dominux: ${PAM_PATH} source is missing; PAM login will fall back to su`)
    return true
  }
  return write_system(flags, under(sys_root(flags), PAM_PATH), text)
}
export const install = async (flags = {}) => {
  if (!await write_unit(flags) || !await write_pam(flags)) return 1
  return (await call(flags, ['systemctl', 'daemon-reload'])) ? 0 : 1
}
const updated_state = async (flags, existing) => {
  const state = normalize_state(existing)
  state.graphical = graphical_choice(flags, state.graphical)
  if (state.previous !== null && state.previousPath === null) {
    state.previousPath = await fragment_path(flags, state.previous)
  }
  return state
}
const fresh_state = async (flags, current) => {
  const previous = current?.unit === DM_UNIT || current?.unit === DM_ALIAS ? null : current?.unit ?? null
  return {
    previous,
    previousPath: previous === null ? null : current?.path ?? await fragment_path(flags, previous),
    previousEnabled: previous === null ? false : await enabled(flags, previous),
    defaultTarget: await default_target(flags),
    installedAt: new Date().toISOString(),
    graphical: graphical_choice(flags, null),
  }
}
const save_previous = async (flags, current) => {
  const existing = await read_state(flags)
  const state = Object.prototype.hasOwnProperty.call(existing, 'previous')
    ? await updated_state(flags, existing)
    : await fresh_state(flags, current)
  return await write_system(flags, state_path(flags), render_state(state)) ? state : null
}
const enable_plan_of = (state, paths, flags) =>
  enable_plan({
    previous: state.previous,
    previousEnabled: state.previousEnabled,
    unitPath: paths.unit,
    aliasPath: paths.alias,
    defaultTarget: state.defaultTarget ?? 'graphical.target',
    now: flags.now === true,
  })
export const enable = async (flags = {}) => {
  const paths = dm_paths(flags)
  const state = await save_previous(flags, await detect_current(flags))
  if (state === null || !await write_unit(flags) || !await write_pam(flags)) return 1
  if (!await execute_plan(flags, enable_plan_of(state, paths, flags))) return 1
  console.log(`dominux: ${DM_UNIT} is the display manager${state.previous === null ? '' : ` (was ${state.previous})`}`)
  return 0
}
const disable_plan = async (flags, state, paths) => {
  const previousPath = state.previous === null ? null : state.previousPath ?? await fragment_path(flags, state.previous)
  return {
    previousPath,
    plan: restore_plan({
      previous: state.previous,
      previousPath,
      previousEnabled: state.previousEnabled,
      aliasPath: paths.alias,
      defaultTarget: state.defaultTarget,
      oursEnabled: await enabled(flags, DM_UNIT),
      now: flags.now === true,
    }),
  }
}
export const disable = async (flags = {}) => {
  const paths = dm_paths(flags)
  const state = normalize_state(await read_state(flags))
  const { plan, previousPath } = await disable_plan(flags, state, paths)
  if (!await execute_plan(flags, plan, true)) return 1
  if (state.previous !== null && previousPath === null) {
    console.warn(`dominux: ${state.previous} has no recorded unit path; check \`systemctl enable ${state.previous}\``)
  }
  console.log(`dominux: display manager restored${state.previous ? ` to ${state.previous}` : ''}`)
  return 0
}
export const uninstall = async (flags = {}) => {
  const code = await disable({ ...flags, now: true })
  if (code !== 0) return code
  if (!await call(flags, ['rm', '-f', dm_paths(flags).unit])) return 1
  if (!await call(flags, ['rm', '-f', state_path(flags)])) return 1
  await call(flags, ['systemctl', 'daemon-reload'])
  return 0
}
const current_info = async (flags) => {
  const current = await detect_current(flags)
  return { current: current?.unit ?? null, currentPath: current?.path ?? null }
}
const saved_info = async (flags) => {
  const state = normalize_state(await read_state(flags))
  return {
    previous: state.previous,
    previousPath: state.previousPath,
    previousEnabled: state.previousEnabled,
    graphical: state.graphical,
  }
}
const manager_info = async (flags, paths) => ({
  ours: await enabled(flags, DM_UNIT),
  unit: paths.unit,
  alias: paths.alias,
  aliasTarget: await query(flags, ['readlink', '-f', paths.alias]),
  defaultTarget: await default_target(flags),
})
export const status = async (flags = {}) => {
  const paths = dm_paths(flags)
  const current = await current_info(flags)
  const saved = await saved_info(flags)
  const manager = await manager_info(flags, paths)
  return { ...current, ...manager, ...saved }
}
const graphical_label = (value) => (value === true ? 'graphical' : value === false ? 'tui' : 'auto')
const status_lines = (info) => [
  `current:   ${info.current ?? 'none'}`,
  `dominux:   ${info.ours ? 'enabled' : 'not enabled'}`,
  `unit:      ${info.unit}`,
  `alias:     ${info.alias}${info.aliasTarget ? ` -> ${info.aliasTarget}` : ''}`,
  `target:    ${info.defaultTarget}`,
  `previous:  ${info.previous ?? 'none'}${info.previousEnabled ? ' (was enabled)' : ''}`,
  `greeter:   ${graphical_label(info.graphical)}`,
]
export const print_status = async (flags = {}) => {
  const info = await status(flags)
  if (flags.json) {
    console.log(JSON.stringify(info, null, 2))
    return 0
  }
  for (const line of status_lines(info)) console.log(line)
  return 0
}
