import { noop, the_error } from '../../async.js'
import { open_system_bus } from '../../net/system-bus.js'
import { create_provider } from '../provider.js'
import { dispatch } from './actions.js'
import { deactivate_connection, NM } from './backend.js'
import { build_menu } from './menu.js'
import { read_snapshot } from './read.js'
import { apply_access_point, apply_active, apply_device, apply_manager, subscribe } from './signals.js'
import { element_of, error_text, profile_by_uuid, unavailable } from './status.js'
import { ACTIVATING } from './types.js'
const INTERVAL = 30_000
const DEBOUNCE_MS = 150
const ACTIVATION_TIMEOUT_MS = 30_000
const PUMP_MS = 250
const RETRY_MS = 2000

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
  let dirty = false
  let needs_load = true
  let revision = 0
  let retry_at = 0
  const seen = new Map()
  const mark_dirty = () => {
    revision += 1
    dirty = true
  }
  const drop_link = () => {
    const old = link
    for (const off of offs) off()
    offs = []
    started = false
    link = null
    if (old !== null && typeof old.close === 'function') Promise.resolve().then(() => old.close()).catch(noop)
  }
  const failed = (error) => {
    state = unavailable(error_text(error))
    retry_at = now() + RETRY_MS
    dirty = true
  }
  const start = () => {
    if (started || link === null) return
    started = true
    offs = subscribe(link, {
      manager: on_manager,
      device: on_device,
      access_point: on_access_point,
      active: on_active,
      name_owner: on_name_owner,
      reconcile: request_reconcile,
    })
    if (pump) pump_loop()
  }
  const ensure = async () => {
    if (link !== null && link.connected !== false) {
      start()
      return link
    }
    if (link !== null) drop_link()
    const opened = await connect_bus().catch(the_error)
    if (opened instanceof Error) {
      failed(opened)
      return null
    }
    link = opened
    start()
    return link
  }
  const pump_loop = () => {
    const tick = async () => {
      if (link === null) return
      await link.pump({ timeout: PUMP_MS }).catch(noop)
      if (link === null) return
      if (link.connected === false && link.reconnecting !== true) {
        drop_link()
        return
      }
      Promise.resolve().then(tick).catch(noop)
    }
    Promise.resolve().then(tick).catch(noop)
  }
  const request_reconcile = () => {
    needs_load = true
    mark_dirty()
    schedule()
  }
  const schedule = () => {
    if (timer === null) timer = setTimeout(fire, debounce_ms)
  }
  const fire = () => {
    timer = null
    if (needs_load) refresh_status().catch(noop)
  }
  const load = async () => {
    const seen_revision = revision
    const live = await ensure()
    if (live === null) return
    const snapshot = await read_snapshot(live)
    state = snapshot
    if (!snapshot.available) retry_at = now() + RETRY_MS
    reconcile_activation()
    needs_load = revision !== seen_revision
    if (needs_load) schedule()
  }
  const refresh_status = () => {
    if (in_flight !== null) return in_flight
    in_flight = load().catch(failed).finally(() => {
      in_flight = null
    })
    return in_flight
  }
  const update = async () => {
    if (dirty && !needs_load) {
      dirty = false
      return
    }
    const seen_revision = revision
    await refresh_status()
    if (revision === seen_revision) dirty = false
  }
  const signal_update = (applied) => {
    if (applied) request_reconcile()
    else mark_dirty()
  }
  const on_manager = (info) => signal_update(apply_manager(state, info))
  const on_device = (info) => signal_update(apply_device(state, info))
  const on_access_point = (info) => signal_update(apply_access_point(state, info))
  const on_active = (info) => signal_update(apply_active(state, info))
  const on_name_owner = (info) => {
    const parts = Array.isArray(info?.body) ? info.body : []
    if (parts[0] !== NM) return
    if (parts[2] === '' || parts[2] === null || parts[2] === undefined) {
      state = unavailable('Network service is not running')
      needs_load = false
      retry_at = now() + RETRY_MS
      mark_dirty()
      return
    }
    request_reconcile()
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
    if (outcome.refresh === true) {
      const seen_revision = revision
      await refresh_status()
      if (revision === seen_revision) dirty = false
    }
  }
  const provider = create_provider({
    id: 'net',
    title: 'Network',
    icon: '󰖩',
    interval: Math.max(INTERVAL, Number(interval) || INTERVAL),
    update,
    due: (at) => dirty || (!state.available && at >= retry_at),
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
