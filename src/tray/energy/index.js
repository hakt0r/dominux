import { env } from 'rt:io'
import { connect as connect_bus } from '../../dbus/bus.js'
import { create_provider } from '../provider.js'
import { read_upower, watch_upower } from './backend.js'
import {
  acquire_inhibit,
  call_power,
  read_logind,
  release_inhibit,
  unavailable_logind,
  watch_sleep,
} from './logind.js'
import { read_profiles, set_profile, watch_profiles } from './profiles.js'
import { summarize } from './model.js'
import { BACK, DETAILS_ACTION, POWER_ACTION, element_of, menu_of } from './menu.js'
import { read_charge_threshold } from './sysfs.js'

const DEFAULT_INTERVAL = 30_000
const POWER_ACTIONS = Object.freeze(['suspend', 'hibernate', 'reboot', 'poweroff'])
const CONFIRM_ACTIONS = Object.freeze(['hibernate', 'reboot', 'poweroff'])
const PROFILE_PREFIX = 'profile:'
const POWER_PREFIX = 'power:'
const CONFIRM_PREFIX = 'power:confirm:'
const INHIBIT_ON = 'sleep:inhibit:on'
const INHIBIT_OFF = 'sleep:inhibit:off'
const LEGACY_DETAILS = 'battery:details'

const the_error = (error) => error
const no_close = () => null
// UPower, logind and PowerProfiles all live on the system bus, not the session one.
const SYSTEM_BUS = 'unix:path=/var/run/dbus/system_bus_socket'
const system_bus = () => connect_bus({ address: env('DBUS_SYSTEM_BUS_ADDRESS') || SYSTEM_BUS })

const empty_state = () => ({
  battery: null,
  devices: [],
  on_battery: null,
  profiles: { available: false, source: 'none', active: '', profiles: [], readonly: true },
  logind: unavailable_logind(),
  inhibitors: [],
  sources: { upower: false, logind: false },
  expanded: '',
  pending: '',
  failure: '',
  inhibit_fd: null,
})

const provider_bus = (value) => {
  if (value instanceof Error) return null
  return value ?? null
}

export const create_energy = (options = {}) => {
  const connect = options.connect ?? system_bus
  const close_fd = options.close_fd ?? no_close
  const read_threshold = options.read_threshold ?? read_charge_threshold
  const read_profile_sysfs = options.read_profile_sysfs
  const interval = options.interval ?? DEFAULT_INTERVAL
  let bus = provider_bus(options.bus)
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

  const threshold_of = (path) => Promise.resolve().then(() => read_threshold(path)).catch(the_error)

  const with_threshold = async (battery) => {
    if (battery === null || battery.threshold !== null || battery.native_path === '') return battery
    const value = await threshold_of(battery.native_path)
    return value instanceof Error || value === null ? battery : { ...battery, threshold: value }
  }

  const load_offline = async () => {
    const profiles = await read_profiles(null, { read_fallback: read_profile_sysfs })
    set_state({
      battery: null,
      devices: [],
      on_battery: null,
      profiles,
      logind: unavailable_logind('D-Bus unavailable'),
      inhibitors: [],
      sources: { upower: false, logind: false },
    })
  }

  const read_sources = async (active) => {
    const [upower, logind] = await Promise.all([read_upower(active), read_logind(active)])
    const battery = await with_threshold(summarize(upower.devices, upower.display))
    return { upower, logind, battery }
  }

  const load = async () => {
    const active = await ensure_bus()
    if (active === null) return load_offline()
    subscribe(active)
    const profiles = await read_profiles(active, { read_fallback: read_profile_sysfs })
    const { upower, logind, battery } = await read_sources(active)
    set_state({
      battery,
      devices: upower.devices.filter(
        (device) => upower.display === null || device.path !== upower.display.path,
      ),
      on_battery: upower.on_battery,
      profiles,
      logind,
      inhibitors: logind.inhibitors,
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

  const go_back = () => {
    const confirming = state.pending !== ''
    set_state(confirming ? { pending: '', failure: '' } : { expanded: '', failure: '' })
    return null
  }

  const toggle_expanded = (name) => {
    set_state({ expanded: state.expanded === name ? '' : name, pending: '', failure: '' })
    return null
  }

  const choose_profile = async (id) => {
    const outcome = await set_profile(bus, id, state.profiles)
    return outcome instanceof Error ? outcome : null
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

  const ask_confirmation = (action) => {
    set_state({ pending: action, failure: '' })
    return null
  }

  const unavailable_power = (action, raw) => {
    set_state({ pending: '', expanded: '' })
    return new Error(`${action} is unavailable (${raw})`)
  }

  const power_action = async (action, confirmed) => {
    if (!POWER_ACTIONS.includes(action)) return new Error(`unknown power action: ${action}`)
    const raw = state.logind.can[action] ?? 'na'
    if (raw !== 'yes') return unavailable_power(action, raw)
    if (!confirmed && CONFIRM_ACTIONS.includes(action)) return ask_confirmation(action)
    if (bus === null) return new Error('logind unavailable')
    const outcome = await call_power(bus, action)
    if (!(outcome instanceof Error)) set_state({ pending: '', expanded: '', failure: '' })
    return outcome
  }

  const perform = async (action) => {
    if (action === BACK) return go_back()
    if (action === POWER_ACTION) return toggle_expanded('power')
    if (action === DETAILS_ACTION || action === LEGACY_DETAILS) return toggle_expanded('details')
    if (action === INHIBIT_ON) return start_inhibit()
    if (action === INHIBIT_OFF) return stop_inhibit()
    if (action.startsWith(CONFIRM_PREFIX)) return power_action(action.slice(CONFIRM_PREFIX.length), true)
    if (action.startsWith(POWER_PREFIX)) return power_action(action.slice(POWER_PREFIX.length), false)
    if (action.startsWith(PROFILE_PREFIX)) return choose_profile(action.slice(PROFILE_PREFIX.length))
    return new Error(`unknown action: ${action}`)
  }

  const act = async (action) => {
    const outcome = await perform(String(action))
    if (outcome instanceof Error) set_state({ failure: outcome.message, pending: '', expanded: '' })
    await reload()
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
