import { readFile } from 'rt:io'
import { dm_paths, state_path } from '../dm/manager.js'
import { flag_set, stat_of } from './layout.js'
import {
  call,
  needs_root,
  query,
  sys_root,
  under,
  warn_root,
  write_system_file,
} from './system-root.js'
import { attempt, the_null } from '../../src/async.js'

const BOOTSPLASH_CONFIG = '/etc/dominux.json'
const BOOTSPLASH_GRUB = '/etc/default/grub.d/90-dominux-bootsplash.cfg'
const BOOTSPLASH_CMDLINE = 'quiet vt.global_cursor_default=0'
const PLYMOUTH_PATHS = Object.freeze([
  '/usr/bin/plymouth',
  '/usr/sbin/plymouth',
  '/etc/systemd/system/plymouth-start.service',
  '/usr/lib/systemd/system/plymouth-start.service',
  '/lib/systemd/system/plymouth-start.service',
])
const OTHER_PATHS = Object.freeze([
  '/etc/dominux/bootsplash.conf',
  '/etc/systemd/system/dominux-splash.service',
  '/etc/systemd/system/dominux-bootsplash.service',
])
const PLYMOUTH_STATES = new Set(['active', 'activating', 'enabled', 'enabled-runtime', 'static'])
const exists = async (path) => !((await stat_of(path)) instanceof Error)
const any_exists = async (paths) => {
  for (const path of paths) if (await exists(path)) return path
  return null
}
const json_of = async (path) => {
  const text = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return { missing: true }
  const value = await attempt(() => JSON.parse(text))
  if (value instanceof Error || value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { invalid: true }
  }
  return { value }
}
const render_json = (value) => `${JSON.stringify(value, null, 2)}\n`
const plymouth_running = async (flags) => {
  for (const verb of ['is-active', 'is-enabled']) {
    const state = await query(flags, ['systemctl', verb, 'plymouth-start.service'])
    if (state !== null && PLYMOUTH_STATES.has(state)) return true
  }
  return false
}
const detect_equivalent = async (flags = {}) => {
  const root = sys_root(flags)
  const plymouth = await any_exists(PLYMOUTH_PATHS.map((path) => under(root, path)))
  if (plymouth !== null) return { kind: 'plymouth', path: plymouth }
  if (await plymouth_running(flags)) return { kind: 'plymouth', path: 'plymouth-start.service' }
  const other = await any_exists(OTHER_PATHS.map((path) => under(root, path)))
  return other === null ? null : { kind: 'dominux', path: other }
}
export const render_grub_dropin = () =>
  '# dominux bootsplash: quiet the console until dominux-dm paints the splash\n' +
  `GRUB_CMDLINE_LINUX_DEFAULT="\${GRUB_CMDLINE_LINUX_DEFAULT:-} ${BOOTSPLASH_CMDLINE}"\n`
const ensure_config = async (flags) => {
  const path = under(sys_root(flags), BOOTSPLASH_CONFIG)
  const loaded = await json_of(path)
  if (loaded.missing) {
    return await write_system_file(
      flags,
      path,
      render_json({ splash: true }),
      `write ${path} (splash: true)`,
      `bootsplash: wrote ${path} (splash: true)`,
    )
  }
  if (loaded.invalid) {
    console.warn(`dominux: bootsplash: ${path} is not a JSON object; left unchanged`)
    return false
  }
  if (loaded.value.splash === true) return true
  const next = { ...loaded.value, splash: true }
  return await write_system_file(
    flags,
    path,
    render_json(next),
    `set splash: true in ${path}`,
    `bootsplash: enabled splash in ${path}`,
  )
}
const ensure_dm_state = async (flags) => {
  const path = state_path(flags)
  const loaded = await json_of(path)
  if (loaded.missing) return true
  if (loaded.invalid) {
    console.warn(`dominux: bootsplash: ${path} is not a JSON object; left unchanged`)
    return false
  }
  if (loaded.value.graphical === false) {
    console.warn('dominux: bootsplash: the display manager uses the text greeter; the splash needs graphical mode')
  }
  const args = Array.isArray(loaded.value.serverArgs) ? loaded.value.serverArgs.map(String) : []
  if (!args.includes('-nosplash')) return true
  const next = { ...loaded.value, serverArgs: args.filter((arg) => arg !== '-nosplash') }
  return await write_system_file(
    flags,
    path,
    render_json(next),
    `remove -nosplash from ${path}`,
    `bootsplash: removed -nosplash from ${path}`,
  )
}
const update_grub_available = async (flags) => (await query(flags, ['sh', '-c', 'command -v update-grub'])) !== null
const ensure_grub = async (flags) => {
  const root = sys_root(flags)
  if (!await exists(under(root, '/etc/default/grub'))) {
    console.log('dominux: bootsplash: GRUB not detected; skipped the kernel quiet drop-in')
    return true
  }
  const path = under(root, BOOTSPLASH_GRUB)
  const text = render_grub_dropin()
  const current = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  if (current === text) {
    console.log(`dominux: bootsplash: ${path} already present`)
    return true
  }
  const wrote = await write_system_file(flags, path, text, `write ${path}`, `bootsplash: wrote ${path}`)
  if (!wrote) return false
  if (!await update_grub_available(flags)) {
    console.warn('dominux: bootsplash: update-grub is not available; run update-grub before rebooting')
    return true
  }
  return await call(flags, ['update-grub'])
}
export const install_bootsplash = async (flags = {}) => {
  if (await needs_root(flags)) {
    warn_root(flags, 'installing the boot splash')
    return 0
  }
  const equivalent = await detect_equivalent(flags)
  if (equivalent !== null && flags.force !== true) {
    const found = `${equivalent.kind} (${equivalent.path})`
    console.log(`dominux: bootsplash: ${found} is already configured; leaving it alone`)
    console.log('dominux: bootsplash: use --force to install dominux\'s splash anyway')
    return 0
  }
  if (equivalent !== null) {
    console.log(
      `dominux: bootsplash: installing anyway (--force; found ${equivalent.kind} at ${equivalent.path})`,
    )
  }
  const config = await ensure_config(flags)
  const state = await ensure_dm_state(flags)
  const grub = await ensure_grub(flags)
  const unit = dm_paths(flags).unit
  if (!flag_set(flags, 'manager') && !await exists(unit)) {
    console.log('dominux: bootsplash: the splash is painted by dominux-dm; enable it with `dominux dm enable`')
  }
  const dropin = under(sys_root(flags), BOOTSPLASH_GRUB)
  const config_path = under(sys_root(flags), BOOTSPLASH_CONFIG)
  console.log(
    `dominux: bootsplash: remove with: rm -f ${dropin}; update-grub; and set "splash": false in ${config_path}`,
  )
  return config && state && grub ? 0 : 1
}
