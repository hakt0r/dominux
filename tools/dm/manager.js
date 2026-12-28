import { readFile, mkdir, env } from 'rt:io'
import { run } from '../cli/exec.js'
import { PAM_PATH, read_pam_service } from '../cli/pam.js'
import { stage_text } from '../cli/stage.js'
import { data_dir } from '../cli/layout.js'
import { PREFIX } from '../cli/paths.js'
import { DM_UNIT, DM_ALIAS, KNOWN_DMS, enable_plan, normalize_state, render_dm_unit, render_state, resolve_previous, restore_plan, unit_name,} from './units.js'
export { ALIAS_PATH, DM_ALIAS, DM_UNIT, KNOWN_DMS, UNIT_PATH, enable_plan, normalize_state, render_dm_unit,
  render_state, resolve_previous, restore_plan, unit_name,} from './units.js'
const ENABLED_STATES = new Set(['enabled', 'enabled-runtime']), ROOT_FAILURE = /permission|denied|not permitted|must be root|authentication|tty/i
const the_null = () => null, the_error = (error) => error
const under = (root, path) => `${root === '/' ? '' : root}${path}`
const execute = (flags) => flags.run ?? run, output_options = { stdout: { encoding: 'utf8' }, stderr: { encoding: 'utf8' } }
export const sys_root = (flags = {}) => flags.root ?? env('DOMINUX_DM_ROOT') ?? ''
const is_system_root = (flags) => sys_root(flags) === '' || sys_root(flags) === '/'
export const state_path = (flags = {}) => flags.statePath ?? env('DOMINUX_DM_STATE') ?? under(sys_root(flags), '/var/lib/dominux/dm.json')
export const dm_paths = (flags = {}) => ({ unit: under(sys_root(flags), `/etc/systemd/system/${DM_UNIT}`),
  alias: under(sys_root(flags), `/etc/systemd/system/${DM_ALIAS}`), state: state_path(flags),})
