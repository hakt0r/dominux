import { env } from 'rt:io'
import { connect as connect_bus } from '../../dbus/bus.js'
import { create_provider } from '../provider.js'
import { call_power, read_logind, unavailable_logind } from '../energy/logind.js'
import { read_host, read_pid, read_user } from './identity.js'
import { BACK, CONFIRM_PREFIX, ICON, LOCK, LOGOUT, POWER_ACTIONS, element_of, menu_of } from './menu.js'
import {
  lock_session,
  read_lock_capability,
  read_session,
  terminate_session,
  watch_manager,
  watch_session,
} from './session.js'

const DEFAULT_INTERVAL = 30_000
const SYSTEM_BUS = 'unix:path=/var/run/dbus/system_bus_socket'
const ACTION_PREFIX = 'account:'

const the_error = (error) => error

const system_bus = () => connect_bus({ address: env('DBUS_SYSTEM_BUS_ADDRESS') || SYSTEM_BUS })

const empty_state = (identity) => ({
  identity,
  session: null,
  logind: unavailable_logind(),
  lock: false,
  pending: '',
  failure: '',
})

const provider_bus = (value) => (value instanceof Error ? null : value ?? null)

export const create_account = (options = {}) => {
  const connect = options.connect ?? system_bus
  const interval = options.interval ?? DEFAULT_INTERVAL
  const user_name = options.read_user ?? read_user
  const host_name = options.read_host ?? read_host
  const process_id = options.read_pid ?? read_pid
  let bus = provider_bus(options.bus)
  let pid = options.pid ?? null
  let host = options.host ?? null
  let state = empty_state({ user: user_name(), host: host ?? '' })
  let in_flight = null
  let manager_off = null
  let session_off = null
  let watched = ''

  const detach = () => {
    if (manager_off !== null) manager_off()
    if (session_off !== null) session_off()
    manager_off = null
    session_off = null
    watched = ''
  }

  const lost = (message) => {
    state = { ...state, session: null, logind: unavailable_logind(message), lock: false, error: message }
  }

  const ensure_bus = async () => {
    if (bus !== null && bus.connected !== false) return bus
    detach()
    bus = null
    const opened = await Promise.resolve().then(connect).catch(the_error)
    if (opened instanceof Error) {
      lost(opened.message)
      return null
    }
    bus = opened
    return bus
  }

  const subscribe = (live, session) => {
    if (manager_off === null) manager_off = watch_manager(live, reload)
    const path = session === null ? '' : session.path
    if (path === watched) return
    if (session_off !== null) session_off()
    session_off = path === '' ? null : watch_session(live, path, reload)
    watched = path
  }

  const load = async () => {
    const current_host = host ?? (await host_name())
    host = current_host
    const live = await ensure_bus()
    if (live === null) {
      state = { ...state, identity: { user: user_name(), host: current_host } }
      return
    }
    const current_pid = pid ?? (await process_id())
    pid = current_pid
    const [logind, session] = await Promise.all([read_logind(live), read_session(live, current_pid)])
    const lock = logind.available && session !== null ? await read_lock_capability(live) : false
    const user = session?.user || user_name()
    state = { ...state, identity: { user, host: current_host }, session, logind, lock, error: '' }
    subscribe(live, session)
  }

  const reload = async () => {
    if (in_flight !== null) return in_flight
    in_flight = load().catch(the_error).finally(() => {
      in_flight = null
    })
    return in_flight
  }

  const live_bus = async () => {
    const live = await ensure_bus()
    return live === null ? new Error('logind unavailable') : live
  }

  const run_lock = async () => {
    if (!state.lock || state.session === null) return new Error('no session locker available')
    const live = await live_bus()
    if (live instanceof Error) return live
    const outcome = await lock_session(live, state.session.id)
    if (!(outcome instanceof Error)) state = { ...state, session: { ...state.session, locked: true } }
    return outcome
  }

  const run_logout = async () => {
    if (state.session === null) return new Error('no session')
    const live = await live_bus()
    if (live instanceof Error) return live
    const outcome = await terminate_session(live, state.session.id)
    if (!(outcome instanceof Error)) state = { ...state, session: null, lock: false }
    return outcome
  }

  const unavailable_power = (action) => {
    const raw = state.logind.can?.[action] ?? 'na'
    return new Error(`${action} is unavailable (${raw})`)
  }

  const run_power = async (action, confirmed) => {
    if (!POWER_ACTIONS.includes(action)) return new Error(`unknown power action: ${action}`)
    if (state.logind.can?.[action] !== 'yes') return unavailable_power(action)
    if (!confirmed) {
      state = { ...state, pending: action, failure: '' }
      return null
    }
    const live = await live_bus()
    if (live instanceof Error) return live
    const outcome = await call_power(live, action)
    if (!(outcome instanceof Error)) state = { ...state, pending: '', failure: '' }
    return outcome
  }

  const perform = (action) => {
    if (action === BACK) {
      state = { ...state, pending: '', failure: '' }
      return null
    }
    if (action === LOCK) return run_lock()
    if (action === LOGOUT) return run_logout()
    if (action.startsWith(CONFIRM_PREFIX)) return run_power(action.slice(CONFIRM_PREFIX.length), true)
    if (action.startsWith(ACTION_PREFIX)) return run_power(action.slice(ACTION_PREFIX.length), false)
    return new Error(`unknown action: ${action}`)
  }

  const act = async (action, fields = null) => {
    const outcome = await perform(String(action), fields)
    if (outcome instanceof Error) state = { ...state, failure: outcome.message, pending: '' }
    else if (outcome === null) state = { ...state, failure: '' }
    return outcome
  }

  const provider = create_provider({
    id: 'account',
    title: 'Account',
    icon: ICON,
    interval,
    update: reload,
    element: () => element_of(state),
    menu: () => menu_of(state),
  })

  return Object.freeze({ ...provider, act })
}
