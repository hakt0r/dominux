import { env } from 'rt:io'
import { CATALOG } from '../../service/catalog/index.js'
import { merge_choices, read_services_config, services_config_path } from '../../service/config.js'
import { probe_definitions as probe_systemd } from '../../service/systemd.js'
import { current_identity } from '../../../src/service/privileges.js'
import { probe_context } from '../../session/probe.js'
import { flag_service_choices } from '../../session/config.js'
import { DEFAULT_SESSION, read_profile } from '../../session/profile.js'
import { session_runtime, session_runtime_root } from '../../session/runtime.js'
import { CONFIG_DIR, RUNTIME_DIR, STATE_DIR } from '../paths.js'
import { read_lock, SOURCE_SHARE } from '../layout.js'
import { read_services } from '../../../src/service/state.js'
import { attempt_null } from './common.js'
const COMPONENT_SERVICES = Object.freeze({
  dbus: 'dbus',
  sound: 'audio',
  portal: 'portal',
  secrets: 'secrets',
  wm: 'wm',
  launcher: 'launcher',
  notify: 'notify',
  sni: 'sni',
})
const real_runtime = async () => {
  if (env('DOMINUX_RUNTIME_DIR')) return env('DOMINUX_RUNTIME_DIR')
  const lock = await attempt_null(() => read_lock(STATE_DIR))
  return lock !== null && typeof lock.session === 'string' && lock.display !== undefined
    ? session_runtime(session_runtime_root(RUNTIME_DIR), lock.session, lock.display, lock.seat)
    : null
}
export const config_path_of = (deps) => deps.config_path ?? services_config_path(deps.config_dir ?? CONFIG_DIR)
const enabled_services = (profile_name, profile) => {
  const enabled = new Set()
  for (const raw of CATALOG) {
    if ((raw.enabledBy ?? []).includes(profile_name) || raw.name === 'server') enabled.add(raw.name)
  }
  for (const id of profile?.components ?? []) {
    const name = COMPONENT_SERVICES[id]
    if (name !== undefined) enabled.add(name)
  }
  return enabled
}
const probe_entries_of = (enabled, overrides) =>
  CATALOG.filter((entry) =>
    enabled.has(entry.name) || (overrides?.[entry.name] !== undefined && overrides[entry.name] !== 'off')
  )
const real_context = async ({ profile_name, profile, overrides, runtime }, deps = {}) => {
  const context = await probe_context({
    share: SOURCE_SHARE,
    runtime: RUNTIME_DIR,
    session_runtime: runtime ?? RUNTIME_DIR,
    nested: env('DOMINUX_NESTED') === '1',
    prefer: null,
  })
  const enabled = enabled_services(profile_name, profile)
  const managed_by = deps.managed_by ?? env('DOMINUX_MANAGED_BY') ?? 'auto'
  const identity = deps.uid === undefined ? await current_identity() : { uid: deps.uid }
  const probe_entries = probe_entries_of(enabled, overrides)
  const systemd_probe = deps.systemd_probe === false || managed_by === 'session'
    ? {}
    : await attempt_null(() =>
      probe_systemd(probe_entries, {
        run: deps.run,
        root: deps.root,
        home: deps.home,
        uid: deps.uid,
        sudo: deps.sudo,
      })
    )
  return {
    ...context,
    ...(systemd_probe ?? {}),
    managed_by,
    uid: identity.uid,
    profile: profile_name,
    services: overrides,
    enabled,
    wayland: env('DOMINUX_WAYLAND') === '1',
  }
}
const mapped_services = (value) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).map(([key, raw]) => [key, raw === 'external' ? 'system' : raw]))
}
const prepared_from_deps = (deps, config_path, flag_choices) => {
  const merged = merge_choices(mapped_services(deps.context.services), flag_choices)
  return {
    ...deps,
    config_path,
    context: Object.keys(merged).length > 0 ? { ...deps.context, services: merged } : deps.context,
  }
}
const prepared_context = async (deps, flag_choices, config_path) => {
  const catalog = deps.catalog ?? CATALOG
  const profile_name = deps.profile_name ?? env('DOMINUX_SESSION') ?? DEFAULT_SESSION
  const profile = deps.profile ?? await attempt_null(() => read_profile(CONFIG_DIR, profile_name))
  const config = deps.config ?? await read_services_config(config_path)
  const base_overrides = deps.overrides ?? merge_choices(config.services, mapped_services(profile?.services))
  const overrides = merge_choices(mapped_services(base_overrides), flag_choices)
  const runtime = deps.runtime !== undefined ? deps.runtime : await real_runtime()
  const context = deps.context ?? await real_context({ profile_name, profile, overrides, runtime }, deps)
  const state = deps.state ??
    (runtime === null ? { units: {} } : await read_services(`${runtime}/services.json`) ?? { units: {} })
  return { ...deps, catalog, context, state, profile_name, runtime, config, config_path }
}
export const prepare_deps = async (deps = {}, flags = {}) => {
  const config_path = config_path_of(deps), flag_choices = flag_service_choices(deps.flags ?? flags)
  if (flag_choices instanceof Error) return flag_choices
  if (deps.context !== undefined && deps.catalog !== undefined) {
    return prepared_from_deps(deps, config_path, flag_choices)
  }
  return prepared_context(deps, flag_choices, config_path)
}
