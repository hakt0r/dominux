// doctor — inspect the host and the install without changing anything.

import { readFile, env } from 'rt:io'
import { CONFIG_DIR, RUNTIME_DIR, VERSION } from './paths.js'
import { run as spawn, run_text } from './exec.js'
import { MODES, package_manager, packages_for, resolve_all } from '../session/components.js'
import { BUILTIN } from '../session/profile.js'
import { probe_context } from '../session/probe.js'
import { sha256_file } from './manifest.js'
import { CATALOG } from '../service/catalog/index.js'
import { reachable_state, unit_dir as systemd_unit_dir } from '../service/systemd.js'
import { subsystem_unit_files } from '../service/install.js'
import { detect_cgroup } from '../../src/service/cgroup.js'
import { current_identity, effective_capabilities } from '../../src/service/privileges.js'
import { read_services } from '../../src/service/state.js'
import { merge_config } from '../../src/config.js'
import { config_path as audio_config_path, default_config as default_audio_config, parse_config as parse_audio_config } from '../../src/audio/config.js'
import { endpoint_path } from '../../src/audio/bt_policy.js'
import { load_config as load_bt_config } from '../../src/bt/config.js'
import { capture_enabled, screencopy_enabled } from '../../src/wayland/capture.js'
import { layer_shell_enabled } from '../../src/wayland/layer.js'
import { decode_token, mesh_config_path, validate_config as validate_mesh_config } from '../../src/mesh/config.js'
import { X11_DEFAULT_BIND_HOST, format_host_port, mesh_bind_policy, parse_host_port, x11_auth_policy } from '../../src/mesh/bind.js'
import { DEFAULT_CONFIG_PATH as DEFAULT_SEAT_CONFIG, load_config as load_seat_config } from '../../src/seat/config.js'
import { SEATD_SOCKET } from '../../src/seat/leases.js'
import { read_udev_data } from '../../src/seat/udev.js'
import { create_libc_transport } from '../../src/seat/netlink-libc.js'
import { service_control_path } from '../../src/tray/ipc/paths.js'
import {
  BUNDLE_ROOT,
  NATIVE_LIBS,
  POPUP_LIB,
  SOURCE_SHARE,
  WAYLAND_LIB,
  exe_path,
  find_native,
  find_native_in,
  first_mismatch,
  installed_lib_dir,
  is_compiled,
  lib_dir,
  list_of,
  read_manifest_at,
  root_of_share,
  stat_of,
} from './layout.js'

const the_error = (error) => error
const the_null = () => null
const the_noop = () => {}

const AUDIO_LIB = 'libdominux-audio.so.1'
const BT_LIB = 'libdominux-bt.so.1'
const ICON_LIB = 'libdominux-icon.so.1'
const AUDIO_DEVICE = '/dev/snd'
const MESH_WEAK_TOKEN_BYTES = 8

const INPUT_ACCESS_HINT =
  'run `sudo usermod -aG input $USER` then log out and back in; ' +
  'a logind seat session grants the /dev/input ACL automatically'

const row = (name, ok, detail, hint = null) => ({ name, ok: Boolean(ok), detail, hint })

const text_of = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

const native_present = async (dir, name, fallback = null) => {
  if (typeof fallback === 'boolean') return fallback
  if (dir !== null && dir !== undefined) return (await find_native_in(dir, name)) !== null
  return (await find_native(name)) !== null
}

const path_socket_state = async (path) => {
  if (typeof path !== 'string' || path === '') return 'unset'
  const info = await stat_of(path)
  if (info instanceof Error) return 'absent'
  return (Number(info.mode) & 0o170000) === 0o140000 ? 'live' : 'conflict'
}

const weak_token = (bytes) => new Set(bytes).size < MESH_WEAK_TOKEN_BYTES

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
  const problems = []
  const checked = []
  const exe_problem = await library_issues(exe)
  if (exe_problem !== null) problems.push(`${exe}: ${exe_problem}`)
  if (dir !== null) {
    for (const library of NATIVE_LIBS) {
      const path = await find_native_in(dir, library.name)
      if (path === null) continue
      checked.push(path)
      const problem = await library_issues(path)
      if (problem !== null) problems.push(`${path}: ${problem}`)
    }
  }
  const detail = problems.join('; ') ||
    (checked.length === 0 ? `${exe} resolved` : `${exe} and ${checked.length} native libraries resolved`)
  return row('libraries', problems.length === 0, detail, 'install the missing shared libraries or rebuild native/')
}

export const native_libs_check = async ({ dir = null, share = SOURCE_SHARE, libraries = NATIVE_LIBS } = {}) => {
  const target = dir ?? await installed_lib_dir() ?? (is_compiled() ? await lib_dir() : null) ?? `${share}/native`
  const issues = []
  const degraded = []
  let present = 0
  for (const library of libraries) {
    const required = library.required !== false
    const path = await find_native_in(target, library.name)
    if (path === null) {
      if (required) issues.push(`missing ${library.name}`)
      else degraded.push(`${library.name} missing`)
      continue
    }
    present += 1
    if (library.sha256 === null || library.sha256 === undefined) continue
    const actual = await sha256_file(path).catch(the_error)
    if (actual instanceof Error) {
      if (required) issues.push(`unreadable ${library.name}`)
      else degraded.push(`${library.name} unreadable`)
      continue
    }
    if (actual !== String(library.sha256).toLowerCase()) {
      if (required) issues.push(`hash mismatch ${library.name}`)
      else degraded.push(`${library.name} hash mismatch`)
    }
  }
  const ok = issues.length === 0
  const parts = []
  if (issues.length > 0) parts.push(issues.join('; '))
  if (degraded.length > 0) parts.push(`degraded: ${degraded.join(', ')}`)
  const detail = parts.length > 0 ? parts.join('; ') : `${present}/${libraries.length} native libraries present`
  return row('native-libs', ok, detail, ok ? null : 'run `make -C native` or reinstall dominux')
}

const module_entries = (text) => {
  const entries = []
  let build = null
  for (const line of String(text).split('\n')) {
    const fields = line.trim().split(/\s+/)
    if (fields.length === 0) continue
    if (fields[0] === 'build' && fields.length >= 2) {
      build = fields[1]
      continue
    }
    if (fields[0].startsWith('rt:') && fields.length >= 2) entries.push({ name: fields[1], sha256: fields[2] ?? null })
  }
  return { build, entries }
}

const folder_of = (path) => String(path).replace(/\/[^/]*$/, '')

const modules_manifest_candidates = (root, share) => {
  const list = []
  if (root !== null && root !== undefined && root !== '') list.push(`${root}/bin/modules/modules.manifest`)
  const base = share === null || share === undefined || share === '' ? '' : root_of_share(share)
  if (base !== '') list.push(`${base}/bin/modules/modules.manifest`)
  if (share !== null && share !== undefined && share !== '') list.push(`${share}/modules/modules.manifest`)
  return [...new Set(list)]
}

