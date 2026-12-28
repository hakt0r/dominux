import {
  DEFAULT_CONFIG_PATH as DEFAULT_SEAT_CONFIG,
  load_config as load_seat_config,
} from '../../../src/seat/config.js'
import { SEATD_SOCKET } from '../../../src/seat/leases.js'
import { read_udev_data } from '../../../src/seat/udev.js'
import { create_libc_transport } from '../../../src/seat/netlink-libc.js'
import { list_of, stat_of } from '../layout.js'
import { run_text } from '../exec.js'
import { attempt, noop, the_error } from '../../../src/async.js'
import { can, env_reader, exists, read_text, row, system_bus_present } from './common.js'
export const seat_config_check = async ({ path = DEFAULT_SEAT_CONFIG, io = {} } = {}) => {
  const loaded = await load_seat_config(path, io)
  if (!loaded.ok) return row('seat-config', false, (loaded.errors ?? ['invalid seat config']).join('; '), `fix ${path}`)
  if (loaded.defaulted) {
    return row('seat-config', true, `default seat0 (no ${path}); per-seat display/VT/auth isolation`)
  }
  const seats = loaded.config.seats ?? {}, values = Object.values(seats)
  return row(
    'seat-config',
    true,
    `${values.length} seat(s): ${Object.keys(seats).sort().join(',') || 'none'}; displays=${
      values.map((seat) => seat.display ?? 'auto').join(',')
    } vts=${values.map((seat) => seat.vt ?? 'auto').join(',')}; per-seat auth dirs; no overlap`,
  )
}
const udev_entries_of = async (options, udevPresent) => {
  if (Array.isArray(options.udev_entries)) return options.udev_entries
  if (!udevPresent) return null
  const reader = typeof options.read_udev === 'function' ? options.read_udev : () => read_udev_data()
  const read = await attempt(reader)
  return read instanceof Error || !Array.isArray(read) ? [] : read
}
const netlink_available = async (given) => {
  if (given !== null && given !== undefined) return given
  const transport = create_libc_transport(), fd = await transport.open().catch(the_error)
  if (fd instanceof Error || !(fd >= 0)) return false
  const bound = await transport.bind(fd).catch(the_error)
  await transport.close(fd).catch(noop)
  return !(bound instanceof Error)
}
const seat_devices_detail = ({ sysfs, udevPresent, explicit, source, netlink }) =>
  `sysfs:${sysfs ? 'ok' : 'missing'} udev:${
    udevPresent ? 'ok' : 'absent'
  } (own parser, no libudev) id-seat:${source} netlink:${netlink ? 'ok' : 'unavailable'}`
export const seat_devices_check = async (options = {}) => {
  const sysfs = await exists(options.sysfs_input ?? '/sys/class/input') &&
    await exists(options.sysfs_drm ?? '/sys/class/drm')
  const udevPresent = await exists(options.udev_dir ?? '/run/udev/data')
  const entries = await udev_entries_of(options, udevPresent)
  const explicit = (entries ?? []).filter((entry) => /(^|\n)E:ID_SEAT=/.test(String(entry?.text ?? entry ?? '')))
    .length
  const netlink = await netlink_available(options.netlink)
  const source = !udevPresent ? 'sysfs/seat0' : explicit > 0 ? `udev(${explicit})` : 'udev/sysfs default seat0'
  const detail = seat_devices_detail({ sysfs, udevPresent, explicit, source, netlink })
  return row('seat-devices', sysfs, detail, sysfs ? null : 'the kernel needs /sys/class/input and /sys/class/drm')
}
const kernel_release = async () => {
  const text = await read_text('/proc/sys/kernel/osrelease')
  if (text === null) return null
  const value = text.trim(), match = /^(\d+)\.(\d+)/.exec(value)
  return match === null
    ? { text: value, major: 0, minor: 0 }
    : { text: value, major: Number(match[1]), minor: Number(match[2]) }
}
const socket_kind = async (socket) => {
  const info = await stat_of(socket)
  if (info instanceof Error) return 'absent'
  return (Number(info.mode) & 0o170000) === 0o140000 ? 'present' : 'conflict'
}
const lease_supported = async (release, given) =>
  given ?? (release !== null && (release.major > 4 || (release.major === 4 && release.minor >= 15)))
