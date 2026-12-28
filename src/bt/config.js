export const SYSTEM_BUS_DEFAULT = 'unix:path=/var/run/dbus/system_bus_socket'
const SCOPE_VALUES = Object.freeze(['system', 'session'])
const TRUE_VALUES = new Set(['1', 'true', 'yes', 'on'])

const flag = (env, name) => TRUE_VALUES.has(String(env[name] ?? '').trim().toLowerCase())

export const normalize_scope = (value) => (value === 'system' ? 'system' : 'session')

const override_address = (env) => {
  const explicit = env.DOMINUX_BT_BUS_ADDRESS
  if (typeof explicit === 'string' && explicit !== '') return explicit
  const bus = env.DOMINUX_BT_BUS
  if (typeof bus === 'string' && bus !== '') return bus
  return null
}

export const bus_address_for = ({ scope = 'session', env = {} } = {}) => {
  const override = override_address(env)
  if (override !== null) {
    if (SCOPE_VALUES.includes(override)) {
      return override === 'system'
        ? (env.DBUS_SYSTEM_BUS_ADDRESS || SYSTEM_BUS_DEFAULT)
        : (env.DBUS_SESSION_BUS_ADDRESS || null)
    }
    return override
  }
  if (normalize_scope(scope) === 'system') return env.DBUS_SYSTEM_BUS_ADDRESS || SYSTEM_BUS_DEFAULT
  return env.DBUS_SESSION_BUS_ADDRESS || null
}

export const load_config = ({ env = {}, runtime = null, state = null, scope = null } = {}) => {
  const resolved_scope = normalize_scope(scope ?? env.DOMINUX_SCOPE)
  const runtime_dir = runtime ?? env.DOMINUX_RUNTIME_DIR ?? null
  const state_dir = state ?? env.DOMINUX_SERVICE_STATE_DIR ?? null
  const hint = Number.parseInt(String(env.DOMINUX_BT_ADAPTER ?? ''), 10)
  return {
    scope: resolved_scope,
    runtime_dir,
    state_dir,
    bus_address: bus_address_for({ scope: resolved_scope, env }),
    ready_path: typeof runtime_dir === 'string' && runtime_dir !== '' ? `${runtime_dir}/bluetooth/ready` : null,
    adapter_index: Number.isInteger(hint) && hint >= 0 ? hint : null,
    enable_hfp: flag(env, 'DOMINUX_BT_HFP'),
    enable_obex: flag(env, 'DOMINUX_BT_OBEX'),
    enable_pan: flag(env, 'DOMINUX_BT_PAN'),
  }
}