export const modules_check = async ({ root = null, share = SOURCE_SHARE, dir = null } = {}) => {
  const candidates = dir === null || dir === undefined
    ? modules_manifest_candidates(root, share)
    : [`${dir}/modules.manifest`]
  let found = null
  for (const candidate of candidates) {
    const text = await readFile(candidate, { encoding: 'utf8' }).catch(the_null)
    if (text !== null) {
      found = { path: candidate, text }
      break
    }
  }
  if (found === null) {
    if ((dir === null || dir === undefined) && (is_dev_checkout(share) || is_compiled())) {
      return row('modules', true, 'no modules staged')
    }
    return row('modules', false, 'modules.manifest missing', 'stage modules with scripts/modules.sh')
  }
  const { build, entries } = module_entries(found.text)
  const base = folder_of(found.path)
  const issues = []
  for (const entry of entries) {
    const path = `${base}/${entry.name}`
    if (await stat_of(path) instanceof Error) {
      issues.push(`missing ${entry.name}`)
      continue
    }
    if (entry.sha256 === null || entry.sha256 === '') continue
    const actual = await sha256_file(path).catch(the_error)
    if (actual instanceof Error) {
      issues.push(`unreadable ${entry.name}`)
      continue
    }
    if (actual !== String(entry.sha256).toLowerCase()) issues.push(`hash mismatch ${entry.name}`)
  }
  if (issues.length > 0) return row('modules', false, issues.join('; '), 'restage modules with scripts/modules.sh')
  const suffix = build === null ? '' : ` (build ${build})`
  return row('modules', true, `${entries.length} modules${suffix}`)
}

export const third_party_check = async ({ root = null, share = SOURCE_SHARE, path = null, libraries = NATIVE_LIBS } = {}) => {
  const candidates = path !== null && path !== undefined
    ? [path]
    : [...new Set([
      ...(root === null || root === undefined || root === '' ? [] : [`${root}/THIRD_PARTY_NOTICES.md`]),
      `${root_of_share(share)}/THIRD_PARTY_NOTICES.md`,
      `${share}/THIRD_PARTY_NOTICES.md`,
      ...(is_compiled() ? [`${BUNDLE_ROOT}/THIRD_PARTY_NOTICES.md`] : []),
    ])]
  let found = null
  for (const candidate of candidates) {
    const text = await readFile(candidate, { encoding: 'utf8' }).catch(the_null)
    if (text !== null) {
      found = { path: candidate, text }
      break
    }
  }
  if (found === null) {
    return row('third-party', false, 'THIRD_PARTY_NOTICES.md missing', 'add THIRD_PARTY_NOTICES.md covering native libraries')
  }
  const missing = libraries.filter((library) => !found.text.includes(library.name)).map((library) => library.name)
  if (missing.length > 0) {
    return row('third-party', false, `notices missing: ${missing.join(', ')}`, 'add the missing libraries to THIRD_PARTY_NOTICES.md')
  }
  const licensed = libraries.filter((library) => typeof library.license === 'string' && library.license !== '')
  const missing_license = licensed.filter((library) => !found.text.includes(library.license)).map((library) => library.name)
  if (missing_license.length > 0) {
    return row('third-party', false, `licenses missing: ${missing_license.join(', ')}`, 'add the licenses to THIRD_PARTY_NOTICES.md')
  }
  return row('third-party', true, `${libraries.length}/${libraries.length} libraries covered`)
}

export const optional_deps_check = async ({ dir = null, sys_libs = null, share = SOURCE_SHARE } = {}) => {
  const listing = sys_libs === null || sys_libs === undefined ? (await run_text(['ldconfig', '-p'])) ?? '' : null
  const has_system = (name) => {
    if (Array.isArray(sys_libs)) return sys_libs.some((entry) => String(entry).includes(name))
    return listing === null ? false : listing.includes(name)
  }
  const native_present = async (name) => {
    if (dir !== null && dir !== undefined) return await find_native_in(dir, name) !== null
    if (share === SOURCE_SHARE) return await find_native(name) !== null
    return await find_native_in(`${share}/native`, name) !== null
  }
  const wayland = await native_present(WAYLAND_LIB) || has_system('libwayland-server.so.0')
  const popup = await native_present(POPUP_LIB)
  const pipewire = has_system('libpipewire-0.3.so.0') || has_system('libpipewire-0.3.so')
  const xkbcommon = has_system('libxkbcommon.so.0') || has_system('libxkbcommon.so')
  const label = (name, present) => `${name}:${present ? 'present' : 'degraded'}`
  const detail = [
    label('wayland', wayland),
    label('popup', popup),
    label('pipewire', pipewire),
    label('xkbcommon', xkbcommon),
  ].join(' ')
  return row('optional-deps', true, detail)
}

const read_json_file = async (path) => {
  const text = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return { ok: true, missing: true, value: null }
  const value = await Promise.resolve().then(() => JSON.parse(text)).catch(the_error)
  return value instanceof Error
    ? { ok: false, error: value.message, missing: false, value: null }
    : { ok: true, missing: false, value }
}

const native_root_of = async ({ dir = null, share = SOURCE_SHARE } = {}) => {
  if (dir !== null && dir !== undefined) return dir
  for (const candidate of [`${root_of_share(share)}/native`, `${share}/native`]) {
    if (!((await stat_of(candidate)) instanceof Error)) return candidate
  }
  return `${share}/native`
}

const env_reader = (source) => (key) =>
  source === null || source === undefined ? env(key) : typeof source === 'function' ? source(key) : source[key]

const system_bus_present = async (given = null) => {
  if (typeof given === 'boolean') return given
  const address = typeof given === 'string' ? given : (env('DBUS_SYSTEM_BUS_ADDRESS') ?? 'unix:path=/run/dbus/system_bus_socket')
  const match = /(?:^|;)unix:path=([^;,]+)/.exec(address)
  return !((await stat_of(match?.[1] ?? '/run/dbus/system_bus_socket')) instanceof Error)
}

const audio_config_of = async (options = {}) => {
  if (options.config !== undefined && options.config !== null) {
    const value = typeof options.config === 'object' && 'ok' in options.config
      ? options.config
      : parse_audio_config(JSON.stringify(options.config))
    return { ...value, missing: false }
  }
  const path = options.config_path ?? audio_config_path({ XDG_CONFIG_HOME: env('XDG_CONFIG_HOME'), HOME: env('HOME') })
  if (path instanceof Error) return { ok: false, errors: [path.message], missing: false }
  const loaded = await read_json_file(path)
  if (!loaded.ok) return { ok: false, errors: [`invalid ${path}: ${loaded.error}`], missing: false }
  if (loaded.missing) return { ok: true, config: default_audio_config(), missing: true }
  return { ...parse_audio_config(JSON.stringify(loaded.value)), missing: false }
}

