import { CATALOG } from '../../service/catalog/index.js'
import { service_control_path } from '../../../src/tray/ipc/paths.js'
import { capture_enabled, screencopy_enabled } from '../../../src/wayland/capture.js'
import { layer_shell_enabled } from '../../../src/wayland/layer.js'
import { env_reader, ICON_LIB, native_present, read_json_file, row, socket_state, text_of } from './common.js'
import { POPUP_LIB, WAYLAND_LIB } from '../layout.js'
import { vendor_rung_check } from './native.js'
const control_socket_issues = (name, entry) => {
  const issues = []
  if (entry === null || entry.exec?.builtin !== name) return [`${name} catalog builtin worker missing`]
  if (entry.scope !== 'session') issues.push(`${name} must resolve in session scope`)
  const control = (entry.sockets ?? []).find((socket) => socket?.name === 'control')
  if (control === undefined || Number(control.mode) !== 0o600) {
    issues.push(`${name} control socket must be declared mode 0600`)
  }
  return issues
}
const tray_catalog_issues = (catalog) => {
  const entry_of = (name) => catalog.find((item) => item?.name === name) ?? null
  const issues = ['notify', 'sni'].flatMap((name) => control_socket_issues(name, entry_of(name)))
  const bar = entry_of('bar')
  if (bar === null || bar.exec?.binary !== 'dominux') issues.push('bar catalog entry missing (XEmbed dock)')
  return issues
}
const tray_path_of = (service, options, runtime, environment) => {
  const explicit = options.control_paths?.[service]
  if (typeof explicit === 'string' && explicit !== '') return explicit
  if (runtime !== null && environment === undefined) return `${runtime}/${service}/control`
  return service_control_path(service, environment)
}
const tray_socket_state = async (service, options, runtime, environment) => {
  const path = tray_path_of(service, options, runtime, environment)
  return path === '' ? (runtime === null ? 'unset' : 'absent') : socket_state(path, options)
}
const tray_detail = ({ mode, sni, notify, popup, icon }) =>
  `mode=${mode}; sni:${sni} notify:${notify}; xembed=bar; popup=${popup ? 'present' : 'missing'}; icon=${
    icon ? 'present' : 'missing'
  }`
export const tray_services_check = async (options = {}) => {
  const issues = tray_catalog_issues(options.catalog ?? CATALOG)
  const environment = options.environment
  const runtime = text_of(options.runtime ?? env_reader(environment)('DOMINUX_RUNTIME_DIR'))
  const sni = await tray_socket_state('sni', options, runtime, environment)
  const notify = await tray_socket_state('notify', options, runtime, environment)
  for (const [name, state] of [['sni', sni], ['notify', notify]]) {
    if (state === 'conflict') issues.push(`${name} control socket conflicts with a non-socket path`)
  }
  const popup = await native_present(options.dir ?? null, POPUP_LIB, options.popup_present)
  const icon = await native_present(options.dir ?? null, ICON_LIB, options.icon_present)
  const mode = text_of(options.mode) ??
    (runtime === null && sni === 'unset' && notify === 'unset' ? 'embedded' : 'service')
  const ok = issues.length === 0
  const detail = ok ? tray_detail({ mode, sni, notify, popup, icon }) : issues.join('; ')
  return row(
    'tray-services',
    ok,
    detail,
    ok ? null : 'check the notify/sni/bar catalog records and runtime control paths',
  )
}
const wayland_socket_path = (options = {}) => {
  if (typeof options.socket_path === 'string' && options.socket_path !== '') return options.socket_path
  const runtime = text_of(options.runtime ?? env_reader(options.environment)('XDG_RUNTIME_DIR'))
  if (runtime === null) return null
  const display = Number.isInteger(options.display) ? options.display : Number(options.config?.display ?? 1) || 1
  return `${runtime}/dominux-${display}-wayland`
}
const wayland_host_detail = ({ lib, enabled, socket, path, vendor }) =>
  `lib=${lib ? 'present' : 'missing (X11 only)'}; host=${enabled ? 'enabled' : 'opt-in'}; socket=${socket}${
    path === null ? '' : ` (${path})`
  }; vendored=${vendor.ok ? 'wayland+libffi static' : 'invalid'}`
const wayland_host_issues = ({ enabled, lib, socket, path, vendor }) => {
  const issues = []
  if (socket === 'conflict') issues.push(`${path} is not a unix socket`)
  if (!vendor.ok) issues.push(`vendor rung: ${vendor.detail}`)
  if (enabled && !lib) issues.push(`${WAYLAND_LIB} missing while wayland is enabled`)
  return issues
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
  const issues = wayland_host_issues({ enabled, lib, socket, path, vendor })
  const ok = issues.length === 0
  const detail = ok ? wayland_host_detail({ lib, enabled, socket, path, vendor }) : issues.join('; ')
  return row('wayland-host', ok, detail, ok ? null : 'install libdominux-wl.so.1 or leave --wayland off')
}
export const wayland_policy_check = async (
  { config = null, path = '/etc/dominux.json', capture = null, screencopy = null, layer = null } = {},
) => {
  let cfg = config
  if (cfg === null) {
    const loaded = await read_json_file(path)
    if (!loaded.ok) {
      return row('wayland-policy', false, `invalid ${path}: ${loaded.error}`, 'fix the server config file')
    }
    cfg = loaded.value ?? {}
  }
  const gates = {
    capture: capture ?? capture_enabled(cfg),
    screencopy: screencopy ?? screencopy_enabled(cfg),
    layer: layer ?? layer_shell_enabled(cfg),
  }
  const on = (value) => (value ? 'on' : 'off')
  return row(
    'wayland-policy',
    true,
    `capture:${on(gates.capture)} screencopy:${on(gates.screencopy)} layer-shell:${
      on(gates.layer)
    }; security-context:off xdg-dialog:off foreign-toplevel:off portal:external`,
  )
}
