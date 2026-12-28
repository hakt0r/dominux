import { env } from 'rt:io'
import { CONFIG_DIR, RUNTIME_DIR, VERSION } from '../paths.js'
import { first_mismatch, is_compiled, list_of, read_manifest_at, root_of_share, SOURCE_SHARE } from '../layout.js'
import { run_text } from '../exec.js'
import { MODES, package_manager, packages_for, resolve_all } from '../../session/components.js'
import { BUILTIN } from '../../session/profile.js'
import { probe_context } from '../../session/probe.js'
import { attempt } from '../../../src/async.js'
import {
  can,
  command,
  exists,
  INPUT_ACCESS_HINT,
  is_dev_checkout,
  list_names,
  read_text,
  row,
  user_groups,
} from './common.js'
import {
  libraries,
  modules_check,
  native_libs_check,
  native_sizes_check,
  optional_deps_check,
  third_party_check,
  vendor_rung_check,
} from './native.js'
import {
  audio_a2dp_check,
  audio_backend_check,
  audio_service_check,
  bluetooth_audio_check,
  bluetooth_m6_check,
} from './audio.js'
import { tray_services_check, wayland_host_check, wayland_policy_check } from './desktop.js'
import { mesh_policy_check, x11_bind_check } from './network.js'
import {
  legacy_deps_check,
  seat_auth_check,
  seat_config_check,
  seat_devices_check,
  seat_leases_check,
  seat_logind_check,
} from './seat.js'
import { service_checks } from './service.js'