export const seat_leases_check = async (
  { socket = SEATD_SOCKET, card = '/dev/dri/card0', kernel = null, lease_supported: given = null } = {},
) => {
  const issues = [], socketState = await socket_kind(socket)
  if (socketState === 'conflict') issues.push(`${socket} is not a socket`)
  if (!(await exists(card) && await can('-r', card))) issues.push(`${card} unreadable`)
  const release = kernel ?? await kernel_release()
  if (!await lease_supported(release, given)) {
    issues.push(`kernel ${release?.text ?? '?'} lacks DRM leases (needs 4.15+)`)
  }
  const ok = issues.length === 0
  const detail = ok
    ? `seatd.sock:${socketState}; drm-lease:kernel ${release?.text ?? '?'} ok; card:${card} ok`
    : issues.join('; ')
  return row(
    'seat-leases',
    ok,
    detail,
    ok ? null : 'DRM leases and the root DM coordinator socket are required for shared-GPU seats',
  )
}
export const seat_logind_check = async (
  { environment = null, bus_present = null, seats_dir = '/run/systemd/seats' } = {},
) => {
  const read = env_reader(environment), disabled = read('DOMINUX_DISABLE_LOGIND') === '1'
  const bus = disabled ? false : await system_bus_present(bus_present)
  const seats = disabled ? false : await exists(seats_dir), session = read('XDG_SESSION_ID')
  const mode = disabled
    ? 'disabled'
    : bus && typeof session === 'string' && session !== ''
    ? 'logind fd'
    : 'direct evdev'
  const detail = disabled
    ? 'logind:disabled (DOMINUX_DISABLE_LOGIND=1; direct evdev)'
    : `bus:${bus ? 'present' : 'absent'} sessions:${seats ? 'present' : 'absent'} session=${
      session ?? 'none'
    } device-fds:${mode}`
  return row('seat-logind', true, detail)
}
const list_entries = async (list, path) => {
  const result = await list(path)
  return result instanceof Error ? [] : result
}
const entry_names = (entries) =>
  entries.map((entry) => (typeof entry === 'string' ? entry : entry?.name)).filter((name) => typeof name === 'string')
const seat_cookie_files = async (run_dir, list) => {
  const files = []
  for (const name of entry_names(await list_entries(list, run_dir))) {
    if (name.startsWith('xauthority-')) files.push({ path: `${run_dir}/${name}`, role: 'root' })
    if (name !== 'seats') continue
    for (const seat of entry_names(await list_entries(list, `${run_dir}/${name}`))) {
      const authDir = `${run_dir}/${name}/${seat}/auth`
      for (const file of entry_names(await list_entries(list, authDir))) {
        if (file.startsWith('root-')) files.push({ path: `${authDir}/${file}`, role: 'root' })
        if (file.startsWith('user-')) files.push({ path: `${authDir}/${file}`, role: 'user' })
      }
    }
  }
  return files
}
const cookie_file_issues = async (file, paths, stat) => {
  const issues = []
  if (paths.has(file.path)) issues.push(`${file.path} used for both root and user cookies`)
  paths.add(file.path)
  const info = await stat(file.path)
  if (info instanceof Error) return { issues: [...issues, `${file.path} unreadable`], root: false, user: false }
  const mode = Number(info.mode) & 0o777
  if (mode !== 0o600) issues.push(`${file.path} mode ${mode.toString(8)} != 0600`)
  if (file.role === 'root' && Number(info.uid) !== 0) issues.push(`${file.path} root cookie not root-owned`)
  if (file.role === 'user' && Number(info.uid) === 0) issues.push(`${file.path} user cookie owned by root`)
  return { issues, root: file.role === 'root', user: file.role !== 'root' }
}
export const seat_auth_check = async ({ run_dir = '/run/dominux', stat = stat_of, list = list_of } = {}) => {
  if ((await stat(run_dir)) instanceof Error) return row('seat-auth', true, `no active DM cookies (${run_dir} absent)`)
  const files = await seat_cookie_files(run_dir, list)
  if (files.length === 0) return row('seat-auth', true, 'no active DM cookies')
  const issues = [], paths = new Set()
  let roots = 0, users = 0
  for (const file of files) {
    const checked = await cookie_file_issues(file, paths, stat)
    issues.push(...checked.issues)
    if (checked.root) roots += 1
    else if (checked.user) users += 1
  }
  const ok = issues.length === 0
  return row(
    'seat-auth',
    ok,
    ok ? `root:${roots} user:${users} cookie(s), mode 0600, root/user separate` : issues.join('; '),
    ok ? null : 'DM root cookies must be root-owned 0600 and user copies separate',
  )
}
export const legacy_deps_check = async ({ sys_libs = null } = {}) => {
  const listing = Array.isArray(sys_libs)
    ? sys_libs.map((entry) => String(entry)).join('\n')
    : (await run_text(['ldconfig', '-p'])) ?? ''
  const mark = (name) => (listing.includes(name) ? 'installed (unused)' : 'absent')
  return row(
    'legacy-deps',
    true,
    `libudev:${mark('libudev.so')}; avahi:${mark('libavahi')}; no libudev/Avahi required (sysfs/netlink, own mDNS)`,
  )
}
