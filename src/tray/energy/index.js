import { the_error } from '../../async.js'
import { create_provider } from '../provider.js'
import { system_bus } from '../system-bus.js'
import { read_upower, watch_upower } from './backend.js'
import { read_governors, set_governor, unavailable_governors } from './governor.js'
import { acquire_inhibit, call_power, read_logind, release_inhibit, unavailable_logind, watch_sleep } from './logind.js'
import { read_profiles, set_profile, watch_profiles } from './profiles.js'
import { summarize } from './model.js'
import { BACK, DETAILS_ACTION, element_of, menu_of, POWER_ACTION } from './menu.js'
import { read_charge_threshold, write_governor as write_sysfs_governor, write_platform_profile } from './sysfs.js'
const DEFAULT_INTERVAL = 30_000
const POWER_ACTIONS = Object.freeze(['suspend', 'hibernate', 'reboot', 'poweroff'])
const CONFIRM_ACTIONS = Object.freeze(['hibernate', 'reboot', 'poweroff'])
const empty_state = () => ({
  battery: null,
  devices: [],
  on_battery: null,
  profiles: { available: false, source: 'none', active: '', profiles: [], readonly: true },
  governors: unavailable_governors(),
  logind: unavailable_logind(),
  inhibitors: [],
  sources: { upower: false, logind: false },
  expanded: '',
  pending: '',
  failure: '',
  inhibit_fd: null,
})
const is_control_action = (action) => action.startsWith('profile:') || action.startsWith('governor:')
export const create_energy = (options = {}) => {
  const connect = options.connect ?? system_bus
  const close_fd = options.close_fd ?? (() => null)
  const read_threshold = options.read_threshold ?? read_charge_threshold
  const read_profile_sysfs = options.read_profile_sysfs
  const write_profile = options.write_profile_sysfs ?? ((profile) => write_platform_profile(profile))
  const read_governor_sysfs = options.read_governor_sysfs
  const write_governor = options.write_governor_sysfs ?? ((governor) => write_sysfs_governor(governor))
  const interval = options.interval ?? DEFAULT_INTERVAL
  let bus = options.bus instanceof Error ? null : options.bus ?? null
  let state = empty_state()
  let watching = false
  let in_flight = null
  const set_state = (patch) => {
    state = { ...state, ...patch }
  }
  const ensure_bus = async () => {
    if (bus !== null) return bus
    const connected = await Promise.resolve().then(() => connect()).catch(the_error)
    if (connected instanceof Error) return null
    bus = connected
    return bus
  }
  const with_threshold = async (battery) => {
    if (battery === null || battery.threshold !== null || battery.native_path === '') return battery
    const value = await Promise.resolve().then(() => read_threshold(battery.native_path)).catch(the_error)
    return value instanceof Error || value === null ? battery : { ...battery, threshold: value }
  }
  const load_offline = async () => {
    const [profiles, governors] = await Promise.all([
      read_profiles(null, { read_fallback: read_profile_sysfs }),
      read_governors({ read_fallback: read_governor_sysfs }),
    ])
    set_state({
      battery: null,
      devices: [],
      on_battery: null,
      profiles,
      governors,
      logind: unavailable_logind('D-Bus unavailable'),
      inhibitors: [],
      sources: { upower: false, logind: false },
    })
  }
  const load = async () => {
    const active = await ensure_bus()
    if (active === null) return load_offline()
    subscribe(active)
    const [profiles, governors, upower, logind] = await Promise.all([
      read_profiles(active, { read_fallback: read_profile_sysfs }),
      read_governors({ read_fallback: read_governor_sysfs }),
      read_upower(active),
      read_logind(active),
    ])
    const battery = await with_threshold(summarize(upower.devices, upower.display))
    set_state({
      battery,
      on_battery: upower.on_battery,
      profiles,
      governors,
      logind,
      inhibitors: logind.inhibitors,
      devices: upower.devices.filter((device) => upower.display === null || device.path !== upower.display.path),
      sources: { upower: upower.available, logind: logind.available },
    })
  }
  const reload = async () => {
    if (in_flight !== null) return in_flight
    in_flight = load().catch(the_error).finally(() => {
      in_flight = null
    })
    return in_flight
  }
  const subscribe = (active) => {
    if (watching) return
    watching = true
    watch_upower(active, reload)
    watch_sleep(active, reload)
    watch_profiles(active, reload)
  }
  const toggle_expanded = (name) => {
    set_state({ expanded: state.expanded === name ? '' : name, pending: '', failure: '' })
    return null
  }
  const power_action = async (action, confirmed) => {
    if (!POWER_ACTIONS.includes(action)) return new Error(`unknown power action: ${action}`)
    const raw = state.logind.can[action] ?? 'na'
    if (raw !== 'yes') {
      set_state({ pending: '', expanded: '' })
      return new Error(`${action} is unavailable (${raw})`)
    }
    if (!confirmed && CONFIRM_ACTIONS.includes(action)) {
      set_state({ pending: action, failure: '' })
      return null
    }
    if (bus === null) return new Error('logind unavailable')
    const outcome = await call_power(bus, action)
    if (!(outcome instanceof Error)) set_state({ pending: '', expanded: '', failure: '' })
    return outcome
  }
  const start_inhibit = async () => {
    if (state.inhibit_fd !== null) return null
    if (bus === null) return new Error('logind unavailable')
    const acquired = await acquire_inhibit(bus)
    if (acquired instanceof Error) return acquired
    set_state({ inhibit_fd: acquired })
    return null
  }
  const stop_inhibit = async () => {
    if (state.inhibit_fd === null) return null
    const released = await release_inhibit(state.inhibit_fd, close_fd)
    if (released instanceof Error) return released
    set_state({ inhibit_fd: null })
    return null
  }
  const apply_profile = async (id) => {
    const outcome = await set_profile(bus, id, state.profiles, { write: write_profile })
    if (!(outcome instanceof Error)) set_state({ profiles: { ...state.profiles, active: id } })
    return outcome
  }
  const apply_governor = async (id) => {
    const outcome = await set_governor(id, state.governors, { write: write_governor })
    if (!(outcome instanceof Error)) {
      set_state({
        governors: {
          ...state.governors,
          active: id,
          policies: state.governors.policies.map((entry) => ({ ...entry, active: id })),
        },
      })
    }
    return outcome
  }
  const perform = async (action) => {
    if (action === BACK) {
      const confirming = state.pending !== ''
      set_state(confirming ? { pending: '', failure: '' } : { expanded: '', failure: '' })
      return null
    }
    if (action === POWER_ACTION) return toggle_expanded('power')
    if (action === DETAILS_ACTION || action === 'battery:details') return toggle_expanded('details')
    if (action === 'sleep:inhibit:on') return start_inhibit()
    if (action === 'sleep:inhibit:off') return stop_inhibit()
    if (action.startsWith('power:confirm:')) return power_action(action.slice('power:confirm:'.length), true)
    if (action.startsWith('power:')) return power_action(action.slice('power:'.length), false)
    if (action.startsWith('profile:')) return apply_profile(action.slice('profile:'.length))
    if (action.startsWith('governor:')) return apply_governor(action.slice('governor:'.length))
    return new Error(`unknown action: ${action}`)
  }
  const act = async (action) => {
    const text = String(action)
    const outcome = await perform(text)
    if (outcome instanceof Error) set_state({ failure: outcome.message, pending: '', expanded: '' })
    if (outcome instanceof Error || !is_control_action(text)) await reload()
    return outcome
  }
  return create_provider({
    id: 'energy',
    title: 'Energy',
    icon: '󰁹',
    interval,
    update: reload,
    element: () => element_of(state),
    menu: () => menu_of(state),
    act,
  })
}
