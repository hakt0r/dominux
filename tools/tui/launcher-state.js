import { VERSION } from '../cli/paths.js'
import { glyphs } from './theme.js'
import { BACK, HOME, VIEWS } from './launcher-config.js'
export const state = {
  view: 'home',
  cursor: 0,
  status: '',
  help: false,
  suspended: false,
  installed: null,
  doctor: null,
  doctorNote: '',
  update: null,
  updateNote: '',
  flags: {},
}
export const version_of = (value) =>
  typeof value === 'string' ? value : value?.latest ?? value?.version ?? value?.tag ?? null
const check_entry = (entry, index) => {
  if (typeof entry === 'string') return { name: entry, ok: true, detail: '' }
  return {
    name: entry?.name ?? entry?.label ?? entry?.id ?? `check ${index + 1}`,
    ok: entry?.ok ?? entry?.passed ?? (entry?.error === undefined),
    detail: entry?.detail ?? entry?.message ?? '',
  }
}
export const normalize_checks = (value) => {
  const list = Array.isArray(value) ? value : Array.isArray(value?.checks) ? value.checks : []
  return list.map((entry, index) => check_entry(entry, index))
}
export const installed_text = () =>
  state.installed === null ? 'checking' : state.installed ? 'present' : 'not installed'
export const update_text = () => {
  if (state.update === null) return state.updateNote === '' ? 'not checked' : state.updateNote
  const latest = version_of(state.update)
  return latest === null ? 'checked' : latest === VERSION ? `${latest} (current)` : `${latest} available`
}
export const failing_count = () => state.doctor.filter((check) => !check.ok).length
export const doctor_text = () => {
  if (state.doctor === null) return state.doctorNote === '' ? 'not checked' : state.doctorNote
  const failing = failing_count()
  return failing === 0 ? 'all checks pass' : `${failing} failing`
}
export const vulkan_state = () => {
  if (state.doctor === null) return null
  const checks = state.doctor.filter((check) => /vulkan|drm|gpu/i.test(check.name))
  return checks.length === 0 ? null : checks.every((check) => check.ok) ? 'ok' : 'check'
}
export const doctor_items = () => {
  const rerun = { id: 'doctor-rerun', label: 'Re-run checks', hint: 'Probe the machine again.' }
  if (state.doctor === null) return [rerun, BACK]
  const checks = state.doctor.map((check) => ({
    id: 'doctor-check',
    check,
    hint: check.detail === '' ? check.name : `${check.name}: ${check.detail}`,
    label: `${check.ok ? glyphs.ok : glyphs.fail} ${check.name}`,
  }))
  return [...checks, rerun, BACK]
}
export const items_of = () => (state.view === 'doctor' ? doctor_items() : VIEWS[state.view] ?? HOME)
export const selected = () => items_of()[state.cursor]
export const go = (view) => {
  state.view = view
  state.cursor = 0
  state.status = ''
}