export const vendor_rung_check = async ({ dir = null, vendor_dir = null, manifest = null, run = command } = {}) => {
  const root = await native_root_of({ dir })
  const base = vendor_dir ?? `${root}/vendor`
  const path = manifest ?? `${base}/manifest.json`
  const loaded = await read_json_file(path)
  if (loaded.ok && loaded.missing) return row('vendor-rung', true, 'no vendor manifest (source tree only)')
  if (!loaded.ok) return row('vendor-rung', false, `invalid ${path}: ${loaded.error}`, 'fix native/vendor/manifest.json')
  const vendors = Array.isArray(loaded.value?.vendors) ? loaded.value.vendors : []
  const issues = []
  for (const name of ['wayland', 'libffi']) {
    const entry = vendors.find((item) => item?.name === name)
    if (entry === undefined) { issues.push(`missing ${name}`); continue }
    if (entry.linkage !== 'static') issues.push(`${name} linkage ${entry.linkage ?? '?'}`)
    for (const file of ['LICENSE', 'SOURCE']) {
      if ((await stat_of(`${base}/${name}/${file}`)) instanceof Error) issues.push(`${name} ${file} missing`)
    }
  }
  const wl = await find_native_in(root, WAYLAND_LIB) ?? (dir === null ? await find_native(WAYLAND_LIB) : null)
  let needed = null
  if (wl !== null) {
    const result = await Promise.resolve().then(() => run(['readelf', '-d', wl])).catch(the_error)
    if (!(result instanceof Error) && result !== null && result.success === true) {
      needed = String(result.stdout ?? '').split('\n')
        .filter((line) => line.includes('(NEEDED)'))
        .map((line) => /\[([^\]]+)\]/.exec(line)?.[1])
        .filter(Boolean)
      for (const library of needed) {
        if (/libwayland-server|libffi/.test(library)) issues.push(`${WAYLAND_LIB} still needs ${library}`)
      }
    }
  }
  const ok = issues.length === 0
  const detail = ok
    ? `wayland+libffi static (MIT)${needed === null ? '' : `; ${WAYLAND_LIB} NEEDED ${needed.join(',')}`}`
    : issues.join('; ')
  return row('vendor-rung', ok, detail, ok ? null : 'vendor libwayland-server/libffi statically in libdominux-wl.so.1')
}

export const native_sizes_check = async ({ dir = null, budget = null, libraries = NATIVE_LIBS } = {}) => {
  const root = await native_root_of({ dir })
  const path = budget ?? `${root}/budget.json`
  const loaded = await read_json_file(path)
  if (loaded.ok && loaded.missing) return row('native-sizes', true, 'no size budget staged')
  if (!loaded.ok) return row('native-sizes', false, `invalid ${path}: ${loaded.error}`, 'fix native/budget.json')
  const caps = loaded.value?.libraries ?? {}
  const default_cap = Number(loaded.value?.default_feature_bytes) || 0
  const total_cap = Number(loaded.value?.total_native_bytes) || 0
  const vendor_cap = Number(loaded.value?.vendor_static_bytes) || 0
  const found = []
  for (const library of libraries) {
    const file = await find_native_in(root, library.name) ?? (dir === null ? await find_native(library.name) : null)
    if (file === null) continue
    const info = await stat_of(file)
    if (info instanceof Error) continue
    found.push({ name: library.name, size: Number(info.size) || 0, cap: Number(caps[library.name] ?? default_cap) || 0 })
  }
  const issues = found
    .filter((entry) => entry.cap <= 0 || entry.size > entry.cap)
    .map((entry) => `${entry.name} ${entry.size} > ${entry.cap > 0 ? entry.cap : 'no'} cap`)
  const total = found.reduce((sum, entry) => sum + entry.size, 0)
  if (total_cap > 0 && total > total_cap) issues.push(`total ${total} > ${total_cap}`)
  if (vendor_cap > 0 && dir === null) {
    const entries = await list_of(`${root}/build`)
    if (!(entries instanceof Error)) {
      for (const entry of entries) {
        const name = typeof entry === 'string' ? entry : entry.name
        if (!String(name).endsWith('.a')) continue
        const info = await stat_of(`${root}/build/${name}`)
        if (info instanceof Error) continue
        const size = Number(info.size) || 0
        if (size > vendor_cap) issues.push(`${name} ${size} > vendor ${vendor_cap}`)
      }
    }
  }
  const ok = issues.length === 0
  const detail = found.length === 0
    ? 'no native libraries built'
    : ok ? `${found.length} libraries within budget (${total} bytes)` : issues.join('; ')
  return row('native-sizes', ok, detail, ok ? null : 'reduce native size or update native/budget.json')
}

const audio_engine = (read) => {
  const value = String(read('DOMINUX_AUDIO_ENGINE') ?? '').trim().toLowerCase()
  return ['fake', 'none', 'off', '0', 'false'].includes(value) ? 'fake' : 'native'
}

const alsa_available = async (sys_libs) => {
  if (typeof sys_libs === 'boolean') return sys_libs
  const listing = Array.isArray(sys_libs)
    ? sys_libs.map((entry) => String(entry)).join('\n')
    : (await run_text(['ldconfig', '-p'])) ?? ''
  return listing.includes('libasound.so.2')
}

const kernel_sound_present = async (given) => {
  if (typeof given === 'boolean') return given
  const roots = ['/sys/class/sound', '/proc/asound']
  for (const root of roots) if (!((await stat_of(root)) instanceof Error)) return true
  return false
}

const audio_device_state = async (options) => {
  if (typeof options.device_state === 'string') return options.device_state
  const path = options.device ?? AUDIO_DEVICE
  const info = await stat_of(path)
  if (info instanceof Error) return 'missing'
  return await can('-r', path) ? 'ok' : 'denied'
}

export const audio_backend_check = async (options = {}) => {
  const read = env_reader(options.environment)
  const engine = text_of(options.engine) ?? audio_engine(read)
  const lib = await native_present(options.dir ?? null, AUDIO_LIB, options.lib_present)
  const alsa = await alsa_available(options.sys_libs ?? null)
  const kernel = await kernel_sound_present(options.kernel_sound)
  const device = await audio_device_state(options)
  const issues = []
  if (device === 'denied') issues.push(`${options.device ?? AUDIO_DEVICE} unreadable`)
  const ok = issues.length === 0
  const detail = ok
    ? `engine=${engine}; lib=${lib ? 'present' : 'missing'}; alsa=${alsa ? 'present' : 'missing (null backend)'}; kernel-sound=${kernel ? 'present' : 'missing'}; devices=${device}`
    : issues.join('; ')
  const hint = device === 'denied' ? 'add the user to the audio group or log in at the seat' : null
  return row('audio-backend', ok, detail, hint)
}

