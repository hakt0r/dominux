import { readFile } from 'rt:io'
import { data_dir } from './layout.js'
import { dm_paths, enable, read_state, root_of } from '../dm/manager.js'
import { render_dm_unit } from '../dm/units.js'
import { PAM_PATH, read_pam_service } from './pam.js'
import { call, needs_root, query, sys_root, under, warn_root } from './system-root.js'
import { the_null } from '../../src/async.js'

const is_graphical = (target) => target === 'graphical.target'
const ensure_graphical = async (flags) => {
  if (is_graphical(await query(flags, ['systemctl', 'get-default']))) return true
  if (!await call(flags, ['systemctl', 'set-default', 'graphical.target'])) return false
  if (!flags.dryRun) console.log('dominux: display manager: default target set to graphical.target')
  return true
}
const same_text = async (path, text) =>
  (await readFile(path, { encoding: 'utf8' }).catch(the_null)) === text
const unit_text = (flags) =>
  render_dm_unit(root_of({ ...flags, prefix: data_dir(flags) }), { tty: flags.tty ?? 'tty1' })
const manager_current = async (flags) =>
  (await query(flags, ['readlink', '-f', dm_paths(flags).alias])) === dm_paths(flags).unit
const already_installed = async (flags) => {
  if (!await manager_current(flags)) return false
  const state = await read_state(flags)
  if (!Object.prototype.hasOwnProperty.call(state, 'previous')) return false
  if (!await same_text(dm_paths(flags).unit, unit_text(flags))) return false
  const pam = await read_pam_service({ root: sys_root(flags) })
  return !(pam instanceof Error) && await same_text(under(sys_root(flags), PAM_PATH), pam)
}
const start_if_needed = async (flags) => {
  if (flags.now !== true) return true
  if ((await query(flags, ['systemctl', 'is-active', 'dominux-dm.service'])) === 'active') return true
  return await call(flags, ['systemctl', 'start', 'dominux-dm.service'])
}
export const install_manager = async (flags = {}) => {
  if (await needs_root(flags)) {
    warn_root(flags, 'installing the display manager')
    return 0
  }
  if (flags.dryRun !== true && await already_installed(flags)) {
    console.log('dominux: display manager: dominux-dm.service is already installed; no changes')
    const started = await start_if_needed(flags)
    if (!started) return 1
    return await ensure_graphical(flags) ? 0 : 1
  }
  const code = await enable({ ...flags, prefix: data_dir(flags), now: flags.now === true })
  if (code !== 0) return code
  return await ensure_graphical(flags) ? 0 : 1
}
