import { stat } from 'rt:io'
import { DATA_DIR } from '../cli/paths.js'
import { attempt, handler_for, the_error } from '../../src/async.js'
import * as keys from './keys.js'
import { MODULES, SERVICE_VERBS } from './launcher-config.js'
import { doctor_text, go, normalize_checks, selected, state, update_text } from './launcher-state.js'
import { enter_screen, exit_screen, render } from './launcher-view.js'
import { plain as plain_summary } from './plain.js'
const exists = (path) => stat(path).then(handler_for(true), handler_for(false))
const load = (name) => MODULES[name]().catch(the_error)
const probe_module = async (name, method, apply) => {
  const module = await load(name)
  if (module instanceof Error || typeof module[method] !== 'function') return apply(null, `${name}: unavailable`)
  const result = await attempt(() => module[method]())
  if (result instanceof Error) return apply(null, result.message)
  apply(result, '')
}
const apply_doctor = (result, note_text, announce) => {
  state.doctor = result === null ? null : normalize_checks(result)
  state.doctorNote = note_text
  if (announce === true) state.status = `doctor: ${doctor_text()}`
}
const check_doctor = (announce = false) => {
  if (announce === true) state.status = 'probing the machine'
  return probe_module('doctor', 'checks', (result, note_text) => apply_doctor(result, note_text, announce))
}
const apply_update = (result, note_text, announce) => {
  state.update = result
  state.updateNote = note_text
  if (announce === true) state.status = `update: ${update_text()}`
}
const check_update = (announce = false) => {
  if (announce === true) state.status = 'asking the release channel'
  return probe_module('update', 'check', (result, note_text) => apply_update(result, note_text, announce))
}
const sync_installed = async () => {
  state.installed = await exists(`${DATA_DIR}/current`)
}
export const probe = () => Promise.all([sync_installed(), check_doctor()]).then(() => render(), the_error)
const background = (task) => {
  task.then(() => render(), the_error)
}
const handoff = async (action) => {
  state.suspended = true
  await keys.pause()
  exit_screen()
  const result = await attempt(action)
  enter_screen()
  await keys.resume()
  state.suspended = false
  return result
}
const run_status = (name, code) =>
  code instanceof Error ? `${name}: ${code.message}` : `${name}: exit ${code ?? 0} — back at the launcher`
const run_module = async (name, argv = [], flags = state.flags) => {
  const module = await load(name)
  if (module instanceof Error || typeof module.run !== 'function') {
    state.status = `${name}: unavailable in this build`
    return
  }
  const code = await handoff(() => module.run(argv, flags))
  state.status = run_status(name, code)
}
const start_session = async () => {
  const module = await load('session')
  if (module instanceof Error || typeof module.run !== 'function') {
    state.status = 'session: unavailable in this build'
    return
  }
  state.status = 'handing the terminal to the session'
  const code = await handoff(() => module.run([], { service: false }))
  state.status = code instanceof Error ? `session: ${code.message}` : 'session ended — back at the launcher'
}
const ITEM_ACTIONS = {
  session: () => start_session(),
  'install-run': () => run_module('install', [], { ...state.flags, yes: true }),
  'update-check': () => background(check_update(true)),
  'update-install': () => run_module('update'),
  'doctor-rerun': () => background(check_doctor(true)),
  'doctor-check': () => {
    state.status = selected()?.hint ?? ''
  },
}
export const activate = async (item) => {
  if (item.id === 'quit') return 'quit'
  if (item.route !== undefined) return go(item.route)
  if (item.id === 'back') return go('home')
  if (item.session !== undefined) return await run_module('session', [], { ...state.flags, session: item.session })
  if (item.dm !== undefined) return await run_module('dm', [item.dm])
  if (SERVICE_VERBS[item.id] !== undefined) return await run_module('service', [SERVICE_VERBS[item.id]])
  const action = ITEM_ACTIONS[item.id]
  if (action !== undefined) return await action()
}
export const plain = async () => plain_summary(await exists(`${DATA_DIR}/current`))