const linux_bin = async () => {
  const text = await read_text('/proc/sys/kernel/ostype')
  return row(
    'linux',
    text !== null && text.trim() === 'Linux',
    text === null ? 'no /proc' : text.trim(),
    'dominux needs Linux (DRM/KMS, evdev)',
  )
}
const dri_card = async () => {
  const present = await exists('/dev/dri/card0'), ok = present && await can('-r', '/dev/dri/card0')
  const detail = !present ? '/dev/dri/card0 missing' : ok ? '/dev/dri/card0 readable' : '/dev/dri/card0 unreadable'
  return row('dri-card', ok, detail, 'load the DRM driver and check the device node')
}
const drm_groups = async () => {
  const named = await user_groups()
  return row(
    'drm-groups',
    named.includes('video') || named.includes('render'),
    named.join(' ') || 'could not read groups',
    'add the user to the video/render group, or grant DRM master',
  )
}
const vulkan_paths = [
  '/usr/lib/x86_64-linux-gnu/libvulkan.so.1',
  '/usr/lib/libvulkan.so.1',
  '/usr/lib64/libvulkan.so.1',
]
const vulkan_loader = async () => {
  const listing = await run_text(['ldconfig', '-p'])
  let found = listing !== null && listing.includes('libvulkan.so.1')
  if (!found) {
    for (const path of vulkan_paths) {
      if (await exists(path)) {
        found = true
        break
      }
    }
  }
  return row(
    'vulkan-loader',
    found,
    found ? 'libvulkan.so.1 resolved' : 'libvulkan.so.1 not found',
    'install the Vulkan loader (libvulkan1)',
  )
}
const vulkan_icd = async () => {
  const dir = env('VK_ICD_FILENAMES')
  if (dir !== null) return row('vulkan-icd', true, `VK_ICD_FILENAMES=${dir}`)
  const entries = await list_of('/usr/share/vulkan/icd.d')
  if (entries instanceof Error) {
    return row('vulkan-icd', false, '/usr/share/vulkan/icd.d missing', 'install a Vulkan ICD (mesa-vulkan-drivers)')
  }
  const icds = entries.filter((entry) => entry.name.endsWith('.json'))
  return row(
    'vulkan-icd',
    icds.length > 0,
    icds.map((entry) => entry.name).join(', ') || 'no ICDs',
    'install a Vulkan ICD such as lavapipe',
  )
}
const socket_dir = async () => {
  const ok = await exists('/tmp/.X11-unix')
  return row(
    'x11-sockets',
    ok && await can('-w', '/tmp/.X11-unix'),
    ok ? '/tmp/.X11-unix writable' : '/tmp/.X11-unix missing',
    'create /tmp/.X11-unix mode 1777',
  )
}
const systemd_user = async () => {
  const result = await command(['systemctl', '--user', 'is-system-running'])
  if (result === null || result instanceof Error) {
    return row('systemd-user', false, 'systemctl unavailable', 'run under a systemd user session')
  }
  const state = String(result.stdout ?? '').trim() || String(result.stderr ?? '').trim()
  return row(
    'systemd-user',
    ['running', 'starting', 'degraded', 'initializing'].includes(state),
    state || `exit ${result.code}`,
    'log in with systemd (loginctl enable-linger)',
  )
}
const input_detail = async (named, readable) => {
  if (readable.length > 0) return null
  if (named.length === 0) return 'no event devices'
  return (await user_groups()).includes('input') ? 'none readable' : 'none readable, user not in input group'
}
const input_devices = async () => {
  const entries = await list_of('/dev/input')
  if (entries instanceof Error) {
    return row('input-devices', false, '/dev/input missing', 'load evdev; dominux needs input devices')
  }
  const named = list_names(entries, /^event\d+$/), readable = []
  for (const name of named) if (await can('-r', `/dev/input/${name}`)) readable.push(name)
  if (readable.length > 0) return row('input-devices', true, `${readable.length}/${named.length} readable`)
  return row('input-devices', false, await input_detail(named, readable), INPUT_ACCESS_HINT)
}
export { is_dev_checkout }
export const install_check = async (share = SOURCE_SHARE) => {
  if (is_compiled() && is_dev_checkout(share)) return row('install', true, `self-contained binary ${VERSION}`)
  if (is_dev_checkout(share)) return row('install', true, 'dev checkout (no manifest)')
  const root = root_of_share(share), manifest = await read_manifest_at(root)
  if (manifest === null) return row('install', false, `no manifest under ${root}`, 'run `dominux install`')
  const mismatch = await first_mismatch(root, manifest)
  if (mismatch === null) return row('install', true, `${manifest.files?.length ?? 0} files match`)
  return row(
    'install',
    false,
    mismatch.missing ? `missing ${mismatch.path}` : `${mismatch.path} does not match`,
    'run `dominux install --force`',
  )
}
const session_config = async () => {
  const text = await read_text(`${CONFIG_DIR}/session.json`)
  if (text === null) return row('session-config', true, 'using defaults', null)
  const parsed = await attempt(() => JSON.parse(text))
  return parsed instanceof Error
    ? row('session-config', false, parsed.message, `fix ${CONFIG_DIR}/session.json`)
    : row('session-config', true, `${CONFIG_DIR}/session.json parsed`)
}
const session_components = async () => {
  const context = await probe_context({
    share: SOURCE_SHARE,
    runtime: RUNTIME_DIR,
    nested: env('DOMINUX_NESTED') === '1',
  })
  const resolved = resolve_all(BUILTIN.dominux.components, context)
  const missing = resolved.filter((entry) => entry.mode === MODES.MISSING)
  if (missing.length === 0) {
    return row('components', true, resolved.map((entry) => `${entry.id}:${entry.mode}`).join(' '))
  }
  const packages = missing.flatMap((entry) => packages_for(entry.id, package_manager(context.binaries)))
  return row(
    'components',
    false,
    `missing: ${missing.map((entry) => entry.id).join(', ')}`,
    packages.length === 0 ? 'no package mapping for this distro' : `install: ${packages.join(' ')}`,
  )
}
export const checks = async () => {
  const vendor = await vendor_rung_check()
  return [
    await linux_bin(),
    await dri_card(),
    await drm_groups(),
    await vulkan_loader(),
    await vulkan_icd(),
    await libraries(),
    await native_libs_check(),
    await modules_check(),
    await third_party_check(),
    await optional_deps_check(),
    vendor,
    await native_sizes_check(),
    await audio_service_check(),
    await audio_backend_check(),
    await audio_a2dp_check(),
    await bluetooth_m6_check(),
    await bluetooth_audio_check(),
    await tray_services_check(),
    await wayland_policy_check(),
    await wayland_host_check({ vendor }),
    await mesh_policy_check(),
    await x11_bind_check(),
    await seat_config_check(),
    await seat_devices_check(),
    await seat_leases_check(),
    await seat_logind_check(),
    await seat_auth_check(),
    await legacy_deps_check(),
    await socket_dir(),
    await systemd_user(),
    ...(await service_checks()),
    await input_devices(),
    await session_components(),
    await install_check(SOURCE_SHARE),
    await session_config(),
  ]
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
  if (flags.json) console.log(JSON.stringify(rows, null, 2))
  else print_table(rows)
  return rows.every((item) => item.ok) ? 0 : 1
}
