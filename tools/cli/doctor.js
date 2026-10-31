// doctor — inspect the host and the install without changing anything.

import { readFile, env } from 'rt:io'
import { CONFIG_DIR, RUNTIME_DIR, VERSION } from './paths.js'
import { run as spawn, run_text } from './exec.js'
import { MODES, package_manager, packages_for, resolve_all } from '../session/components.js'
import { BUILTIN } from '../session/profile.js'
import { probe_context } from '../session/probe.js'
import {
  SOURCE_SHARE,
  exe_path,
  first_mismatch,
  installed_lib_dir,
  is_compiled,
  list_of,
  read_manifest_at,
  root_of_share,
  stat_of,
} from './layout.js'

const the_error = (error) => error
const the_null = () => null

const INPUT_ACCESS_HINT =
  'run `sudo usermod -aG input $USER` then log out and back in; ' +
  'a logind seat session grants the /dev/input ACL automatically'

const row = (name, ok, detail, hint = null) => ({ name, ok: Boolean(ok), detail, hint })

const command = (argv, options = {}) =>
  spawn(argv, { stdout: { encoding: 'utf8' }, stderr: { encoding: 'utf8' }, ...options })

const can = async (flag, path) => {
  const result = await spawn(['test', flag, path])
  return result !== null && !(result instanceof Error) && result.success === true
}

const linux = async () => {
  const text = await readFile('/proc/sys/kernel/ostype', { encoding: 'utf8' }).catch(the_null)
  const ok = text !== null && text.trim() === 'Linux'
  return row('linux', ok, text === null ? 'no /proc' : text.trim(), 'dominux needs Linux (DRM/KMS, evdev)')
}

const dri_card = async () => {
  const exists = !((await stat_of('/dev/dri/card0')) instanceof Error)
  const ok = exists && await can('-r', '/dev/dri/card0')
  const detail = !exists ? '/dev/dri/card0 missing' : ok ? '/dev/dri/card0 readable' : '/dev/dri/card0 unreadable'
  return row('dri-card', ok, detail, 'load the DRM driver and check the device node')
}

const user_groups = async () => (await run_text(['id', '-nG']))?.trim().split(/\s+/) ?? []

const drm_groups = async () => {
  const named = await user_groups()
  const ok = named.includes('video') || named.includes('render')
  const hint = 'add the user to the video/render group, or grant DRM master'
  return row('drm-groups', ok, named.join(' ') || 'could not read groups', hint)
}

const vulkan_loader = async () => {
  const listing = await run_text(['ldconfig', '-p'])
  const known = ['/usr/lib/x86_64-linux-gnu/libvulkan.so.1', '/usr/lib/libvulkan.so.1', '/usr/lib64/libvulkan.so.1']
  let found = listing !== null && listing.includes('libvulkan.so.1')
  for (const path of known) if (!found && !((await stat_of(path)) instanceof Error)) found = true
  const detail = found ? 'libvulkan.so.1 resolved' : 'libvulkan.so.1 not found'
  return row('vulkan-loader', found, detail, 'install the Vulkan loader (libvulkan1)')
}

const vulkan_icd = async () => {
  const dir = env('VK_ICD_FILENAMES')
  if (dir !== null) return row('vulkan-icd', true, `VK_ICD_FILENAMES=${dir}`)
  const entries = await list_of('/usr/share/vulkan/icd.d')
  if (entries instanceof Error) {
    return row('vulkan-icd', false, '/usr/share/vulkan/icd.d missing', 'install a Vulkan ICD (mesa-vulkan-drivers)')
  }
  const icds = entries.filter((entry) => entry.name.endsWith('.json'))
  const detail = icds.map((entry) => entry.name).join(', ') || 'no ICDs'
  return row('vulkan-icd', icds.length > 0, detail, 'install a Vulkan ICD such as lavapipe')
}

const library_issues = async (path) => {
  const result = await command(['ldd', path])
  if (result === null || result instanceof Error || !result.success) return 'ldd failed'
  const text = String(result.stdout ?? '')
  if (!text.includes('not found')) return null
  return text.split('\n').find((line) => line.includes('not found')) ?? 'unresolved library'
}

const libraries = async () => {
  const exe = await exe_path()
  const dir = await installed_lib_dir()
  const shim = dir === null ? null : `${dir}/libdominux.so.1`
  const problems = []
  const exe_problem = await library_issues(exe)
  if (exe_problem !== null) problems.push(`${exe}: ${exe_problem}`)
  if (shim !== null) {
    const problem = await library_issues(shim)
    if (problem !== null) problems.push(`${shim}: ${problem}`)
  }
  const detail = problems.join('; ') || (shim === null ? `${exe} resolved` : `${exe} and ${shim} resolved`)
  return row('libraries', problems.length === 0, detail, 'install the missing shared libraries or rebuild native/')
}

