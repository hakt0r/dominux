import { unit_record } from './state.js'
import { manager_of } from './supervisor-support.js'
export const required_names_of = (plan_units) => {
  const required = new Set()
  for (const unit of Object.values(plan_units ?? {})) {
    for (const name of unit?.deps?.requires ?? []) required.add(name)
  }
  return required
}
export const on_demand_of = (definition, name, required) => {
  const sockets = definition.sockets ?? []
  if (sockets.length === 0 || required.has(name)) return false
  return sockets.every((socket) => socket.activation === 'on-demand')
}
export const create_entry = (name, plan_units, required_names) => {
  const unit = plan_units[name] ?? { name, definition: { name } },
    definition = unit.definition ?? unit,
    manager = manager_of({ ...unit, definition })
  const record = unit_record(definition, {
    manager,
    active: manager === 'host' || manager === 'in-server' ? 'active' : 'inactive',
    sub: manager === 'host' || manager === 'in-server' ? 'running' : 'dead',
  })
  return {
    name,
    unit: { ...unit, name, definition },
    definition,
    manager,
    record,
    child: null,
    status: null,
    exit_status: null,
    stopping: false,
    activating: false,
    active_since: null,
    cancel_ready: null,
    ready_resolve: null,
    notify_ready: false,
    restart_timer: null,
    watchdog_timer: null,
    start_history: [],
    listeners: [],
    cgroup: null,
    cgroup_loading: null,
    notify_socket: null,
    external: false,
    on_demand: on_demand_of(definition, name, required_names),
  }
}