export const root_of = (flags = {}) => {
  if (flags.prefix) return `${flags.prefix}/current`
  const versioned = /^(.*)\/versions\/[^/]+$/.exec(PREFIX)
  if (versioned !== null) return `${versioned[1]}/current`
  return /\/current$/.test(PREFIX) ? PREFIX : `${data_dir(flags)}/current`
}
export const read_state = async (flags = {}) => {
  const text = await readFile(state_path(flags), { encoding: 'utf8' }).catch(the_null)
  if (text === null) return {}
  const parsed = await Promise.resolve().then(() => JSON.parse(text)).catch(the_error)
  return parsed instanceof Error || parsed === null || typeof parsed !== 'object' ? {} : parsed
}
const graphical_choice = (flags, current) => (flags.graphical === true ? true : flags.tui === true ? false : current)
const attempt = (flags, argv) => Promise.resolve().then(() => execute(flags)(argv, output_options)).catch(the_error)
const query = async (flags, argv) => {
  const result = await attempt(flags, argv)
  return result === null || result instanceof Error || result.success !== true ? null : String(result.stdout ?? '').trim()
}
const succeeded = async (flags, argv) => {
  const result = await attempt(flags, argv)
  return result !== null && !(result instanceof Error) && result.success === true
}
const is_root = async (flags) => (await query(flags, ['id', '-u'])) === '0'
const enabled = async (flags, unit) => ENABLED_STATES.has(await query(flags, ['systemctl', 'is-enabled', unit]))
const default_target = async (flags) => (await query(flags, ['systemctl', 'get-default'])) ?? 'graphical.target'
const fragment_path = async (flags, unit) => {
  const shown = await query(flags, ['systemctl', 'show', '-p', 'FragmentPath', '--value', unit])
  if (shown !== null && shown !== '') return shown
  for (const dir of ['/etc/systemd/system', '/usr/lib/systemd/system', '/lib/systemd/system']) {
    const path = under(sys_root(flags), `${dir}/${unit}`)
    if (await succeeded(flags, ['test', '-e', path])) return path
  }
  return null
}
const detect_current = async (flags) => {
  const alias = await query(flags, ['readlink', '-f', dm_paths(flags).alias])
  const target = alias !== null && alias !== '' && await succeeded(flags, ['test', '-e', alias]) ? alias : null, from_alias = unit_name(target)
  if (from_alias !== null && from_alias !== DM_ALIAS) return { unit: from_alias, path: target }
  const known = []
  for (const unit of KNOWN_DMS) if (await enabled(flags, unit)) known.push(unit)
  const unit = resolve_previous({ enabled: known })
  return unit === null ? null : { unit, path: await fragment_path(flags, unit) }
}
export const current_display_manager = async (flags = {}) => (await detect_current(flags))?.unit ?? null
const failure = (argv, result) => {
  const detail = result instanceof Error ? result.message : String(result?.stderr ?? '').trim(), root_hint = argv[0] === 'sudo' || ROOT_FAILURE.test(detail)
  return `dominux: ${argv.join(' ')} failed${detail === '' ? '' : `: ${detail}`}${root_hint ? '\n  this step needs root; rerun it as root or through sudo' : ''}`
}
const call = async (flags, argv) => {
  const final = is_system_root(flags) && !await is_root(flags) ? ['sudo', ...argv] : argv
  if (flags.dryRun) { console.log(`would: ${final.join(' ')}`); return true }
  const result = await attempt(flags, final)
  if (result === null || result instanceof Error || result.success !== true) { console.error(failure(final, result)); return false }
  return true
}
const write_system = async (flags, path, text) => {
  if (flags.dryRun) { console.log(`would: install ${path}`); return true }
  await mkdir(path.slice(0, path.lastIndexOf('/'))).catch(the_error)
  const written = await stage_text(path, text)
  if (written instanceof Error) { console.error(`dominux: could not write ${path}: ${written.message}`); return false }
  return true
}
const shell_quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`
const shell_line = (argv) => argv.map(shell_quote).join(' ')
const detach = async (flags, plan) => {
  const scheduled = await call(flags, ['systemd-run', '--collect', '--quiet', `--unit=dominux-dm-restore-${Date.now()}`, '/bin/sh', '-c', plan.map(shell_line).join(' && ')])
  if (scheduled) console.log('dominux: restore scheduled; the greeter may now exit')
  return scheduled
}
const execute_plan = async (flags, plan, detachWhenNeeded = false) => {
  if (flags.dryRun) { for (const argv of plan) console.log(`would: ${argv.join(' ')}`); return true }
  if (detachWhenNeeded && env('INVOCATION_ID') !== null) return detach(flags, plan)
  for (const argv of plan) if (!await call(flags, argv)) return false
  return true
}
const write_unit = (flags) => write_system(flags, dm_paths(flags).unit, render_dm_unit(root_of(flags), { tty: flags.tty ?? 'tty1' }))
const write_pam = async (flags) => {
  const text = await read_pam_service()
  if (text instanceof Error) { console.error(`dominux: ${PAM_PATH} source is missing; PAM login will fall back to su`); return true }
  return write_system(flags, under(sys_root(flags), PAM_PATH), text)
}
export const install = async (flags = {}) => {
  if (!await write_unit(flags) || !await write_pam(flags)) return 1
  return (await call(flags, ['systemctl', 'daemon-reload'])) ? 0 : 1
}

const save_previous = async (flags, current) => {
  const existing = await read_state(flags)
  if (Object.prototype.hasOwnProperty.call(existing, 'previous')) {
    const state = normalize_state(existing)
    state.graphical = graphical_choice(flags, state.graphical)
    if (state.previous !== null && state.previousPath === null) state.previousPath = await fragment_path(flags, state.previous)
    return await write_system(flags, state_path(flags), render_state(state)) ? state : null
  }
  const previous = current?.unit === DM_UNIT || current?.unit === DM_ALIAS ? null : current?.unit ?? null
  const saved = {
    previous,
    previousPath: previous === null ? null : current?.path ?? await fragment_path(flags, previous),
    previousEnabled: previous === null ? false : await enabled(flags, previous),
    defaultTarget: await default_target(flags),
    installedAt: new Date().toISOString(),
    graphical: graphical_choice(flags, null),
  }
  return await write_system(flags, state_path(flags), render_state(saved)) ? saved : null
}

export const enable = async (flags = {}) => {
  const paths = dm_paths(flags)
  const state = await save_previous(flags, await detect_current(flags))
  if (state === null || !await write_unit(flags) || !await write_pam(flags)) return 1
  const plan = enable_plan({
    previous: state.previous, previousEnabled: state.previousEnabled, unitPath: paths.unit, aliasPath: paths.alias,
    defaultTarget: state.defaultTarget ?? 'graphical.target', now: flags.now === true,
  })
  if (!await execute_plan(flags, plan)) return 1
  console.log(`dominux: ${DM_UNIT} is the display manager${state.previous === null ? '' : ` (was ${state.previous})`}`)
  return 0
}
export const disable = async (flags = {}) => {
  const paths = dm_paths(flags)
  const state = normalize_state(await read_state(flags))
  const previousPath = state.previous === null ? null : state.previousPath ?? await fragment_path(flags, state.previous)
  const plan = restore_plan({
    previous: state.previous, previousPath, previousEnabled: state.previousEnabled, aliasPath: paths.alias,
    defaultTarget: state.defaultTarget, oursEnabled: await enabled(flags, DM_UNIT), now: flags.now === true,
  })
  if (!await execute_plan(flags, plan, true)) return 1
  if (state.previous !== null && previousPath === null) console.warn(`dominux: ${state.previous} has no recorded unit path; check \`systemctl enable ${state.previous}\``)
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
export const status = async (flags = {}) => {
  const paths = dm_paths(flags), current = await detect_current(flags), state = normalize_state(await read_state(flags))
  return { current: current?.unit ?? null, currentPath: current?.path ?? null, ours: await enabled(flags, DM_UNIT),
    unit: paths.unit, alias: paths.alias, aliasTarget: await query(flags, ['readlink', '-f', paths.alias]),
    defaultTarget: await default_target(flags), previous: state.previous, previousPath: state.previousPath,
    previousEnabled: state.previousEnabled, graphical: state.graphical,}
}
export const print_status = async (flags = {}) => {
  const info = await status(flags)
  if (flags.json) { console.log(JSON.stringify(info, null, 2)); return 0 }
  console.log(`current:   ${info.current ?? 'none'}`)
  console.log(`dominux:   ${info.ours ? 'enabled' : 'not enabled'}`)
  console.log(`unit:      ${info.unit}`)
  console.log(`alias:     ${info.alias}${info.aliasTarget ? ` -> ${info.aliasTarget}` : ''}`)
  console.log(`target:    ${info.defaultTarget}`)
  console.log(`previous:  ${info.previous ?? 'none'}${info.previousEnabled ? ' (was enabled)' : ''}`)
  console.log(`greeter:   ${info.graphical === true ? 'graphical' : info.graphical === false ? 'tui' : 'auto'}`)
  return 0
}