export const audio_service_check = async (options = {}) => {
  const entry = (options.catalog ?? CATALOG).find((item) => item?.name === 'audio') ?? null
  const issues = []
  if (entry === null || entry.exec?.builtin !== 'audio') issues.push('audio catalog builtin worker missing')
  const sockets = (entry?.sockets ?? []).map((socket) => socket.name)
  if (!sockets.includes('pulse') || !sockets.includes('pipewire')) issues.push('pulse/pipewire sockets not declared')
  const loaded = await audio_config_of(options)
  if (!loaded.ok) issues.push(...(loaded.errors ?? ['invalid audio config']))
  const config = loaded.ok ? loaded.config : default_audio_config()
  const protocols = config.protocols ?? {}
  const names = ['pulse', 'pipewire'].filter((name) => protocols[name] !== false)
  const bus = await system_bus_present(options.system_bus)
  const ok = issues.length === 0
  const detail = ok
    ? `builtin worker; config=${loaded.missing ? 'defaults' : 'audio.json'}; protocols=${names.join('+') || 'none'}; ${config.sample_rate}Hz/${config.latency_preset}; bluez-bus=${bus ? 'present' : 'absent (degrades)'}`
    : issues.join('; ')
  return row('audio-service', ok, detail, ok ? null : 'fix audio.json or the audio catalog entry')
}

export const audio_a2dp_check = async (options = {}) => {
  const loaded = await audio_config_of(options)
  if (!loaded.ok) return row('audio-a2dp', false, (loaded.errors ?? ['invalid audio config']).join('; '), 'fix audio.json')
  const config = loaded.config
  const enabled = config.bt_a2dp !== false
  const bus = await system_bus_present(options.system_bus)
  const endpoints = enabled ? `${endpoint_path('source')},${endpoint_path('sink')}` : 'none'
  const detail = `bt_a2dp=${enabled ? 'on' : 'off'}; endpoints=${endpoints}; default-routing=${config.bt_prefer_default ? 'prefer' : 'off'}; bluez-bus=${bus ? 'present' : 'absent (degrades)'}`
  return row('audio-a2dp', true, detail)
}

export const bluetooth_m6_check = async (options = {}) => {
  const read = env_reader(options.environment)
  const catalog = options.catalog ?? CATALOG
  const device_dir = options.device_dir ?? '/sys/class/bluetooth'
  const config = load_bt_config({
    env: {
      DOMINUX_BT_HFP: read('DOMINUX_BT_HFP') ?? '',
      DOMINUX_BT_OBEX: read('DOMINUX_BT_OBEX') ?? '',
      DOMINUX_BT_PAN: read('DOMINUX_BT_PAN') ?? '',
    },
  })
  const entry = catalog.find((item) => item?.name === 'bluetooth') ?? null
  const issues = []
  if (entry === null || entry.exec?.builtin !== 'bluetooth') issues.push('bluetooth catalog builtin worker missing')
  if (entry !== null && entry.scope !== 'system') issues.push('bluetooth must resolve in system scope')
  const adapters = await list_of(device_dir)
  const count = adapters instanceof Error
    ? 0
    : adapters.map((item) => (typeof item === 'string' ? item : item.name)).filter((name) => /^hci\d+$/.test(name)).length
  const bus = await system_bus_present(options.system_bus)
  const native = await native_present(options.dir ?? null, BT_LIB, options.lib_present)
  const vhci = !((await stat_of(options.vhci ?? '/dev/vhci')) instanceof Error)
  const opt = (name, on) => `${name}=${on ? 'on' : 'off'}`
  const ok = issues.length === 0
  const detail = ok
    ? `GATT+ProfileManager+LEAdvertising on; ${opt('HFP', config.enable_hfp)} ${opt('OBEX', config.enable_obex)} ${opt('PAN', config.enable_pan)}; bluez-bus=${bus ? 'present' : 'absent'}; adapters=${count}; mgmt=${native ? 'native' : 'missing (degraded)'}; vhci=${vhci ? 'present' : 'absent'}`
    : issues.join('; ')
  return row('bluetooth-m6', ok, detail, ok ? null : 'check tools/service/catalog/bluetooth.js')
}

export const bluetooth_audio_check = async (options = {}) => {
  const loaded = await audio_config_of(options)
  if (!loaded.ok) return row('bluetooth-audio', false, (loaded.errors ?? ['invalid audio config']).join('; '), 'fix audio.json')
  const config = loaded.config
  const enabled = config.bt_a2dp !== false
  const bus = await system_bus_present(options.system_bus)
  const endpoints = enabled ? `${endpoint_path('source')},${endpoint_path('sink')}` : 'none'
  const detail = `bluez-bus=${bus ? 'present' : 'absent (degrades)'}; a2dp=${enabled ? 'on' : 'off'}; endpoints=${endpoints}; routing=${config.bt_prefer_default ? 'prefer' : 'off'}`
  return row('bluetooth-audio', true, detail)
}

export const tray_services_check = async (options = {}) => {
  const catalog = options.catalog ?? CATALOG
  const issues = []
  const entry_of = (name) => catalog.find((item) => item?.name === name) ?? null
  for (const name of ['notify', 'sni']) {
    const entry = entry_of(name)
    if (entry === null || entry.exec?.builtin !== name) issues.push(`${name} catalog builtin worker missing`)
    else {
      if (entry.scope !== 'session') issues.push(`${name} must resolve in session scope`)
      const control = (entry.sockets ?? []).find((socket) => socket?.name === 'control')
      if (control === undefined || Number(control.mode) !== 0o600) issues.push(`${name} control socket must be declared mode 0600`)
    }
  }
  const bar = entry_of('bar')
  if (bar === null || bar.exec?.binary !== 'dominux') issues.push('bar catalog entry missing (XEmbed dock)')
  const environment = options.environment
  const runtime = text_of(options.runtime ?? env_reader(environment)('DOMINUX_RUNTIME_DIR'))
  const path_of = (service) => {
    const explicit = options.control_paths?.[service]
    if (typeof explicit === 'string' && explicit !== '') return explicit
    if (runtime !== null && environment === undefined) return `${runtime}/${service}/control`
    return service_control_path(service, environment)
  }
  const probe = async (service) => {
    const path = path_of(service)
    if (path === '') return runtime === null ? 'unset' : 'absent'
    return socket_state(path, options)
  }
  const sni = await probe('sni')
  const notify = await probe('notify')
  for (const [name, state] of [['sni', sni], ['notify', notify]]) {
    if (state === 'conflict') issues.push(`${name} control socket conflicts with a non-socket path`)
  }
  const popup = await native_present(options.dir ?? null, POPUP_LIB, options.popup_present)
  const icon = await native_present(options.dir ?? null, ICON_LIB, options.icon_present)
  const mode = text_of(options.mode) ?? (runtime === null && sni === 'unset' && notify === 'unset' ? 'embedded' : 'service')
  const ok = issues.length === 0
  const detail = ok
    ? `mode=${mode}; sni:${sni} notify:${notify}; xembed=bar; popup=${popup ? 'present' : 'missing'}; icon=${icon ? 'present' : 'missing'}`
    : issues.join('; ')
  return row('tray-services', ok, detail, ok ? null : 'check the notify/sni/bar catalog records and runtime control paths')
}

