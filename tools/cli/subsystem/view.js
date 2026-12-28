import { print_json, show_errors } from './common.js'
import { list_rows, plan_entries, status_entries } from './state.js'
const print_list = (rows) => {
  for (const item of rows) {
    console.log(
      `${item.name.padEnd(14)} ${item.mode.padEnd(8)} ${item.enabled ? 'on ' : 'off'} ${item.active.padEnd(10)} ${
        String(item.manager ?? '-').padEnd(8)
      } ${item.scope}`,
    )
  }
}
const print_status = (records) => {
  for (const record of records) {
    console.log(
      `${record.name.padEnd(14)} ${String(record.active).padEnd(10)} ${String(record.sub).padEnd(8)} pid=${
        record.pid ?? '-'
      } manager=${record.manager ?? '-'} mode=${record.mode ?? '-'} ${record.lastError ?? ''}`.trimEnd(),
    )
  }
}
const print_plan = (result) => {
  console.log(`order: ${result.order.join(' ')}`)
  for (const unit of result.units) {
    const deps = [...unit.requires, ...unit.wants, ...unit.after].join(',') || '-'
    console.log(
      `${unit.name.padEnd(14)} ${String(unit.mode).padEnd(8)} ${
        String(unit.manager ?? '-').padEnd(8)
      } deps=${deps} sockets=${unit.sockets.map((socket) => socket.path).join(',') || '-'}`,
    )
  }
}
export const list_verb = (flags, deps) => {
  const rows = list_rows(deps)
  flags.json === true ? print_json(rows) : print_list(rows)
  return 0
}
export const status_verb = async (names, flags, deps) => {
  const result = await status_entries(names, deps)
  flags.json === true ? print_json(result.records) : print_status(result.records)
  for (const name of result.unknown) console.error(`dominux: unknown service unit ${name}`)
  return result.unknown.length > 0 ? 1 : 0
}
export const plan_verb = (flags, deps) => {
  const result = plan_entries(deps)
  if (!result.ok) {
    show_errors(result.errors)
    return 2
  }
  flags.json === true ? print_json({ ok: true, order: result.order, units: result.units }) : print_plan(result)
  return 0
}
export { print_json, print_status }
