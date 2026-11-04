import { env } from 'rt:io'
import { connect } from '../../dbus/bus.js'
import { create_provider } from '../provider.js'
import { dispatch } from './actions.js'
import { deactivate_connection } from './backend.js'
import { build_menu } from './menu.js'
import { read_snapshot } from './read.js'
import { new_uuid } from './settings.js'
import { apply_access_point, apply_active, apply_device, apply_manager, subscribe } from './signals.js'
import { element_of, profile_by_uuid, unavailable } from './status.js'
import { ACTIVATING } from './types.js'

const ICON = '󰖩'
const TITLE = 'Network'
const INTERVAL = 30_000
const DEBOUNCE_MS = 150
const ACTIVATION_TIMEOUT_MS = 30_000
const PUMP_MS = 250
const SYSTEM_BUS = 'unix:path=/run/dbus/system_bus_socket'
const SYSTEM_BUS_FALLBACK = 'unix:path=/var/run/dbus/system_bus_socket'

const the_error = (error) => error
const noop = () => {}

const system_addresses = () =>
  [env('DBUS_SYSTEM_BUS_ADDRESS'), SYSTEM_BUS, SYSTEM_BUS_FALLBACK].filter(
    (address) => typeof address === 'string' && address !== '',
  )

const open_system_bus = async () => {
  let failure = new Error('no system bus address')
  for (const address of system_addresses()) {
    const bus = await connect({ address }).catch(the_error)
    if (!(bus instanceof Error)) return bus
    failure = bus
  }
  return failure
}

export const create_net = ({
  bus = null,
  connect_bus = open_system_bus,
  interval = INTERVAL,
  debounce_ms = DEBOUNCE_MS,
  activation_timeout = ACTIVATION_TIMEOUT_MS,
  pump = bus === null,
  now = Date.now,
} = {}) => {
  let state = unavailable()
  let pending = null
  let selected = null
  let expanded = null
  let context = null
  let edit = null
  let details = null
  let action_error = null
  let activation = null
  let in_flight = null
  let link = bus
  let offs = []
  let started = false
  let timer = null
  const seen = new Map()

  const failed = (error) => {
    state = unavailable(String(error?.message ?? error))
  }

  const start = () => {
    if (started || link === null) return
    started = true
    offs = subscribe(link, {
      manager: on_manager,
      device: on_device,
      access_point: on_access_point,
      active: on_active,
      reconcile: schedule,
    })
    if (pump) pump_loop()
  }

  const ensure = async () => {
    if (link !== null && link.connected !== false) {
      start()
      return link
    }
    for (const off of offs) off()
    link = null
    started = false
    offs = []
    const opened = await connect_bus().catch(the_error)
    if (opened instanceof Error) {
      state = unavailable(opened.message)
      return null
    }
    link = opened
    start()
    return link
  }

  const pump_loop = () => {
    const tick = async () => {
      if (link === null || link.connected === false) {
        started = false
        link = null
        return
      }
      await link.pump({ timeout: PUMP_MS }).catch(noop)
      if (link !== null) Promise.resolve().then(tick).catch(noop)
    }
    Promise.resolve().then(tick).catch(noop)
  }

  const schedule = () => {
    if (timer !== null) return
    timer = setTimeout(fire, debounce_ms)
  }

  const fire = () => {
    timer = null
    refresh_status().catch(noop)
  }

  const load = async () => {
    const live = await ensure()
    if (live === null) return
    state = await read_snapshot(live)
    reconcile_activation()
  }

  const refresh_status = () => {
    if (in_flight !== null) return in_flight
    in_flight = load().catch(failed).finally(() => {
      in_flight = null
    })
    return in_flight
  }

  const on_manager = (info) => {
    if (apply_manager(state, info)) schedule()
  }

  const on_device = (info) => {
    if (apply_device(state, info)) schedule()
  }

  const on_access_point = (info) => {
    if (apply_access_point(state, info)) schedule()
  }

  const on_active = (info) => {
    if (apply_active(state, info)) schedule()
  }

  const expired = (path, since, ssid) => {
    if (now() - since < activation_timeout) return false
    action_error = `connection timed out: ${ssid || path}`
    if (link !== null) deactivate_connection(link, path).catch(noop)
    return true
  }

  const check_tracked = (record, connections) => {
    const live = connections.find((connection) => connection.path === record.path)
    if (live !== undefined && live.state !== ACTIVATING) {
      activation = null
      seen.delete(record.path)
      return
    }
    if (expired(record.path, record.since, record.ssid)) {
      activation = null
      seen.delete(record.path)
    }
  }

  const track = (connection) => {
    if (connection.state !== ACTIVATING) {
      seen.delete(connection.path)
      return
    }
    if (activation !== null && activation.path === connection.path) return
    const since = seen.get(connection.path) ?? now()
    seen.set(connection.path, since)
    if (expired(connection.path, since, connection.id)) seen.delete(connection.path)
  }

  const reconcile_activation = () => {
    const connections = state.active_connections ?? []
    if (activation !== null) check_tracked(activation, connections)
    for (const connection of connections) track(connection)
  }

  const apply_outcome = (outcome) => {
    action_error = outcome.error === undefined ? null : outcome.error
    if ('pending' in outcome) pending = outcome.pending
    if ('selected' in outcome) selected = outcome.selected
    if ('edit' in outcome) edit = outcome.edit
    if (outcome.activation !== undefined) activation = outcome.activation
    if (outcome.refresh === true && outcome.error === undefined) pending = null
  }

  const act = async (action, fields = null) => {
    const text = String(action)
    if (text === 'nav:back') {
      pending = null
      selected = null
      expanded = null
      context = null
      edit = null
      details = null
      action_error = null
      return
    }
    const expand = /^net:expand:(networks|saved)$/.exec(text)
    if (expand !== null) {
      expanded = expanded === expand[1] ? null : expand[1]
      return
    }
    const ctx = /^net:context:(.+)$/.exec(text)
    if (ctx !== null) {
      context = context === ctx[1] ? null : ctx[1]
      return
    }
    const info = /^net:details:(.+)$/.exec(text)
    if (info !== null) {
      details = details === info[1] ? null : info[1]
      context = null
      return
    }
    const editing = /^wifi:edit:(.+)$/.exec(text)
    if (editing !== null) {
      edit = { uuid: editing[1], draft: null }
      context = null
      details = null
      action_error = null
      return
    }
    const live = await ensure()
    if (live === null) return
    const outcome = await dispatch({ bus: live, state, pending, action: text, fields, now: now() })
    apply_outcome(outcome)
    if (outcome.error === undefined) {
      expanded = null
      context = null
      details = null
    }
    if (outcome.refresh === true) await refresh_status()
  }

  const provider = create_provider({
    id: 'net',
    title: TITLE,
    icon: ICON,
    interval: Math.max(INTERVAL, Number(interval) || INTERVAL),
    update: refresh_status,
    element: () => element_of(state),
    menu: () =>
      build_menu({
        state,
        pending,
        selected: profile_by_uuid(state, selected),
        action_error,
        expanded,
        context,
        edit,
        details,
      }),
    act: (action) => act(action, null),
  })

  return Object.freeze({
    ...provider,
    async act(action, fields = null) {
      await act(String(action), fields)
      return true
    },
  })
}