const wayland_socket_path = (options = {}) => {
  if (typeof options.socket_path === 'string' && options.socket_path !== '') return options.socket_path
  const runtime = text_of(options.runtime ?? env_reader(options.environment)('XDG_RUNTIME_DIR'))
  if (runtime === null) return null
  const display = Number.isInteger(options.display) ? options.display : Number(options.config?.display ?? 1) || 1
  return `${runtime}/dominux-${display}-wayland`
}

export const wayland_host_check = async (options = {}) => {
  const loaded = options.config !== undefined
    ? { ok: true, missing: false, value: options.config }
    : await read_json_file(options.path ?? '/etc/dominux.json')
  const config = loaded.ok && !loaded.missing && loaded.value !== null ? loaded.value : {}
  const read = env_reader(options.environment)
  const enabled = options.enabled === true || config.wayland === true || read('DOMINUX_WAYLAND') === '1'
  const lib = await native_present(options.dir ?? null, WAYLAND_LIB, options.lib_present)
  const path = wayland_socket_path({ ...options, config })
  const socket = options.socket_state ?? (path === null ? 'unset' : await socket_state(path, options))
  const vendor = options.vendor ?? await vendor_rung_check({
    dir: options.dir ?? null,
    vendor_dir: options.vendor_dir ?? null,
    manifest: options.manifest ?? null,
    ...(typeof options.run === 'function' ? { run: options.run } : {}),
  })
  const issues = []
  if (socket === 'conflict') issues.push(`${path} is not a unix socket`)
  if (!vendor.ok) issues.push(`vendor rung: ${vendor.detail}`)
  if (enabled && !lib) issues.push(`${WAYLAND_LIB} missing while wayland is enabled`)
  const ok = issues.length === 0
  const detail = ok
    ? `lib=${lib ? 'present' : 'missing (X11 only)'}; host=${enabled ? 'enabled' : 'opt-in'}; socket=${socket}${path === null ? '' : ` (${path})`}; vendored=${vendor.ok ? 'wayland+libffi static' : 'invalid'}`
    : issues.join('; ')
  return row('wayland-host', ok, detail, ok ? null : 'install libdominux-wl.so.1 or leave --wayland off')
}

export const wayland_policy_check = async ({ config = null, path = '/etc/dominux.json', capture = null, screencopy = null, layer = null } = {}) => {
  let cfg = config
  if (cfg === null) {
    const loaded = await read_json_file(path)
    if (!loaded.ok) return row('wayland-policy', false, `invalid ${path}: ${loaded.error}`, 'fix the server config file')
    cfg = loaded.value ?? {}
  }
  const gates = {
    capture: capture ?? capture_enabled(cfg),
    screencopy: screencopy ?? screencopy_enabled(cfg),
    layer: layer ?? layer_shell_enabled(cfg),
  }
  const on = (value) => (value ? 'on' : 'off')
  const detail = `capture:${on(gates.capture)} screencopy:${on(gates.screencopy)} layer-shell:${on(gates.layer)}; security-context:off xdg-dialog:off foreign-toplevel:off; portal:external`
  return row('wayland-policy', true, detail)
}

const mesh_runtime_state = async (options) => {
  const read = env_reader(options.env === undefined ? null : options.env)
  const runtime = text_of(options.runtime ?? read('DOMINUX_RUNTIME_DIR'))
  const control = text_of(options.control_path) ?? (runtime === null ? null : `${runtime}/mesh/control`)
  const stateRoot = text_of(options.state_dir) ?? (() => {
    const service = text_of(read('DOMINUX_SERVICE_STATE_DIR'))
    if (service !== null) return `${service}/mesh`
    const base = text_of(read('XDG_STATE_HOME'))
    if (base !== null) return `${base}/dominux/mesh`
    const home = text_of(read('HOME'))
    return home === null ? null : `${home}/.local/state/dominux/mesh`
  })()
  let controlState = text_of(options.control_state)
  let controlMode = Number.isInteger(options.control_mode) ? options.control_mode : null
  if (controlState === null && control !== null) {
    const info = await stat_of(control)
    if (info instanceof Error) controlState = 'absent'
    else {
      controlMode = Number(info.mode) & 0o777
      controlState = (Number(info.mode) & 0o170000) === 0o140000 ? 'live' : 'conflict'
    }
  }
  const stateInfo = stateRoot === null ? null : await stat_of(stateRoot)
  const stateState = stateInfo === null || stateInfo instanceof Error ? 'absent' : 'present'
  return { control, controlState: controlState ?? 'unset', controlMode, stateRoot, stateState, stateInfo }
}

export const mesh_policy_check = async (options = {}) => {
  const path = options.path ?? mesh_config_path(options.env === undefined ? env : options.env)
  const runtime = await mesh_runtime_state(options)
  const shared = `control=${runtime.controlState}${runtime.control === null ? '' : ` (${runtime.control})`} state=${runtime.stateState}`
  const loaded = await read_json_file(path)
  if (loaded.ok && loaded.missing) {
    return row('mesh-policy', true, `no mesh config (default 127.0.0.1:7444, token auth, cookie auth); ${shared}`)
  }
  if (!loaded.ok) return row('mesh-policy', false, `invalid ${path}: ${loaded.error}`, 'fix mesh.json')
  const checked = validate_mesh_config(loaded.value)
  if (!checked.ok) return row('mesh-policy', false, (checked.errors ?? ['invalid mesh config']).join('; '), 'fix mesh.json')
  const config = checked.config
  const issues = []
  const info = await stat_of(path)
  if (!(info instanceof Error) && (Number(info.mode) & 0o077) !== 0) issues.push(`${path} mode ${(Number(info.mode) & 0o777).toString(8)} is not 0600`)
  if (runtime.controlState === 'conflict') issues.push(`${runtime.control} is not a unix socket`)
  if (runtime.controlState === 'live' && runtime.controlMode !== null && runtime.controlMode !== 0o600) {
    issues.push(`${runtime.control} mode ${runtime.controlMode.toString(8)} is not 0600`)
  }
  if (runtime.stateState === 'present' && !(runtime.stateInfo instanceof Error) && (Number(runtime.stateInfo.mode) & 0o077) !== 0) {
    issues.push(`${runtime.stateRoot} mode ${(Number(runtime.stateInfo.mode) & 0o777).toString(8)} is not 0700`)
  }
  const weak = Object.entries(config.peers ?? {})
    .filter(([, peer]) => {
      const decoded = decode_token(peer.token)
      return decoded.ok && weak_token(decoded.bytes)
    })
    .map(([name]) => name)
  if (weak.length > 0) issues.push(`weak token for peer ${weak.join(', ')}`)
  const parsed = parse_host_port(config.listen)
  const listen = config.bind_host !== undefined && parsed !== null
    ? format_host_port(config.bind_host, parsed.port)
    : config.listen
  const policy = mesh_bind_policy({ listen })
  if (!policy.ok) issues.push(...(policy.errors ?? ['mesh bind policy rejected']))
  const auth = config.auth ?? 'cookie'
  if (!policy.loopback && auth !== 'cookie') issues.push('non-loopback mesh bind requires cookie auth')
  const warnings = [...(policy.warnings ?? [])]
  if (auth === 'none') warnings.push('mesh auth=none disables X11 cookie auth')
  const peers = Object.keys(config.peers ?? {}).length
  const ok = issues.length === 0
  const detail = ok
    ? `listen=${policy.listen} bind_host=${config.bind_host ?? '-'} trust=${policy.loopback ? 'loopback' : 'network (HMAC token)'}; peers=${peers} auth=${auth}; config=0600; ${shared}${warnings.length > 0 ? `; warning: ${warnings.join('; ')}` : ''}`
    : issues.join('; ')
  return row('mesh-policy', ok, detail, ok ? null : 'fix mesh.json policy/mode/token issues')
}

