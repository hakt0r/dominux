// bundle — show the host packages behind a profile's components and install
// them with the detected package manager. The session itself never installs.

import { CONFIG_DIR } from './paths.js'
import { run_inherit, run_trimmed } from './exec.js'
import { path_binaries } from '../session/assets.js'
import { COMPONENTS, package_manager, packages_for } from '../session/components.js'
import { DEFAULT_SESSION, read_profile } from '../session/profile.js'
import { env } from 'rt:io'

const INSTALLERS = Object.freeze({
  debian: (names) => ['apt-get', 'install', '-y', ...names],
  fedora: (names) => ['dnf', 'install', '-y', ...names],
  arch: (names) => ['pacman', '-S', '--needed', '--noconfirm', ...names],
  suse: (names) => ['zypper', 'install', '-y', ...names],
  alpine: (names) => ['apk', 'add', ...names],
})

const the_error = (error) => error

const is_root = async () => (await run_trimmed(['id', '-u'])) === '0'
const escalate = async (argv) => (await is_root()) ? argv : ['sudo', ...argv]

const profile_of = async (flags) => {
  const profile = await read_profile(CONFIG_DIR, String(flags.session ?? DEFAULT_SESSION)).catch(the_error)
  if (profile instanceof Error) {
    console.error(`dominux: ${profile.message}`)
    return null
  }
  return profile
}

const packages_of = (profile, manager) => {
  const names = []
  for (const id of profile.components) {
    if (COMPONENTS[id] === undefined) continue
    names.push(...packages_for(id, manager))
  }
  return [...new Set(names)]
}

const list = async (flags) => {
  const profile = await profile_of(flags)
  if (profile === null) return 1
  const manager = package_manager(await path_binaries(env('PATH')))
  console.log(`profile:  ${profile.name}`)
  console.log(`manager:  ${manager}`)
  for (const id of profile.components) {
    const component = COMPONENTS[id]
    if (component === undefined) continue
    const names = packages_for(id, manager)
    console.log(`  ${id.padEnd(10)} ${names.join(' ') || '(no mapping)'}`)
  }
  return 0
}

const install = async (flags) => {
  const profile = await profile_of(flags)
  if (profile === null) return 1
  const manager = package_manager(await path_binaries(env('PATH')))
  const names = packages_of(profile, manager)
  if (names.length === 0) {
    console.log(`dominux: no packages mapped for ${profile.name} on ${manager}`)
    return 0
  }
  const argv = await escalate(INSTALLERS[manager](names))
  console.log(`dominux: ${argv.join(' ')}`)
  if (flags.dryRun) return 0
  const result = await run_inherit(argv).catch(the_error)
  if (result instanceof Error || !result.success) {
    console.error(`dominux: package installation failed${result instanceof Error ? `: ${result.message}` : ''}`)
    return 1
  }
  return 0
}

export const run = async (argv, flags = {}) => {
  const verb = argv[0] ?? 'list'
  if (verb === 'list') return list(flags)
  if (verb === 'install') return install(flags)
  console.error(`dominux: unknown bundle verb ${verb}`)
  console.error('usage: dominux bundle [list|install] [--session NAME] [--dry-run]')
  return 2
}
