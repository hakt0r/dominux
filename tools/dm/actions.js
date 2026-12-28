import { attempt } from '../../src/async.js'
export const ACTIONS = Object.freeze(['login', 'console', 'reboot', 'poweroff', 'unavailable'])
export const DEFAULT_DISPLAY = 1
const as_value = (text) => attempt(() => JSON.parse(text))
const trim_line = (line) => line.trim()
const non_empty = (line) => line !== ''
const last_line = (text) =>
  String(text ?? '')
    .split('\n')
    .map(trim_line)
    .filter(non_empty)
    .pop() ?? null
const is_action = (value) =>
  value instanceof Error || value === null || typeof value !== 'object' ? false : ACTIONS.includes(value.action)
const valid_login = (value) => typeof value.user === 'string' && value.user !== ''
const usable = (value) => {
  if (!is_action(value)) return null
  if (value.action !== 'login') return value
  return valid_login(value) ? value : null
}
export const parse_action = async (text) => {
  const line = last_line(text)
  return line === null ? null : usable(await as_value(line))
}
const id_of = (value) => (Number.isInteger(value) && value >= 0 ? value : null)
export const login_account = (action) => ({
  name: action.user,
  uid: id_of(action.uid),
  gid: id_of(action.gid),
})
const display_text = (raw) => String(raw).replace(/^:/, '').split('.')[0]
const display_number = (raw) => (/^\d+$/.test(display_text(raw)) ? Number.parseInt(display_text(raw), 10) : null)
export const display_of = (flags = {}, state = {}) => {
  const raw = flags.display ?? state.display ?? DEFAULT_DISPLAY
  return display_number(raw)
}
const graphical_mode = (greeter) => (greeter ? 'graphical' : 'tui')
export const select_mode = ({ flags = {}, state = {}, drm = false, greeter = false } = {}) => {
  if (flags.tui === true) return 'tui'
  if (flags.graphical === true) return graphical_mode(greeter)
  if (state.graphical === false) return 'tui'
  if (state.graphical === true) return graphical_mode(greeter)
  return drm && greeter ? 'graphical' : 'tui'
}