export const x11_bind_check = async (options = {}) => {
  const configPath = options.path ?? '/etc/dominux.json'
  const sessionPath = options.session_path ?? `${CONFIG_DIR}/session.json`
  const issues = []
  let fileConfig = options.config ?? null
  if (fileConfig === null) {
    const loaded = await read_json_file(configPath)
    if (!loaded.ok) return row('x11-bind', false, `invalid ${configPath}: ${loaded.error}`, 'fix the server config file')
    fileConfig = loaded.missing ? {} : loaded.value
  }
  let session = options.session ?? null
  if (session === null) {
    const loaded = await read_json_file(sessionPath)
    if (!loaded.ok || loaded.missing) session = {}
    else session = loaded.value
  }
  const argv = []
  if (session?.noauth !== false) argv.push('-noauth')
  for (const arg of Array.isArray(session?.serverArgs) ? session.serverArgs : []) argv.push(String(arg))
  if (Array.isArray(options.argv)) argv.push(...options.argv.map(String))
  const merged = await Promise.resolve().then(() => merge_config(fileConfig, argv)).catch(the_error)
  if (merged instanceof Error) return row('x11-bind', false, merged.message, 'fix the server/session options')
  const tcp = Array.isArray(merged.listen) && merged.listen.includes('tcp')
  if (!tcp) {
    const auth = merged.noauth === true ? 'noauth (local socket)' : 'cookie'
    return row('x11-bind', true, `unix only (no TCP listener); auth=${auth}`)
  }
  const host = merged.listenHost ?? X11_DEFAULT_BIND_HOST
  const accessControl = options.access_control ?? merged.accessControl ?? true
  const xhostOpen = options.xhost_open ?? merged.xhostOpen ?? false
  const policy = x11_auth_policy({
    listen_tcp: true,
    host,
    noauth: merged.noauth === true,
    auth_file: merged.authFile,
    access_control: accessControl,
    xhost_open: xhostOpen,
  })
  if (!policy.ok) issues.push(...policy.errors)
  if (policy.cookie_required && !policy.loopback && typeof merged.authFile === 'string' && merged.authFile !== '' && (await stat_of(merged.authFile)) instanceof Error) {
    issues.push(`auth file ${merged.authFile} missing`)
  }
  const ok = issues.length === 0
  const kind = policy.loopback ? 'loopback' : policy.wildcard ? 'wildcard' : 'network'
  const detail = ok
    ? `tcp ${policy.host} (${kind}); auth=${policy.auth}; access-control=${accessControl ? 'on' : 'off'} xhost=${xhostOpen ? 'open' : 'closed'}${policy.warnings.length > 0 ? `; warning: ${policy.warnings.join('; ')}` : ''}`
    : issues.join('; ')
  return row('x11-bind', ok, detail, ok ? null : 'bind loopback or supply -auth and keep xhost access control on')
}

export const seat_config_check = async ({ path = DEFAULT_SEAT_CONFIG, io = {} } = {}) => {
  const loaded = await load_seat_config(path, io)
  if (!loaded.ok) return row('seat-config', false, (loaded.errors ?? ['invalid seat config']).join('; '), `fix ${path}`)
  const count = Object.keys(loaded.config.seats ?? {}).length
  if (loaded.defaulted) return row('seat-config', true, `default seat0 (no ${path}); per-seat display/VT/auth isolation`)
  const names = Object.keys(loaded.config.seats ?? {}).sort().join(',') || 'none'
  const displays = Object.values(loaded.config.seats ?? {}).map((seat) => seat.display ?? 'auto')
  const vts = Object.values(loaded.config.seats ?? {}).map((seat) => seat.vt ?? 'auto')
  return row('seat-config', true, `${count} seat(s): ${names}; displays=${displays.join(',')} vts=${vts.join(',')}; per-seat auth dirs; no overlap`)
}

export const seat_devices_check = async (options = {}) => {
  const input = options.sysfs_input ?? '/sys/class/input'
  const drm = options.sysfs_drm ?? '/sys/class/drm'
  const udev = options.udev_dir ?? '/run/udev/data'
  const sysfs = !((await stat_of(input)) instanceof Error) && !((await stat_of(drm)) instanceof Error)
  const udevPresent = !((await stat_of(udev)) instanceof Error)
  let entries = Array.isArray(options.udev_entries) ? options.udev_entries : null
  if (entries === null && udevPresent) {
    const reader = typeof options.read_udev === 'function' ? options.read_udev : () => read_udev_data()
    const read = await Promise.resolve().then(reader).catch(the_error)
    entries = read instanceof Error || !Array.isArray(read) ? [] : read
  }
  const explicit = (entries ?? []).filter((entry) => /(^|\n)E:ID_SEAT=/.test(String(entry?.text ?? entry ?? ''))).length
  let netlink = options.netlink
  if (netlink === null || netlink === undefined) {
    const transport = create_libc_transport()
    const fd = await transport.open().catch(the_error)
    if (fd instanceof Error || !(fd >= 0)) netlink = false
    else {
      const bound = await transport.bind(fd).catch(the_error)
      netlink = !(bound instanceof Error)
      await transport.close(fd).catch(the_noop)
    }
  }
  const ok = sysfs
  const source = !udevPresent ? 'sysfs/seat0' : explicit > 0 ? `udev(${explicit})` : 'udev/sysfs default seat0'
  const detail = `sysfs:${sysfs ? 'ok' : 'missing'} udev:${udevPresent ? 'ok' : 'absent'} (own parser, no libudev) id-seat:${source} netlink:${netlink ? 'ok' : 'unavailable'}`
  return row('seat-devices', ok, detail, ok ? null : 'the kernel needs /sys/class/input and /sys/class/drm')
}

const kernel_release = async () => {
  const text = await readFile('/proc/sys/kernel/osrelease', { encoding: 'utf8' }).catch(the_null)
  if (text === null) return null
  const value = text.trim()
  const match = /^(\d+)\.(\d+)/.exec(value)
  return match === null ? { text: value, major: 0, minor: 0 } : { text: value, major: Number(match[1]), minor: Number(match[2]) }
}