const socket_dir = async () => {
  const exists = !((await stat_of('/tmp/.X11-unix')) instanceof Error)
  const ok = exists && await can('-w', '/tmp/.X11-unix')
  const detail = exists ? '/tmp/.X11-unix writable' : '/tmp/.X11-unix missing'
  return row('x11-sockets', ok, detail, 'create /tmp/.X11-unix mode 1777')
}

const systemd_user = async () => {
  const result = await command(['systemctl', '--user', 'is-system-running'])
  if (result === null || result instanceof Error) {
    return row('systemd-user', false, 'systemctl unavailable', 'run under a systemd user session')
  }
  const state = String(result.stdout ?? '').trim() || String(result.stderr ?? '').trim()
  const ok = ['running', 'starting', 'degraded', 'initializing'].includes(state)
  return row('systemd-user', ok, state || `exit ${result.code}`, 'log in with systemd (loginctl enable-linger)')
}

const input_devices = async () => {
  const entries = await list_of('/dev/input')
  if (entries instanceof Error) {
    return row('input-devices', false, '/dev/input missing', 'load evdev; dominux needs input devices')
  }
  const named = entries
    .map((entry) => (typeof entry === 'string' ? entry : entry.name))
    .filter((name) => /^event\d+$/.test(name))
  const readable = []
  for (const name of named) if (await can('-r', `/dev/input/${name}`)) readable.push(name)
  if (readable.length > 0) return row('input-devices', true, `${readable.length}/${named.length} readable`)
  const in_group = (await user_groups()).includes('input')
  const detail = named.length === 0
    ? 'no event devices'
    : in_group ? 'none readable' : 'none readable, user not in input group'
  return row('input-devices', false, detail, INPUT_ACCESS_HINT)
}

export const is_dev_checkout = (share) => !/\/share\/dominux\/?$/.test(String(share ?? ''))

export const install_check = async (share = SOURCE_SHARE) => {
  if (is_compiled() && is_dev_checkout(share)) return row('install', true, `self-contained binary ${VERSION}`)
  if (is_dev_checkout(share)) return row('install', true, 'dev checkout (no manifest)')
  const root = root_of_share(share)
  const manifest = await read_manifest_at(root)
  if (manifest === null) return row('install', false, `no manifest under ${root}`, 'run `dominux install`')
  const mismatch = await first_mismatch(root, manifest)
  if (mismatch === null) return row('install', true, `${manifest.files?.length ?? 0} files match`)
  if (mismatch.missing) return row('install', false, `missing ${mismatch.path}`, 'run `dominux install --force`')
  return row('install', false, `${mismatch.path} does not match`, 'run `dominux install --force`')
}

const install = () => install_check(SOURCE_SHARE)

const session_config = async () => {
  const text = await readFile(`${CONFIG_DIR}/session.json`, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return row('session-config', true, 'using defaults', null)
  const parsed = await Promise.resolve().then(() => JSON.parse(text)).catch(the_error)
  return parsed instanceof Error
    ? row('session-config', false, parsed.message, `fix ${CONFIG_DIR}/session.json`)
    : row('session-config', true, `${CONFIG_DIR}/session.json parsed`)
}

const session_components = async () => {
  const nested = env('DOMINUX_NESTED') === '1'
  const context = await probe_context({ share: SOURCE_SHARE, runtime: RUNTIME_DIR, nested })
  const resolved = resolve_all(BUILTIN.dominux.components, context)
  const missing = resolved.filter((entry) => entry.mode === MODES.MISSING)
  const summary = resolved.map((entry) => `${entry.id}:${entry.mode}`).join(' ')
  if (missing.length === 0) return row('components', true, summary)
  const manager = package_manager(context.binaries)
  const packages = missing.flatMap((entry) => packages_for(entry.id, manager))
  return row(
    'components',
    false,
    `missing: ${missing.map((entry) => entry.id).join(', ')}`,
    packages.length === 0 ? 'no package mapping for this distro' : `install: ${packages.join(' ')}`,
  )
}

export const checks = async () => {
  const rows = []
  rows.push(await linux())
  rows.push(await dri_card())
  rows.push(await drm_groups())
  rows.push(await vulkan_loader())
  rows.push(await vulkan_icd())
  rows.push(await libraries())
  rows.push(await socket_dir())
  rows.push(await systemd_user())
  rows.push(await input_devices())
  rows.push(await session_components())
  rows.push(await install())
  rows.push(await session_config())
  return rows
}

const print_table = (rows) => {
  const width = Math.max(...rows.map((item) => item.name.length))
  for (const item of rows) {
    console.log(`  ${item.ok ? 'ok  ' : 'FAIL'}  ${item.name.padEnd(width)}  ${item.detail}`)
    if (!item.ok && item.hint) console.log(`        ${' '.repeat(width)}  hint: ${item.hint}`)
  }
}

export const run = async (argv, flags = {}) => {
  const rows = await checks()
  if (flags.json) {
    console.log(JSON.stringify(rows, null, 2))
  } else {
    print_table(rows)
  }
  return rows.every((item) => item.ok) ? 0 : 1
}