export const seat_leases_check = async ({ socket = SEATD_SOCKET, card = '/dev/dri/card0', kernel = null, lease_supported = null } = {}) => {
  const issues = []
  const socketInfo = await stat_of(socket)
  const socketState = socketInfo instanceof Error
    ? 'absent'
    : (Number(socketInfo.mode) & 0o170000) === 0o140000 ? 'present' : 'conflict'
  if (socketState === 'conflict') issues.push(`${socket} is not a socket`)
  const cardOk = !((await stat_of(card)) instanceof Error) && await can('-r', card)
  if (!cardOk) issues.push(`${card} unreadable`)
  const release = kernel ?? await kernel_release()
  const supported = lease_supported ?? (release !== null && (release.major > 4 || (release.major === 4 && release.minor >= 15)))
  if (!supported) issues.push(`kernel ${release?.text ?? '?'} lacks DRM leases (needs 4.15+)`)
  const ok = issues.length === 0
  const detail = ok
    ? `seatd.sock:${socketState}; drm-lease:kernel ${release?.text ?? '?'} ok; card:${card} ok`
    : issues.join('; ')
  return row('seat-leases', ok, detail, ok ? null : 'DRM leases and the root DM coordinator socket are required for shared-GPU seats')
}

export const seat_logind_check = async ({ environment = null, bus_present = null, seats_dir = '/run/systemd/seats' } = {}) => {
  const read = env_reader(environment)
  const disabled = read('DOMINUX_DISABLE_LOGIND') === '1'
  const bus = disabled ? false : await system_bus_present(bus_present)
  const seats = disabled ? false : !((await stat_of(seats_dir)) instanceof Error)
  const session = read('XDG_SESSION_ID')
  const mode = disabled ? 'disabled' : bus && typeof session === 'string' && session !== '' ? 'logind fd' : 'direct evdev'
  const detail = disabled
    ? 'logind:disabled (DOMINUX_DISABLE_LOGIND=1; direct evdev)'
    : `bus:${bus ? 'present' : 'absent'} sessions:${seats ? 'present' : 'absent'} session=${session ?? 'none'} device-fds:${mode}`
  return row('seat-logind', true, detail)
}

export const seat_auth_check = async ({ run_dir = '/run/dominux', stat = stat_of, list = list_of } = {}) => {
  const info = await stat(run_dir)
  if (info instanceof Error) return row('seat-auth', true, `no active DM cookies (${run_dir} absent)`)
  const files = []
  const entries = await list(run_dir)
  for (const entry of entries instanceof Error ? [] : entries) {
    const name = typeof entry === 'string' ? entry : entry?.name
    if (typeof name !== 'string') continue
    if (name.startsWith('xauthority-')) files.push({ path: `${run_dir}/${name}`, role: 'root' })
    if (name !== 'seats') continue
    const seats = await list(`${run_dir}/${name}`)
    for (const seatEntry of seats instanceof Error ? [] : seats) {
      const seat = typeof seatEntry === 'string' ? seatEntry : seatEntry?.name
      if (typeof seat !== 'string') continue
      const authDir = `${run_dir}/${name}/${seat}/auth`
      const authEntries = await list(authDir)
      for (const authEntry of authEntries instanceof Error ? [] : authEntries) {
        const file = typeof authEntry === 'string' ? authEntry : authEntry?.name
        if (typeof file !== 'string') continue
        if (file.startsWith('root-')) files.push({ path: `${authDir}/${file}`, role: 'root' })
        if (file.startsWith('user-')) files.push({ path: `${authDir}/${file}`, role: 'user' })
      }
    }
  }
  if (files.length === 0) return row('seat-auth', true, 'no active DM cookies')
  const issues = []
  let roots = 0
  let users = 0
  const paths = new Set()
  for (const file of files) {
    if (paths.has(file.path)) issues.push(`${file.path} used for both root and user cookies`)
    paths.add(file.path)
    const fileInfo = await stat(file.path)
    if (fileInfo instanceof Error) { issues.push(`${file.path} unreadable`); continue }
    if (file.role === 'root') roots += 1
    else users += 1
    if ((Number(fileInfo.mode) & 0o777) !== 0o600) issues.push(`${file.path} mode ${(Number(fileInfo.mode) & 0o777).toString(8)} != 0600`)
    if (file.role === 'root' && Number(fileInfo.uid) !== 0) issues.push(`${file.path} root cookie not root-owned`)
    if (file.role === 'user' && Number(fileInfo.uid) === 0) issues.push(`${file.path} user cookie owned by root`)
  }
  const ok = issues.length === 0
  const detail = ok ? `root:${roots} user:${users} cookie(s), mode 0600, root/user separate` : issues.join('; ')
  return row('seat-auth', ok, detail, ok ? null : 'DM root cookies must be root-owned 0600 and user copies separate')
}

export const legacy_deps_check = async ({ sys_libs = null } = {}) => {
  const listing = Array.isArray(sys_libs)
    ? sys_libs.map((entry) => String(entry)).join('\n')
    : (await run_text(['ldconfig', '-p'])) ?? ''
  const mark = (name) => (listing.includes(name) ? 'installed (unused)' : 'absent')
  const detail = `libudev:${mark('libudev.so')}; avahi:${mark('libavahi')}; no libudev/Avahi required (sysfs/netlink, own mDNS)`
  return row('legacy-deps', true, detail)
}

const manager_state = (value) => ({
  reachable: value?.reachable === true,
  state: value?.state ?? (value?.reachable === true ? 'running' : 'unavailable'),
})

export const service_manager_check = async (options = {}) => {
  let user
  let system
  if (options.manager !== undefined && options.manager !== null) {
    const given = options.manager
    user = manager_state(given.user ?? given)
    system = manager_state(given.system ?? given)
  } else {
    user = await reachable_state('user', options)
    system = await reachable_state('system', options)
  }
  const alive = user.reachable || system.reachable
  const detail = alive
    ? `systemd user:${user.state} system:${system.state}`
    : 'builtin supervisor (no systemd)'
  return row('service-manager', true, detail)
}

const service_records = async (options) => {
  if (options.services !== undefined && options.services !== null) {
    const value = options.services
    if (Array.isArray(value)) return value
    if (typeof value === 'object' && value.units !== undefined) return Object.values(value.units)
    return Object.values(value)
  }
  const runtime = env('DOMINUX_RUNTIME_DIR')
  const path = options.state_file ?? (runtime ? `${runtime}/services.json` : null)
  if (path === null) return null
  const doc = await read_services(path).catch(the_null)
  return doc === null ? null : Object.values(doc.units ?? {})
}

export const services_check = async (options = {}) => {
  const records = await service_records(options)
  if (records === null) return row('services', true, 'no active supervisor state')
  const active = records.filter((record) => record?.active === 'active').length
  const failed = records.filter((record) => record?.active === 'failed').length
  const inactive = records.filter((record) => record?.active === 'inactive').length
  const parts = [`${active} active`]
  if (failed > 0) parts.push(`${failed} failed`)
  if (inactive > 0) parts.push(`${inactive} inactive`)
  return row('services', failed === 0, parts.join(', '), failed === 0 ? null : 'run `dominux subsystem status`')
}

const socket_state = async (path, options) => {
  if (typeof options.socket_probe === 'function') {
    const value = await Promise.resolve().then(() => options.socket_probe(path)).catch(the_null)
    return typeof value === 'string' ? value : value === true ? 'live' : 'absent'
  }
  if (await can('-S', path)) return 'live'
  if (await can('-e', path)) return 'conflict'
  return 'absent'
}

export const service_sockets_check = async (options = {}) => {
  const entries = Array.isArray(options.sockets) ? options.sockets : []
  const checked = []
  for (const entry of entries) {
    const path = typeof entry === 'string' ? entry : entry.path
    const state = entry !== null && typeof entry === 'object' && typeof entry.state === 'string'
      ? entry.state
      : await socket_state(path, options)
    checked.push({ name: typeof entry === 'object' && entry !== null ? entry.name ?? path : path, path, state })
  }
  const bad = checked.filter((entry) => ['conflict', 'permission', 'error'].includes(entry.state))
  const detail = checked.length === 0 ? 'no declared sockets' : checked.map((entry) => `${entry.name}:${entry.state}`).join(' ')
  const hint = bad.length === 0 ? null : 'remove the stale path or use `dominux subsystem install` for socket activation'
  return row('service-sockets', bad.length === 0, detail, hint)
}

const device_state = async (path, options) => {
  if (typeof options.device_probe === 'function') {
    const value = await Promise.resolve().then(() => options.device_probe(path)).catch(the_null)
    return typeof value === 'string' ? value : value === true ? 'ok' : 'missing'
  }
  if (typeof options.readable === 'function') {
    const value = await Promise.resolve().then(() => options.readable(path)).catch(() => false)
    return value === 'ok' || value === 'denied' || value === 'missing' ? value : value === true ? 'ok' : 'missing'
  }
  if (await stat_of(path) instanceof Error) return 'missing'
  return await can('-r', path) ? 'ok' : 'denied'
}

export const caps_devices_check = async (options = {}) => {
  const identity = options.identity ?? await current_identity({ uid: options.uid, readFile: options.readFile })
  const caps = Array.isArray(options.caps) ? options.caps : effective_capabilities(identity)
  const devices = Array.isArray(options.devices) ? options.devices : ['/dev/snd', '/sys/class/bluetooth', '/dev/uhid']
  const states = {}
  for (const device of devices) {
    if (options.device_states !== undefined && options.device_states[device] !== undefined) states[device] = options.device_states[device]
    else states[device] = await device_state(device, options)
  }
  const groups = Array.isArray(options.groups)
    ? options.groups
    : typeof options.groups === 'string' ? options.groups.split(/\s+/).filter(Boolean) : await user_groups()
  const denied = devices.filter((device) => states[device] === 'denied')
  const detail = [
    `uid=${identity.uid ?? '?'}`,
    `caps=${caps.length > 0 ? caps.join(',') : 'none'}`,
    ...devices.map((device) => `${device}:${states[device]}`),
    `groups=${groups.length > 0 ? groups.join(',') : 'none'}`,
  ].join(' ')
  const hint = denied.length === 0 ? null : denied.includes('/dev/snd')
    ? 'add the user to the audio group or log in at the seat'
    : 'check the device permissions for the listed paths'
  return row('caps-devices', denied.length === 0, detail, hint)
}

export const cgroups_check = async (options = {}) => {
  const status = options.cgroup ?? await detect_cgroup(options)
  const mode = status?.mode ?? (status?.available === false ? 'none' : 'none')
  const labels = {
    delegated: `delegated ${status.base ?? ''}`.trim(),
    root: `root ${status.root ?? ''}`.trim(),
    'read-only': `read-only fallback ${status.base ?? status.root ?? ''}`.trim(),
    none: status?.available === false ? 'unavailable (builtin supervisor continues)' : 'not delegated (builtin supervisor continues)',
  }
  return row('cgroups', true, labels[mode] ?? mode)
}

export const unit_drift_check = async (options = {}) => {
  const scope = options.scope === 'system' ? 'system' : 'user'
  const definitions = options.definitions ?? CATALOG.filter((entry) => (entry.enabledBy ?? []).includes('dominux'))
  const prepared = subsystem_unit_files(definitions, { ...options, scope, template: false })
  const expected = prepared.files
  const base = systemd_unit_dir(scope, options)
  const lookup = async (filename) => {
    const path = `${base}/${filename}`
    if (options.files !== undefined && options.files !== null && typeof options.files === 'object') {
      if (Object.hasOwn(options.files, filename)) return options.files[filename]
      if (Object.hasOwn(options.files, path)) return options.files[path]
      return null
    }
    if (typeof options.read_unit === 'function') return await Promise.resolve().then(() => options.read_unit(filename, path)).catch(the_null)
    const text = await readFile(path, { encoding: 'utf8' }).catch(the_null)
    return text === null ? null : String(text)
  }
  let installed = 0
  const drifted = []
  const missing = []
  for (const [filename, text] of Object.entries(expected)) {
    const actual = await lookup(filename)
    if (actual === null || actual === undefined) {
      missing.push(filename)
      continue
    }
    installed += 1
    if (String(actual) !== text) drifted.push(filename)
  }
  if (installed === 0) return row('unit-drift', true, 'no units installed')
  if (drifted.length === 0 && missing.length === 0) return row('unit-drift', true, `${installed} units match`)
  const parts = []
  if (drifted.length > 0) parts.push(`drifted: ${drifted.join(', ')}`)
  if (missing.length > 0) parts.push(`missing: ${missing.join(', ')}`)
  return row('unit-drift', false, parts.join('; '), 'run `dominux subsystem install`')
}

export const service_checks = async (options = {}) => [
  await service_manager_check(options),
  await services_check(options),
  await service_sockets_check(options),
  await caps_devices_check(options),
  await cgroups_check(options),
  await unit_drift_check(options),
]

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
  rows.push(await native_libs_check())
  rows.push(await modules_check())
  rows.push(await third_party_check())
  rows.push(await optional_deps_check())
  const vendor = await vendor_rung_check()
  rows.push(vendor)
  rows.push(await native_sizes_check())
  rows.push(await audio_service_check())
  rows.push(await audio_backend_check())
  rows.push(await audio_a2dp_check())
  rows.push(await bluetooth_m6_check())
  rows.push(await bluetooth_audio_check())
  rows.push(await tray_services_check())
  rows.push(await wayland_policy_check())
  rows.push(await wayland_host_check({ vendor }))
  rows.push(await mesh_policy_check())
  rows.push(await x11_bind_check())
  rows.push(await seat_config_check())
  rows.push(await seat_devices_check())
  rows.push(await seat_leases_check())
  rows.push(await seat_logind_check())
  rows.push(await seat_auth_check())
  rows.push(await legacy_deps_check())
  rows.push(await socket_dir())
  rows.push(await systemd_user())
  rows.push(...await service_checks())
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
